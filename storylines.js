'use strict';

// Presentation layer only. Never pool evidence, coordinates or alert state.
const { createHash } = require('node:crypto');
const { lookupCountry, extractCountries, extractActors } = require('./countries-data');
const security = new Set(['Military Operations', 'Armed Conflict', 'Terrorism & Insurgency']);
const statecraft = new Set(['Geopolitical Tension', 'Diplomacy', 'Policy']);
const related = /\b(?:military|naval|warships?|invasion|missiles?|air ?strikes?|troops?|sanctions?|embargo|deterrence|ceasefire|peace talks|blockade|armed conflict|hostilities|border clashes|defen[cs]e pact)\b/i;
const unrelated = /\b(?:drug[s]?|cocaine|smuggling|trafficking|piracy|rescue drill|joint exercises?|training exercises?|fishing rights|trade (?:deal|agreement)|tariffs?)\b/i;
const hour = 3600000;

function describe(s) {
    const code = s.locationKey?.split(':')[0];
    const country = code && code !== 'OC' ? lookupCountry(code) : null;
    const title = s.headline || '';
    const named = extractCountries(title).filter(c => !c.isMaritime);
    const codes = new Set(named.map(c => c.code));
    if (country) codes.add(country.code);
    // Use explicit participants only when title/location leave a missing party.
    if (codes.size < 2) {
        for (const name of s.parties || []) {
            const actor = lookupCountry(name) || lookupCountry(name.replace(/\s+(navy|army|government|air force|armed forces)$/i, ''));
            if (actor && !actor.isMaritime) codes.add(actor.code);
        }
    }
    const target = title.match(/\b(?:against|off (?:the )?coast of|off|sanctions on|strikes? on|action in)\s+([A-Z][\w.-]*(?: [A-Z][\w.-]*){0,2})/i);
    const destination = target && extractCountries(target[1]).find(c => !c.isMaritime && codes.has(c.code));
    const theater = country || destination || (codes.size === 1 && lookupCountry([...codes][0]));
    s.theater = theater ? { code: theater.code, name: theater.name } : null;
    if (s.confidence === 'authoritative' || unrelated.test(title)) return null;
    if (!security.has(s.type) && !(statecraft.has(s.type) && related.test(title))) return null;
    if (codes.size === 1 && theater) {
        const actors = extractActors([title, ...(s.parties || [])].join(' '));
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
    const groups = new Map();
    for (const s of items) {
        delete s.storyline;
        const descriptor = describe(s);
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

module.exports = { attachStorylines };
