'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { runPipeline, classify, normalizeArticle } = require('../pipeline');
const { triageRawItems } = require('../llm-triage');
const { embedArticles } = require('../embeddings');
const now = '2026-12-26T20:35:00Z';
const article = (title, extra = {}) => ({ title, link: 'https://example.org/story', pubDate: now, ...extra });
const decision = (title, extra) => classify(normalizeArticle(article(title, extra), now));
const poet = 'South Sudanese refugee honoured as ‘Poet of the Year’ in Kenya';
const model = { relevant: true, category: 'Humanitarian Crisis', score: 8, evidenceQuote: 'refugee' };

test('award is context on both paths and South Sudanese resolves as a compound', () => {
    for (const _triage of [undefined, model]) {
        const raw = article(poet, { _triage, snippet: 'A South Sudanese poet living in one of the world’s largest refugee camps has been recognised as Poet of the Year.' });
        const r = runPipeline([raw], { now });
        assert.equal(r.situations.length, 0);
        assert.deepEqual(r.articles[0].countries, ['KE', 'SS']);
    }
});

test('status, denial, forecast and retrospective alone cannot establish displacement', () => {
    for (const title of ['Refugee wins scholarship in Kenya', 'Kenya denies reports of mass displacement',
        'Risk of mass displacement in Kenya', 'Mass displacement denied in Kenya',
        'Anniversary of mass displacement in Kenya', 'Kenya could face famine']) {
        assert.equal(decision(title).score, null, title);
    }
});

test('preserves real impacts and does not manufacture a shelter emergency', () => {
    for (const [title, category] of [
        ['Floods force 500 families to flee refugee camp in Kenya', 'Disaster'],
        ['Refugee poet killed in airstrike in Sudan', 'Armed Conflict'],
        ['Refugee camp in Kenya runs out of drinking water', 'Humanitarian Crisis'],
        ['Mass displacement in Sudan', 'Humanitarian Crisis'],
        ['Thousands displaced in Kenya', 'Humanitarian Crisis'],
    ]) {
        const [s] = runPipeline([article(title)], { now }).situations;
        assert.equal(s?.type, category, title);
        assert.doesNotMatch(s.severityReason, /shelter emergency|declared famine/i);
    }
});

test('policy has a distinct route, including with a stale diplomatic classification', () => {
    const title = 'Kenya approves new refugee policy to strengthen cooperation';
    assert.equal(decision(title).category, 'Policy');
    assert.equal(decision(title, { _triage: { ...model, category: 'Diplomacy' } }).category, 'Policy');
    assert.equal(decision('Kenya signs security treaty with Uganda').category, 'Diplomacy');
    assert.equal(decision('Kenya imposes sanctions on Uganda').category, 'Geopolitical Tension');
    assert.equal(decision('Kenya could adopt new refugee policy').score, null);
});

test('empty or invented quotes cannot change category or coordinates', () => {
    for (const evidenceQuote of ['', 'famine declared']) {
        const a = normalizeArticle(article('Kenya adopts new border controls', {
            _triage: { ...model, evidenceQuote, countryCode: 'US', lat: 37, lng: -90 },
        }), now);
        assert.equal(a.triage, null);
        assert.equal(classify(a).category, 'Policy');
        assert.equal(a.location.country, 'KE');
    }
});

test('without a key neither stage attempts inference', async t => {
    const old = process.env.GEMINI_API_KEY;
    t.after(() => { if (old === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = old; });
    delete process.env.GEMINI_API_KEY;
    let calls = 0;
    const opts = { normalizeArticle, fetchImpl: async () => { calls++; } };
    const raw = [article('Kenya adopts new border controls')];
    assert.equal((await triageRawItems(raw, opts)).enabled, false);
    const result = runPipeline(raw, { now });
    await embedArticles(result.articles, opts);
    assert.equal(result.situations[0].type, 'Policy');
    assert.equal(calls, 0);
});

test('fresh invalid responses and unrelated IDs never enter cache', async t => {
    const old = process.env.GEMINI_API_KEY;
    t.after(() => { if (old === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = old; });
    process.env.GEMINI_API_KEY = 'stub';
    const raw = article('Kenya adopts new border controls');
    const id = normalizeArticle(raw, now).id;
    const saved = [];
    const db = { getState: (_, d) => d, setState() {}, getCachedTriage: () => null,
        setCachedTriage: key => saved.push(key) };
    const text = JSON.stringify([{ ...model, id, severity: 8 }, { id: 'unknown', relevant: false }]);
    const fetchImpl = async () => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }) });
    const result = await triageRawItems([raw], { db, normalizeArticle, now: () => now, fetchImpl });
    assert.equal(result.callsToday, 1);
    assert.equal(result.errors, 0);
    assert.deepEqual(saved, []);
    assert.equal(runPipeline([raw], { now }).situations[0].type, 'Policy');
});

test('a cached matching quote alone cannot establish a historical or denied crisis', () => {
    for (const title of ['Kenya denies mass displacement', 'Mass displacement in Kenya years ago']) {
        const _triage = { ...model, evidenceQuote: 'mass displacement' };
        assert.equal(decision(title, { _triage }).score, null);
    }
});
