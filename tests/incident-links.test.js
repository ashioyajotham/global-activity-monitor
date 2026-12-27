'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { linkClaims, replay } = require('../scripts/link-claims');
const { compare } = require('../scripts/claim-shadow');
const { evaluate } = require('../scripts/evaluate-incident-links');
const rows = require('../evaluation/incident-links.json');
const now = '2026-12-27T06:30:00Z';
const time = hours => new Date(Date.parse(now) + hours * 3600000).toISOString();
const raw = (key, title, hours = 0) => ({ title, publishedAt: time(hours), url: 'https://' + key + '.example/item' });
const report = key => raw(key, rows.find(r => r[0] === key)[3]);
const claims = articles => compare(articles).flatMap(x => x.claims);
const scan = articles => linkClaims(claims(articles), now);

test('incident and storyline benchmarks score all covered pairs separately', () => {
    const result = evaluate();
    assert.deepEqual(result.missing, []);
    assert.deepEqual(result.failures, []);
    assert.equal(result.incident.linked, 2);
    assert.equal(result.story.linked, 19);
    for (const counts of [result.incident, result.story]) assert.equal(counts.linked + counts.separate, 210);
});

test('permutations, lead changes and duplicate feed entries do not change proposals', () => {
    const input = claims(rows.map(([key]) => report(key)));
    const before = structuredClone(input);
    const result = linkClaims(input, now);
    assert.deepEqual(linkClaims([...input, input[0]].reverse(), now), result);
    assert.deepEqual(input, before);
    assert.equal(result.incidents.length, rows.length - 2);
});

test('ambiguous time bridges never join incompatible reports', () => {
    const batch = [0,-5,-10].map((hours,i) => raw('a'+i, report('patrol-a').title, hours));
    const result = scan(batch);
    assert.equal(result.incidents.length, 3);
    assert.ok(result.incidents.every(i => i.ambiguous));
    assert.ok(result.decisions.some(d => d.reason === 'outside publication window'));
});

test('a generic report cannot join two named cities or copy a pin', () => {
    const title = report('israel').title;
    const input = claims([report('israel'), report('confirmation'), raw('b', title.replace('Beirut','Tripoli'))]);
    const result = linkClaims(input, now);
    assert.equal(result.incidents.length, 3);
    assert.equal(input[1].venue.status, 'unreported');
    assert.ok(result.decisions.some(d => d.reason === 'different localities' || d.reason === 'different countries'));
});

test('an unlocated role with competing country pairs cannot choose a storyline', () => {
    const result = scan([report('israel'), report('unnamed'), raw('third', 'Israel kills Hezbollah commander in Syria')]);
    assert.equal(result.stories.length, 3);
    assert.ok(result.incidents.some(i => i.storyEvidence.some(d => d.alternatives?.length === 2)));
});

test('one report, two clauses, no extra source or inferred coordinates', () => {
    const [result] = replay([{ now, articles: [raw('wire', 'Israel kills 4 people in Gaza while strikes in Yemen kill 6 people')] }]);
    assert.equal(result.incidents.length, 2);
    assert.equal(new Set(result.incidents.flatMap(i => i.reportIds)).size, 1);
    assert.equal(result.stories.length, 2);
    assert.deepEqual(result.claims.map(c => c.quantity), [4,6]);
});

test('identity survives source loss and a snippet edit but never follows URL reuse alone', () => {
    const a = report('patrol-a'), b = report('patrol-b');
    const [first, next, revised, replaced] = replay([[a,b],[a],[{ ...a, snippet: 'Further details expected.' }],
        [{ ...a, title: 'Floods damage homes in Cuba' }]].map((articles,i) => ({ now: time(i), articles })));
    assert.equal(first.incidents[0].id, next.incidents[0].id);
    assert.equal(next.incidents[0].id, revised.incidents[0].id);
    assert.notEqual(revised.incidents[0].id, replaced.incidents[0].id);
    assert.notEqual(next.claims[0].claimId, revised.claims[0].claimId);
});

test('split and merge retain lineage without mutating earlier output', () => {
    const a = report('patrol-a'), b = report('patrol-b');
    const bridge = raw('other', a.title, -9);
    b.publishedAt = time(-5);
    const [first, split, merge] = replay([[a,b],[a,b,bridge],[a,b]].map((articles,i) => ({ now: time(i), articles })));
    assert.equal(first.incidents.length, 1);
    assert.equal(split.incidents.filter(i => i.transition === 'split').length, 2);
    assert.equal(merge.incidents[0].transition, 'merge');
    assert.equal(merge.incidents[0].parents.length, 2);
    assert.notEqual(first.incidents[0].id, merge.incidents[0].id);
});

test('context and stale, future or undated evidence never anchor links', () => {
    const result = scan([raw('old', report('israel').title, -25), raw('future',report('israel').title, 1),
        { title: report('israel').title }, raw('denial','Army denies airstrikes in Yemen'), report('unnamed')]);
    assert.deepEqual(result.excluded.map(e => e.reason).sort(), ['context only','expired','future','undated']);
    assert.equal(result.incidents.length, 1);
    assert.equal(result.stories[0].label, 'Israel · Hezbollah');
    assert.throws(() => linkClaims([],time(-1),result), /scan time/);
});

test('a named headline and its venue detail stay one report and one evidence family', () => {
    const a = report('confirmation');
    a.snippet = 'Hezbollah has confirmed that its chief of staff, Bilal Abou Issa, was killed in an Israeli strike in Mount Lebanon area.';
    const [r] = replay([{ now, articles: [a, report('unnamed')] }]);
    assert.equal(r.claims.length, 3);
    assert.equal(r.incidents.length, 2);
    assert.equal(r.stories.length, 1);
    assert.equal(r.stories[0].label, 'Israel · Lebanon');
    assert.equal(r.incidents.find(i => i.claimIds.length === 2).evidenceFamilies.length, 1);
    assert.equal(r.claims[0].venue.status, 'unreported');
    assert.equal(r.claims[1].venue.code, 'LB');
});

test('copied wording and common publishers cannot multiply evidence families', () => {
    const a = report('patrol-a');
    const b = { ...report('patrol-b'), url: a.url + '/more' };
    const copy = raw('syndicated', a.title);
    const [s] = replay([{ now, articles: [a,b,copy] }]);
    assert.equal(s.incidents.length, 1);
    assert.equal(s.incidents[0].reportIds.length, 3);
    assert.equal(s.incidents[0].evidenceFamilies.length, 1);
});

test('opposite actors, different bounds and victim nationality cannot imply corroboration', () => {
    const r = scan([report('patrol-a'), raw('b','Boko Haram kills at least 56 Chadian soldiers'),
        raw('c','Boko Haram kills 56 Chadian soldiers in Nigeria')]);
    assert.equal(r.incidents.length, 3);
    assert.ok(!r.stories.some(s => s.label === 'Nigeria · Chad'));
    const opposite = scan([raw('a','Israel kills 4 people in Gaza'), raw('b','Hamas kills 4 people in Gaza')]);
    assert.equal(opposite.incidents.length, 2);
});
