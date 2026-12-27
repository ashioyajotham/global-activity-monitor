'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { score, evaluate } = require('../scripts/evaluate-event-roles');

test('unverified venues, missing coverage and pair errors stay distinct', () => {
    const rows = [
        ['a', 'IL', 'LB', 'one', 'x'], ['b', 'IL', null, 'one', 'y'],
        ['c', null, 'IL', 'two', 'x'], ['d', null, null, 'two', null]
    ].map(([id, venue, actual, story, card]) => ({ id, venue, actual, story, card }));
    assert.deepEqual(score(rows).counts, {
        correctPin: 0, wrongPin: 1, missingPin: 1, unsupportedPin: 1, correctAbstention: 1,
        missingStoryRows: 1, linkedPairs: 0, separatePairs: 1, fragmented: 1, overmerged: 1
    });
    assert.throws(() => score([rows[0], rows[0]]), /duplicate/);
    assert.throws(() => score([{ id: 'missing', actual: null }]), /Invalid/);
});

test('offline evaluation counts every venue and every covered pair regardless of input order', () => {
    const fixtures = require('../evaluation/event-roles.json');
    const { counts: c } = evaluate();
    assert.deepEqual(evaluate([...fixtures].reverse()).counts, c);
    assert.equal(c.correctPin + c.wrongPin + c.missingPin + c.unsupportedPin + c.correctAbstention, fixtures.length);
    const n = fixtures.filter(x => x.story).length - c.missingStoryRows;
    assert.equal(c.linkedPairs + c.separatePairs + c.fragmented + c.overmerged, n * (n - 1) / 2);
});
