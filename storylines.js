'use strict';

// Presentation layer only. Never pool evidence, coordinates or alert state.
const { createHash } = require('node:crypto');
const { lookupCountry, extractCountries, extractActors } = require('./countries-data');
const security = new Set(['Military Operations', 'Armed Conflict', 'Terrorism & Insurgency']);
const statecraft = new Set(['Geopolitical Tension', 'Diplomacy', 'Policy']);
const related = /\b(?:military|naval|warships?|invasion|missiles?|air ?strikes?|troops?|sanctions?|embargo|deterrence|ceasefire|peace talks|blockade|armed conflict|hostilities|border clashes|defen[cs]e pact)\b/i;
const unrelated = /\b(?:drug[s]?|cocaine|smuggling|trafficking|piracy|rescue drill|joint exercises?|training exercises?|fishing rights|trade (?:deal|agreement)|tariffs?)\b/i;
const hour = 3600000;

// A live-blog heading can describe a wider conflict than the update below it.
function updateTitle(title) {
    return title.replace(/^[^:]{0,80}\blive(?: updates?)?\s*:\s*(?=.{15})/i, '').trim();
}

function focus(title) {
    const update = updateTitle(title);
    const lead = update.split(/\s+while\s+|;\s+|\s+as\s+(?=[^.;]{0,60}\b(?:toll|casualties|deaths|clashes)\b)/i, 1)[0];
    return /\b(?:targets?|targeted|attacks?|attacked|strikes?|airstrikes?|kills?|killed|bombs?|bombed|hits?|hit|shells?|shelled)\b/i.test(lead)
        && extractCountries(lead).some(c => !c.isMaritime) ? lead : update;
}

function describe(s) {
    const code = s.locationKey?.split(':')[0];
    const country = code && code !== 'OC' ? lookupCountry(code) : null;
    const title = focus(s.headline || '');
    const named = extractCountries(title).filter(c => !c.isMaritime);
    const codes = new Set(s.participants ?? named.map(c => c.code));
    if (country) codes.add(country.code);
    // Use explicit participants only when title/location leave a missing party.
    if (codes.size < 2 && !s.participants) {
        for (const name of s.parties || []) {
            const actor = lookupCountry(name) || lookupCountry(name.replace(/\s+(navy|army|government|air force|armed forces)$/i, ''));
            if (actor && !actor.isMaritime) codes.add(actor.code);
        }
    }
    const target = title.match(/\b(?:against|off (?:the )?coast of|off|sanctions on|strikes? on|action in)\s+([A-Z][\w.-]*(?: [A-Z][\w.-]*){0,2})/i);
    const destination = target && extractCountries(target[1]).find(c => !c.isMaritime && codes.has(c.code));
    const theater = country || destination || (codes.size === 1 && lookupCountry([...codes][0]));
    s.theater = theater && (country || destination || !s.participants) ? { code: theater.code, name: theater.name } : null;
    if (s.confidence === 'authoritative' || unrelated.test(s.headline || title)) return null;
    if (!security.has(s.type) && !(statecraft.has(s.type) && related.test(title))) return null;
    if (codes.size === 1 && theater) {
        const actors = extractActors(s.participants ? title : [title, ...(s.parties || [])].join(' '));
        if (actors.length !== 1) return null;
        return { key: 'actor/' + theater.code + '/' + actors[0],
            label: theater.name + ' · ' + actors[0], countries: [theater.code] };
    }
    if (codes.size !== 2) return null;
    const pair = [...codes].sort();
    const names = pair.map(c => lookupCountry(c)?.name);
    if (!names.every(Boolean)) return null;
    return { key: 'security/' + pair.join('/'), label: names.join(' · '), countries: pair };
}

function weight(s, now) {
    const age = Math.max(0, Date.parse(now) - Date.parse(s.newestEvidenceAt || now)) / hour;
    const confidence = s.evidenceState === 'confirmed' ? 1.4 : 1;
    const action = s.type === 'Armed Conflict' ? 1.35 : security.has(s.type) ? 1.15 : 1;
    return (s.score || 0) * confidence * action * Math.pow(0.5, age / 12);
}

