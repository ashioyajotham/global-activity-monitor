'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { evaluate, sample, reviews } = require('../scripts/evaluate');
const { replay, snapshots } = require('../scripts/replay');
const { runPipeline } = require('../pipeline');
const cases = require('../evaluation/cases.json');
const cycles = require('../evaluation/cycles.json');

test('development suite preserves precision, recall and original P0 cases', () => {
    const { rules, rows } = evaluate(cases);
    assert.equal(rules.n, 72);
    assert.ok(rules.fp <= 4 && rules.fn <= 1 && rules.countryRecall >= 0.9375);
    for (const id of ['v1-019','v1-020','v1-037','v1-049','v1-061','v1-069']) {
        const row = rows.find(r => r.id === id);
        assert.equal(row.rules.category, row.expected.category, id);
    }
    assert.throws(() => evaluate([cases[0], cases[0]]), /duplicate/);
    assert.throws(() => evaluate([{ ...cases[0], expected: {} }]), /Invalid/);
});

test('only usable recorded triage enters a same-input comparison', () => {
    const recorded = { relevant: true, category: 'Policy', evidenceQuote: 'bans exports', score: 2, model: 'fixture' };
    const missed = { id: 'paired', article: { title: 'Kenya bans exports' }, expected: { category: 'Policy' } };
    const result = evaluate([{ ...missed, recorded }, { ...cases[0], recorded }, cases[1]]);
    assert.equal(result.rules.n, 3);
    assert.equal(result.paired.fixture.rules.n, 1);
    assert.equal(result.paired.fixture.hybrid.tp, 1);
    assert.equal(result.paired.fixture.rules.precision, null);
});

test('a situation flag never automatically becomes an article label', () => {
    const flag = { id: 's', label: 'False positive', sources: [{ id: 'a', title: 'News' }] };
    const queue = reviews([flag, { ...flag, id: 't' }]);
    assert.equal(queue.length, 1);
    assert.equal(queue[0].flags.length, 2);
    assert.equal(evaluate([...queue, cases[0]]).pending, 1);
    assert.throws(() => evaluate(queue), /No adjudicated/);
});

test('raw replay respects failed cycles, strips stored model output and rejects time reversal', () => {
    const steps = [...replay(cycles, true)];
    assert.deepEqual(steps.map(s => s.alerts.length), [0,0,0,0,1]);
    assert.equal(new Set(steps.map(s => s.situations[0].id)).size, 1);
    const altered = structuredClone(cycles[0]);
    altered.articles[0]._triage = { relevant: false };
    assert.equal([...replay([altered])][0].situations.length, 0);
    assert.equal([...replay([altered], true)][0].situations.length, 1);
    assert.throws(() => [...replay(cycles.slice().reverse())], /out-of-order/);
});

test('archive sampling retains negatives and snapshot replay uses original situations', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gam-eval-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'archive.db');
    const db = require('../db');
    db.init(file);
    let previous = [];
    try {
        for (const cycle of cycles) {
            const { now, articles, successful } = cycle;
            const raw = [...articles, { title: 'Poetry in Kenya', url: 'https://arts.example/1', pubDate: now }];
            const result = runPipeline(raw, { now, previous });
            previous = result.situations;
            db.storeCycle(result, { status: successful ? 'ok' : 'partial' }, {}, [], now);
        }
    } finally { db.close(); }
    const rows = sample(file, 500);
    assert.equal(rows.length, 3);
    assert.ok(rows.every(r => r.expected === null));
    assert.ok(rows.some(r => r.article.title === 'Poetry in Kenya'));
    assert.deepEqual([...replay(snapshots(file))].map(s => s.alerts.length), [0,0,0,0,1]);
});
