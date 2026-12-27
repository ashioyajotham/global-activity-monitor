'use strict';

// Offline proposals only. No evidence, locations or verification are copied between claims.
const { createHash } = require('node:crypto');
const { compare } = require('./claim-shadow');
const { deduplicate } = require('../pipeline');
const { lookupCountry } = require('../countries-data');

const hour = 3600000;
const id = (prefix, parts) => prefix + '-' + createHash('sha256')
    .update(JSON.stringify(parts)).digest('hex').slice(0, 24);
const unique = xs => [...new Set(xs)].sort();
const security = new Set(['attack', 'strike', 'kill', 'injure']);
const family = c => security.has(c.action) ? 'security' : c.action;
const time = c => Date.parse(c.publishedAt);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const close = (a,b) => Math.abs(time(a) - time(b)) <= 6 * hour;
const location = c => c.venue.local ? c.venue.name : null;

function relationship(a, b) {
    const no = reason => ({ match: false, reason });
    const yes = reason => ({ match: true, reason });
    if (family(a) !== family(b)) return no('different action families');
    if (!close(a,b)) return no('outside publication window');
    if ([a,b].some(c => c.venue.status === 'ambiguous')) return no('ambiguous venue');
    if (a.venue.code && b.venue.code && a.venue.code !== b.venue.code) return no('different countries');
    if (location(a) && location(b) && location(a) !== location(b)) return no('different localities');
    const sameReport = a.reportId === b.reportId;
    if (sameReport && (a.scope.source === b.scope.source || !a.mentions.person || !b.mentions.person))
        return no('distinct clauses of one report');
    if (a.actors.length && b.actors.length && !same(a.actors, b.actors)) return no('different actors');
    const x = a.mentions, y = b.mentions;
    if (x.issue !== y.issue) return no('different protest issues');
    if (!same(x.groups, y.groups)) return no('different organizations');
    if (x.person && y.person && x.person !== y.person) return no('different named targets');
    if (x.role !== y.role) return no('different roles');
    if (!same(a.targets, b.targets)) return no('different victim descriptions');
    if (a.outcome !== b.outcome || a.quantity !== b.quantity || a.qualifier !== b.qualifier)
        return no('different impact evidence');
    if (a.scope.text.toLowerCase() === b.scope.text.toLowerCase()) return yes('same wording');
    if (x.role) {
        if (!x.person || x.person !== y.person) return no('role alone cannot identify a person');
        if (x.groups.length === 1 && a.action === b.action && x.countries.some(code => y.countries.includes(code))
            && (!sameReport || a.action === 'kill'))
            return yes('same named person, organization and action');
        return no('insufficient target context');
    }
    const sharedGroup = x.groups.length === 1 && x.countries.length && same(x.countries, y.countries);
    const sharedLocal = location(a) && location(a) === location(b);
    if (a.action !== b.action && ![a.action, b.action].includes('kill')) return no('different methods');
    if (family(a) === 'security' && a.quantity > 0 && a.targets.length &&
        (sharedGroup || (sharedLocal && a.actors.length && same(a.actors, b.actors)))) {
        return yes('matching participants, victims and toll');
    }
    return no('insufficient incident evidence');
}

// Require all pairs in a component to agree. An ambiguous report must never
// bridge two places, targets or time windows, even if input order changes.
function components(claims, decisions) {
    const neighbors = claims.map(() => new Set());
    for (let i = 0; i < claims.length; i++) {
        for (let j = i + 1; j < claims.length; j++) {
            const a = claims[i], b = claims[j];
            if (family(a) !== family(b)) continue;
            if (!a.mentions.countries.some(x => b.mentions.countries.includes(x)) &&
                !a.mentions.groups.some(x => b.mentions.groups.includes(x)) && a.scope.text !== b.scope.text) continue;
            const d = relationship(a,b);
            decisions.push({ pair: [a.claimId, b.claimId], ...d });
            if (d.match) { neighbors[i].add(j); neighbors[j].add(i); }
        }
    }
    const visited = new Set(), groups = [];
    for (let i = 0; i < claims.length; i++) {
        if (visited.has(i)) continue;
        const batch = new Set([i]);
        for (const j of batch) {
            visited.add(j);
            for (const k of neighbors[j]) batch.add(k);
        }
        const members = [...batch].map(j => claims[j]);
        if ([...batch].every(j => neighbors[j].size === batch.size - 1)) groups.push({ members });
        else for (const c of members) groups.push({ members: [c], ambiguous: true });
    }
    return groups;
}

// A changed snippet revises the report but need not retire an unchanged
// headline. Never reuse identity by URL alone.
const anchor = c => id('span', [c.reportId, c.scope.source, c.scope.text]);

function assignIds(groups, previous, now) {
    const prior = new Map();
    for (const incident of previous?.incidents || []) {
        for (const key of incident.anchors) prior.set(key, incident.id);
    }
    const links = groups.map(g => unique(g.members.map(c => prior.get(anchor(c))).filter(Boolean)));
    const children = new Map();
    for (const parents of links) for (const p of parents) children.set(p, (children.get(p) || 0) + 1);
    return groups.map(({ members, ambiguous }, i) => {
        const claimIds = unique(members.map(c => c.claimId));
        const parents = links[i];
        const split = parents.some(p => children.get(p) > 1);
        const retained = !split && parents.length === 1;
        return {
            id: retained ? parents[0] : id('incident', [claimIds, now]),
            claimIds, anchors: unique(members.map(anchor)), reportIds: unique(members.map(c => c.reportId)),
            parents, transition: split ? 'split' : parents.length > 1 ? 'merge' : retained ? 'retained' : 'new',
            ambiguous: !!ambiguous
        };
    });
}

