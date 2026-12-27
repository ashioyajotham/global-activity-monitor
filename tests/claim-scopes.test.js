'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compare, extractClaims, validate } = require('../scripts/claim-shadow');
const { normalizeArticle } = require('../pipeline');
const cases = require('../evaluation/claim-scopes.json');

for (const row of cases) test('separate event scopes · ' + row.id, () => {
    const article = normalizeArticle(row);
    const { claims } = extractClaims(article);
    assert.deepEqual(claims.map(c => [c.action, c.venue.code ?? null, c.quantity, c.candidate]), row.expected);
    assert.equal(new Set(claims.map(c => c.claimId)).size, claims.length);
    assert.equal(new Set(claims.map(c => c.reportId)).size, 1);
    for (const c of claims) validate(c, article);
    const [result] = compare([row]);
    assert.deepEqual(result.claims, claims);
    assert.deepEqual(result.claim, claims[0]);
});

test('roundup preserves attribution, lower bounds and the second mention without pooling counts', () => {
    const [gaza, yemen, beirut] = compare(cases)[0].claims;
    assert.equal(gaza.restatements.length, 1);
    assert.equal(gaza.restatements[0].source, 'snippet');
    assert.equal(gaza.qualifier, 'at least');
    assert.equal(yemen.qualifier, 'at least');
    assert.equal(yemen.outcome, 'killed');
    assert.equal(beirut.venue.name, 'Beirut');
    assert.doesNotMatch(gaza.brief, /Yemen|other Mideast/);
    assert.doesNotMatch(yemen.brief, /Gaza|Meanwhile/);
    assert.deepEqual(yemen.actors, []);
    assert.equal(beirut.quantity, null);
});

test('unresolved fragments stay available without borrowing a venue or actor', () => {
    const [row] = compare([{ title: 'Israel kills 4 people in Gaza', snippet: 'Officials reported an attack. A separate attack kills 4 people in Gaza.' }]);
    assert.equal(row.remainder.length, 1);
    assert.equal(row.claims.length, 2);
    assert.deepEqual(row.claims[1].actors, []);
    assert.equal(row.claims[1].quantity, 4);
    assert.equal(row.claims[1].scope.source, 'snippet');
});

test('a repeated string cannot move evidence between fields or adjacent sentences', () => {
    const article = normalizeArticle({ title: '🌐 Updates live: Protests in Beirut', snippet: 'Officials spoke. Protests in Gaza.' });
    const { claims } = extractClaims(article);
    assert.equal(claims.length, 2);
    const cue = claims[1].evidence.find(e => e.field === 'action');
    cue.source = 'title';
    cue.start = claims[0].scope.start;
    cue.end = cue.start + cue.text.length;
    assert.throws(() => validate(claims[1], article), /outside/);
});

test('abbreviations and place lists do not create false sentence boundaries', () => {
    const [row] = compare([{ title: 'U.S. military reports protests in Beirut and Tripoli' }]);
    assert.equal(row.claims.length, 1);
    assert.match(row.claim.scope.text, /^U.S. military/);
    assert.equal(row.claim.venue.status, 'ambiguous');
});

test('different death tolls retain their own bounds', () => {
    const [a,b] = compare([cases.find(c => c.id === 'tolls')])[0].claims;
    assert.equal(a.qualifier, 'at least');
    assert.equal(b.qualifier, 'over');
    assert.equal(b.evidence.find(e => e.field === 'quantity').text, 'over 70');
    assert.equal(b.outcome, 'killed');
});
