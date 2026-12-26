'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../public/forecast');
const start = '2026-12-26T12:00:00Z';
const deadline = '2027-01-10T15:00:00+03:00';
const input = { question: 'Will the bill pass?', probability: 0.7, deadline, criteria: 'Recorded final vote' };
const item = F.create(input, start, 'a');

test('forecast creation validates the question, odds and a strictly future deadline', () => {
  for (const change of [{ deadline: start }, { deadline: 'no' }, { probability: NaN }, { probability: 70 },
    { probability: -1 }, { probability: null }, { criteria: ' ' }, { question: '' }]) {
    assert.throws(() => F.create({ ...input, ...change }, start, 'x'));
  }
  assert.equal(item.deadline, '2027-01-10T12:00:00.000Z');
  assert.equal(F.status(item, start), 'open');
  assert.equal(F.status(item, deadline), 'due');
});

test('no automatic resolution, no premature negative outcomes, no retrospective changes', () => {
  for (const value of ['no','void']) assert.throws(() => F.resolve(item, value, 'pending', start));
  assert.throws(() => F.resolve(item, 'yes', ' ', start));
  assert.throws(() => F.resolve(item, 'yes', 'vote', '2026-01-01'));
  assert.throws(() => F.resolve(item, 'maybe', 'vote', deadline));
  const yes = F.resolve(item, 'yes', 'vote recorded', start);
  assert.throws(() => F.resolve(yes, 'no', 'updated', deadline));
  assert.equal(item.resolution, null);
  assert.equal(yes.probability, item.probability);
});

test('Brier counts only binary outcomes, including exact zero and one', () => {
  const yes = F.resolve(item, 'yes', 'vote recorded', deadline);
  const no = F.resolve(item, 'no', 'deadline passed', deadline);
  const unknown = F.resolve(item, 'void', 'records unavailable', deadline);
  assert.equal(F.summary([item, unknown], deadline).brier, null);
  const result = F.summary([item, yes, no, unknown], deadline);
  assert.equal(result.n, 2);
  assert.equal(result.void, 1);
  assert.equal(result.due, 1);
  assert.ok(Math.abs(result.brier - 0.29) < 1e-12);
  assert.equal(F.score({ ...yes, probability: 1 }), 0);
  assert.equal(F.score({ ...no, probability: 1 }), 1);
  assert.equal(F.score({ ...no, probability: 0 }), 0);
});

test('the stored dossier survives a rotating feed and omits private model data', () => {
  const act = { id: 'id', score: 5, topArticles: [{ id: 'a', title: 'Initial title', _triage: { secret: 'omit' } }] };
  const saved = JSON.stringify(F.snapshot(act, start));
  act.topArticles[0].title = 'Changed';
  assert.equal(JSON.parse(saved).sources[0].title, 'Initial title');
  assert.ok(!saved.includes('secret'));
});
