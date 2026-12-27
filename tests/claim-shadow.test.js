'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compare, validate } = require('../scripts/claim-shadow');
const { normalizeArticle } = require('../pipeline');
const patrol = { title: 'Boko Haram kills 56 Chadian soldiers amid surge in jihadist violence' };
const one = title => compare([{ title }])[0].claim;

test('headline-only patrol remains inspectable even when the baseline excludes it', () => {
    const [a,b] = compare([patrol, { ...patrol, snippet: 'Officials reported an attack in Nigeria.' }]);
    for (const { claim } of [a,b]) {
        assert.equal(claim.action, 'kill');
        assert.equal(claim.quantity, 56);
        assert.deepEqual(claim.targets, [{ text: 'Chadian soldiers', nationality: 'TD' }]);
        assert.deepEqual(claim.actors, [{ kind: 'organization', name: 'Boko Haram' }]);
        assert.equal(claim.venue.status, 'unreported');
        assert.equal(claim.candidate, true);
        assert.equal(claim.occurred, null);
        for (const field of ['actor','target','quantity','action']) assert.ok(claim.evidence.some(e => e.field === field));
    }
    assert.equal(a.claim.reportId, b.claim.reportId);
    assert.notEqual(a.claim.claimId, b.claim.claimId);
    assert.deepEqual(compare([patrol])[0], a);
});

test('context and plans do not become completed attacks', () => {
    for (const title of ['Kenya denies reports of mass displacement',
        'Reports of famine denied in Somalia', 'Army denies airstrikes in Yemen', 'South Sudanese refugee honoured as Poet of the Year in Kenya',
        'What happens if Iran launches a missile test?']) assert.equal(one(title).candidate, false);
    const review = one('US to review potential military action against Cuba');
    assert.equal(review.action, 'review');
    assert.equal(review.impact, 'unknown');
    assert.equal(review.venue.code, undefined);
    assert.equal(one('Kenya enacts immigration law').action, 'policy');
});

test('citations use original offsets and cannot cross into another update', () => {
    const raw = { title: '🌐 News live: Israel kills 4 civilians in Gaza while strikes in Yemen kill 10' };
    const claim = one(raw.title);
    assert.equal(claim.venue.code, 'PS');
    assert.equal(claim.quantity, 4);
    assert.equal(claim.actors[0].name, 'Israel');
    assert.ok(!claim.scope.text.includes('Yemen'));
    assert.equal(claim.scope.start, raw.title.indexOf('Israel'));
    claim.evidence[0].end++;
    assert.throws(() => validate(claim, normalizeArticle(raw)), /Invalid source span/);
    assert.equal(one('Chadian soldiers killed in Nigeria').venue.code, 'NG');
    assert.deepEqual(one('Hezbollah commander killed in Israeli air strike').actors, []);
});

test('recorded model output and labels cannot leak into the keyless comparison', () => {
    const enriched = { ...patrol, _triage: { relevant: false }, _geocoded: true, expected: { country: 'US' } };
    assert.deepEqual(compare([enriched]), compare([patrol]));
    assert.throws(() => compare([{ ...patrol, _authoritative: true }]), /unstructured/);
});
