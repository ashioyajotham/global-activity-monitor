'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../public/forecast');

const start = '2026-12-26T12:00:00.000Z';
const mid = '2026-12-29T12:00:00.000Z';
const deadline = '2027-01-02T12:00:00.000Z';
const input = { question: 'Will a regional ceasefire hold for 7 days?', probability: 0.7, deadline, criteria: 'Observed halt in strikes' };
const item = F.create(input, start, 'fc-1');

test('forecast creation validates question, odds, deadline and computes exact Brier stakes', () => {
  for (const bad of [
    { deadline: start }, { deadline: 'not-a-date' },
    { probability: NaN }, { probability: 70 }, { probability: -0.1 }, { probability: null },
    { question: '' }, { question: '   ' },
  ]) {
    assert.throws(() => F.create({ ...input, ...bad }, start, 'bad'));
  }
  assert.equal(item.version, 2);
  assert.equal(item.probability, 0.7);
  assert.equal(item.deadline, deadline);
  assert.equal(F.status(item, start), 'open');
  assert.equal(F.status(item, deadline), 'due');
  assert.deepEqual(F.stakes(0.35), { ifYes: 0.423, ifNo: 0.123 });
  assert.deepEqual(F.stakes(0.5), { ifYes: 0.25, ifNo: 0.25 });
});

test('early resolution allows Yes, No, and Void once created, without retrospective changes', () => {
  assert.throws(() => F.resolve(item, 'yes', 'too early', '2026-01-01T00:00:00Z'));
  assert.throws(() => F.resolve(item, 'maybe', 'invalid', mid));

  const earlyYes = F.resolve(item, 'yes', 'Ceasefire signed', mid);
  const earlyNo = F.resolve(item, 'no', 'Fresh strikes broke truce on Day 3', mid);
  const earlyVoid = F.resolve(item, 'void', '', mid);

  assert.equal(F.status(earlyYes, mid), 'yes');
  assert.equal(F.status(earlyNo, mid), 'no');
  assert.equal(F.status(earlyVoid, mid), 'void');
  assert.throws(() => F.resolve(earlyYes, 'no', 'reopen', deadline));
  assert.equal(earlyYes.probability, 0.7);
});

test('Opening Brier, Revision Value delta, Brier Skill Score, and 5-bucket calibration work cleanly', () => {
  const f1 = F.create({ question: 'Q1', probability: 0.35, deadline }, start, 'f1');
  const revised = F.revise(f1, 0.15, 'Fresh bombardment', mid);
  assert.equal(revised.probability, 0.35);
  assert.equal(F.latestProbability(revised), 0.15);

  const resolvedNo = F.resolve(revised, 'no', 'Escalated through Day 7', deadline);
  // Opening Brier = (0.35 - 0)^2 = 0.1225; Final Brier = (0.15 - 0)^2 = 0.0225
  assert.ok(Math.abs(F.score(resolvedNo) - 0.1225) < 1e-6);
  assert.ok(Math.abs(F.latestScore(resolvedNo) - 0.0225) < 1e-6);
  // Positive delta = updates improved accuracy by +0.100
  assert.ok(Math.abs(F.revisionDelta(resolvedNo) - 0.1) < 1e-4);

  const f2 = F.resolve(F.create({ question: 'Q2', probability: 0.85, deadline }, start, 'f2'), 'yes', '', deadline);
  const f3 = F.resolve(F.create({ question: 'Q3', probability: 0.85, deadline }, start, 'f3'), 'no', '', deadline);
  const fVoid = F.resolve(F.create({ question: 'Q4', probability: 0.6, deadline }, start, 'f4'), 'void', '', deadline);
  const open = F.create({ question: 'Q5', probability: 0.5, deadline }, start, 'f5');

  const stats = F.summary([resolvedNo, f2, f3, fVoid, open], mid);
  assert.equal(stats.open, 1);
  assert.equal(stats.due, 0);
  assert.equal(stats.resolved, 4);
  assert.equal(stats.n, 3);
  assert.equal(stats.void, 1);
  const expectedBrier = (0.1225 + 0.0225 + 0.7225) / 3;
  assert.ok(Math.abs(stats.brier - expectedBrier) < 1e-3);
  assert.ok(Math.abs(F.skillScore(0.125) - 0.5) < 1e-4);

  const cal = F.calibration([resolvedNo, f2, f3, fVoid]);
  assert.deepEqual(cal, [
    { label: '21–40%', total: 1, yes: 0, avgPredictedPct: 35, actualYesPct: 0 },
    { label: '81–100%', total: 2, yes: 1, avgPredictedPct: 85, actualYesPct: 50 },
  ]);
});

