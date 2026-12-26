'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeArticle, runPipeline } = require('../pipeline');
const { triageRawItems } = require('../llm-triage');
const now = '2026-12-26T11:00:00Z';
const story = () => ({ title: 'Kenya adopts new border controls', link: 'https://news.example/1', pubDate: now });
const hit = { relevant: true, category: 'Diplomacy', score: 3, evidenceQuote: 'border controls' };
function options(t, overrides = {}) {
    const old = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = 'test-key';
    t.after(() => { if (old == null) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = old; });
    return { now: () => now, normalizeArticle, fetchImpl: async () => { throw Error('unexpected network'); },
        db: { getState: (_, d) => d, getCachedTriage: () => hit, setState() {}, ...overrides } };
}

test('cached disagreement counts once and records the actual policy safeguard', async t => {
    const raw = [story(), story()];
    await triageRawItems(raw, options(t));
    const { audit, situations } = runPipeline(raw, { now });
    assert.equal(audit.total, 1);
    assert.equal(audit.disagreements, 1);
    assert.equal(audit.rules, 1);
    assert.equal(audit.fallbacks, 0);
    const trace = situations[0].topArticles[0].audit;
    assert.equal(trace.rules, 'Policy');
    assert.equal(trace.gemini, 'Diplomacy');
    assert.equal(trace.route, 'local safeguard');
    assert.equal(trace.locationSource, 'local gazetteer');
});

test('removing the key clears reused decisions without increasing failure counts', async t => {
    const raw = [story()];
    const opts = options(t, { getCachedTriage: () => ({ ...hit, category: 'Policy' }) });
    await triageRawItems(raw, opts);
    const before = runPipeline(raw, { now });
    assert.equal(before.audit.gemini, 1);
    assert.equal(before.audit.routes.cache, 1);
    delete process.env.GEMINI_API_KEY;
    await triageRawItems(raw, opts);
    const { audit } = runPipeline(raw, { now });
    assert.equal(audit.routes.keyless, 1);
    assert.equal(audit.compared, 0);
    assert.equal(audit.rules, 1);
    assert.equal(audit.fallbacks, 0);
});

test('exhausted budget keeps the local result and reports a real fallback', async t => {
    const raw = [story()];
    await triageRawItems(raw, options(t, { getCachedTriage: () => null,
        getState: () => ({ day: now.slice(0, 10), calls: Number.MAX_SAFE_INTEGER }) }));
    const { situations, audit } = runPipeline(raw, { now });
    assert.equal(audit.fallbacks, 1);
    assert.equal(audit.routes['budget exhausted'], 1);
    assert.equal(situations[0].type, 'Policy');
});

test('rejected articles count in the scan even when no situation is shown', async t => {
    const raw = [story()];
    await triageRawItems(raw, options(t, { getCachedTriage: () => ({ relevant: false, reason: 'context' }) }));
    const { situations, audit } = runPipeline(raw, { now });
    assert.equal(audit.irrelevant, 1);
    assert.equal(audit.disagreements, 1);
    assert.equal(situations.length, 0);
});