function bilateral(c) {
    if (c.mentions.countries.length !== 2 || c.venue.status === 'ambiguous') return false;
    if (['review', 'sanctions', 'negotiation', 'naval', 'deployment', 'threat', 'plan', 'invasion'].includes(c.action)) return true;
    if (c.action === 'warning' && (c.signals.military || c.signals.policy)) return true;
    return family(c) === 'security' && c.venue.code &&
        !c.targets.some(target => target.nationality && target.nationality !== c.venue.code);
}

function storyFor(c, claims) {
    const { countries, groups, role } = c.mentions;
    const pair = codes => ({ key: 'security/' + codes.join('/'),
        label: codes.map(code => lookupCountry(code)?.name || code).join(' · ') });
    if (bilateral(c)) return { ...pair(countries), reason: 'bilateral security context' };
    if (c.action === 'protest' && c.venue.code && c.mentions.issue) {
        const site = location(c) || c.venue.code;
        return { key: 'protest/' + c.venue.code + '/' + site + '/' + c.mentions.issue,
            label: c.venue.name + ' · Protests', reason: 'same venue and protest issue' };
    }
    if (countries.length !== 1) return null;
    if (family(c) === 'security' && groups.length === 1) {
        if (role) {
            const anchors = claims.filter(other => family(other) === 'security' && bilateral(other) &&
                other.mentions.countries.length === 2 && other.mentions.countries.includes(countries[0]) &&
                other.mentions.role === role &&
                (!other.mentions.person || !c.mentions.person || other.mentions.person === c.mentions.person) && same(other.mentions.groups, groups) && close(c, other));
            const keys = unique(anchors.map(a => pair(a.mentions.countries).key));
            if (keys.length === 1) return { ...pair(anchors[0].mentions.countries),
                reason: 'unique recent role and group match', anchors: anchors.map(a => a.claimId) };
            if (keys.length > 1) return { ambiguous: true, alternatives: keys };
        }
        return { key: 'group/' + countries[0] + '/' + groups[0],
            label: lookupCountry(countries[0]).name + ' · ' + groups[0], reason: 'shared group and country' };
    }
    return null;
}

function linkClaims(input, now, previous = null) {
    const at = Date.parse(now);
    if (!Number.isFinite(at) || (previous && !(Date.parse(previous.now) <= at))) throw Error('Invalid scan time');
    const decisions = [], excluded = [];
    const claims = [...new Map(input.map(c => [c.claimId,c])).values()]
        .sort((a,b) => a.claimId.localeCompare(b.claimId)).filter(c => {
            const age = at - time(c);
            const reason = !c.candidate ? 'context only' : c.assessment?.score === null ? 'unscored' : !Number.isFinite(age) ? 'undated'
                : age < 0 ? 'future' : age > 24 * hour ? 'expired' : null;
            if (reason) excluded.push({ claimId: c.claimId, reason });
            return !reason;
        });
    const groups = components(claims, decisions);
    const incidents = assignIds(groups, previous, now);
    const stories = new Map();
    incidents.forEach((incident, i) => {
        const options = groups[i].members.map(c => ({ claimId: c.claimId, ...storyFor(c, claims) }));
        const keys = unique(options.map(o => o.key).filter(Boolean));
        const direct = keys.length === 1 && !options.some(o => o.ambiguous);
        const key = direct ? keys[0] : 'single/' + incident.id;
        incident.storyEvidence = options;
        incident.storyId = id('story', key);
        if (!stories.has(key)) stories.set(key, { id: incident.storyId,
            label: direct ? options.find(o => o.key).label : null, incidentIds: [] });
        stories.get(key).incidentIds.push(incident.id);
    });
    return { now, incidents, stories: [...stories.values()], decisions, excluded };
}

// Group copied headlines and shared publishers within each incident.
// These are possible evidence families, never votes for confirmation.
function evidenceFamilies(ids, sources) {
    const groups = [];
    for (const reportId of ids) {
        const report = sources.get(reportId);
        if (!report || !report.origin || report.origin === 'unknown') continue;
        const related = groups.filter(group => group.some(other =>
            other.origin === report.origin || other.storyId === report.storyId));
        for (const group of related) groups.splice(groups.indexOf(group), 1);
        groups.push([report, ...related.flat()]);
    }
    return groups.map(group => unique(group.map(r => r.id)));
}

function replay(cycles, { assess } = {}) {
    let prior = null;
    return cycles.map(({ now, articles }) => {
        const claims = compare(articles).flatMap(row => row.claims);
        const raw = articles.map(row => {
            const { title, snippet, url, publishedAt, pubDate } = row.article ?? row;
            return { title, snippet, url, publishedAt, pubDate };
        });
        const sources = new Map(deduplicate(raw, now).map(a => [a.id, a]));
        if (assess) for (const c of claims) c.assessment = assess(c);
        prior = linkClaims(claims, now, prior);
        for (const incident of prior.incidents) {
            incident.evidenceFamilies = evidenceFamilies(incident.reportIds, sources);
        }
        return { ...prior, claims };
    });
}

if (require.main === module) {
    const cycles = JSON.parse(require('node:fs').readFileSync(process.argv[2], 'utf8'));
    console.log(JSON.stringify(replay(cycles), null, 2));
}
module.exports = { linkClaims, replay };