test('Day-0 baseline freezes prior headlines and collect() only returns post-creation in-window reports', () => {
  const story = { id: 'story-ir-us', key: 'coalition/IL/IR/US', label: 'Iran · Israel · United States' };
  const actBefore = {
    id: 'sit-1',
    score: 8.2,
    storyline: story,
    type: 'Armed Conflict',
    topArticles: [
      { id: 'prior-1', title: 'US and Israel strike targets in Iran', publishedAt: '2026-12-26T08:00:00Z', _triage: { secret: 'omit' } },
    ],
  };

  const snap = F.snapshot(actBefore, start, [actBefore]);
  assert.ok(!JSON.stringify(snap).includes('secret'));

  const fc = F.create({
    question: 'Will strikes halt within 7 days?',
    probability: 0.3,
    deadline,
    snapshot: snap,
  }, start, 'fc-live', [actBefore]);

  assert.equal(fc.baseline.length, 1);
  assert.equal(fc.baseline[0].id, 'prior-1');
  assert.deepEqual(fc.trajectory, {
    startScore: 8.2, peakScore: 8.2, latestScore: 8.2, latestAt: start, active: true,
  });

  const actAfter = {
    ...actBefore,
    score: 9.0,
    topArticles: [
      { id: 'prior-1', title: 'US and Israel strike targets in Iran', publishedAt: '2026-12-26T08:00:00Z' },
      { id: 'new-1', title: 'Fresh wave of missiles hits regional bases', publishedAt: mid },
      { id: 'after-deadline', title: 'Late report after close', publishedAt: '2027-01-05T12:00:00Z' },
    ],
  };

  const collected = F.collect(fc, [actAfter], deadline);
  assert.deepEqual(collected.map(c => c.id), ['new-1']);
  assert.equal(F.collect(fc, [actAfter], deadline, collected), collected);

  const traj1 = F.updateTrajectory(fc, [actAfter], mid);
  assert.equal(traj1.startScore, 8.2);
  assert.equal(traj1.peakScore, 9.0);
  assert.equal(traj1.latestScore, 9.0);

  const traj2 = F.updateTrajectory({ ...fc, trajectory: traj1 }, [{ ...actAfter, score: 6.4 }], '2027-01-01T12:00:00Z');
  assert.equal(traj2.peakScore, 9.0);
  assert.equal(traj2.latestScore, 6.4);
  assert.equal(traj2.active, true);
});

test('custom comma-separated keywords match Live Wire reports and legacy Ask GAM records normalize cleanly', () => {
  const fc = F.create({
    question: 'Will Hormuz tanker traffic halt?',
    probability: 0.4,
    deadline,
    keywords: 'Strait of Hormuz, tanker halt',
  }, start, 'fc-kw');

  const wire = [{
    id: 'wire-1',
    region: 'Live Wire',
    type: 'Geopolitical Tension',
    topArticles: [{ id: 'w1', title: 'Shipping firms suspend Strait of Hormuz transit', publishedAt: mid }],
  }];
  assert.equal(F.collect(fc, wire, mid).length, 1);

  // Legacy v1 `mode: 'ask'` record with probability: null still loads and can be assigned odds
  const legacyRaw = { id: 'old-ask', mode: 'ask', question: 'Legacy question?', probability: null, created: start, deadline };
  const norm = F.normalizeRecord(legacyRaw);
  assert.equal(norm.legacyUnscored, true);
  assert.equal(F.score(norm), null);
  const upgraded = F.revise(norm, 0.65, '', mid);
  assert.equal(upgraded.probability, 0.65);
  assert.equal(upgraded.legacyUnscored, false);

  // Export & Import round-trip
  const bundle = F.exportBundle([fc], { [fc.id]: [{ id: 'w1', title: 'Report', publishedAt: mid }] });
  const parsed = F.parseImportBundle(JSON.stringify(bundle));
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].record.id, 'fc-kw');
  assert.equal(parsed[0].reports.length, 1);
});