function attachStorylines(items, previous, now) {
    const prior = new Map();
    for (const old of previous) {
        const story = old.storyline;
        if (!story || !old.lastChecked) continue;
        const gap = Date.parse(now) - Date.parse(old.lastChecked);
        if (!(gap >= 0 && gap <= 48 * hour)) continue;
        if (!prior.has(story.key) || prior.get(story.key).lastChecked < old.lastChecked) prior.set(story.key, old);
    }
    // Only direct bilateral matches may anchor a local report. Never chain
    // inferences, or infer a foreign participant from geography alone.
    const descriptors = items.map(describe);
    const anchors = new Map();
    function signature(s) {
        if (s.type !== 'Armed Conflict') return null;
        const title = focus(s.headline || '');
        const actors = extractActors(title);
        const action = title.match(/\b(chief of staff|military commander|senior commander|political leader)\b/i);
        if (actors.length !== 1 || !action || !/\b(?:kills?|killed|targeted|targets?|assassinated)\b/i.test(title)) return null;
        // A role and an actor can link coverage, never supply missing coordinates.
        return actors[0] + '/' + (/political/i.test(action[0]) ? 'political' : 'military');
    }
    const signatures = items.map(signature);
    descriptors.forEach((d, i) => {
        const key = signatures[i];
        if (!key || !items[i].theater || d?.countries.length !== 2) return;
        if (!anchors.has(key)) anchors.set(key, new Map());
        const candidates = anchors.get(key);
        if (!candidates.has(d.key)) candidates.set(d.key, { descriptor: d, times: [] });
        candidates.get(d.key).times.push(Date.parse(items[i].newestEvidenceAt));
    });
    const groups = new Map();
    for (const [i, s] of items.entries()) {
        delete s.storyline;
        let descriptor = descriptors[i];
        const matches = anchors.get(signatures[i]);
        if (descriptor?.countries.length === 1 && matches) {
            const candidates = [...matches.values()].filter(match =>
                match.descriptor.countries.includes(descriptor.countries[0]) &&
                match.times.some(t => Math.abs(t - Date.parse(s.newestEvidenceAt)) <= 6 * hour));
            if (candidates.length === 1) descriptor = candidates[0].descriptor;
        }
        if (!descriptor) continue;
        if (!groups.has(descriptor.key)) groups.set(descriptor.key, { ...descriptor, members: [] });
        groups.get(descriptor.key).members.push(s);
    }
    for (const { key, label, countries, members } of groups.values()) {
        const last = prior.get(key);
        const old = last?.storyline;
        const id = old?.id || 'story-' + createHash('sha256')
            .update(JSON.stringify([key, members.map(s => s.id).sort(), now.slice(0,10)])).digest('hex').slice(0,20);
        members.sort((a,b) => weight(b, now) - weight(a, now) || a.id.localeCompare(b.id));
        const challenger = members[0];
        const incumbent = members.find(s => s.type === old?.type);
        let lead = challenger, pending = null;
        if (incumbent && incumbent.type !== challenger.type) {
            const persisted = old.pending === challenger.type && Date.parse(now) > Date.parse(last.lastChecked);
            if (weight(challenger, now) <= weight(incumbent, now) * 1.1) lead = incumbent;
            else if (!persisted && challenger.evidenceState !== 'confirmed') {
                lead = incumbent;
                pending = challenger.type;
            }
        }
        const switched = old && old.type !== lead.type;
        const reason = pending ? 'awaiting another scan' : lead !== challenger ? 'within change margin'
            : lead.evidenceState === 'confirmed' ? 'confirmed lead' : 'highest weighted score';
        for (const s of members) {
            s.storyline = { key, id, label, countries, leadId: lead.id, type: lead.type,
                pending, reason, since: old?.since || now, changedAt: switched ? now : old?.changedAt || null,
                previousType: switched ? old.type : old?.previousType || null, count: members.length };
        }
    }
    return items;
}

module.exports = { attachStorylines, updateTitle, focus };
