'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRunner } = require('../scan-worker');
const { runPipeline, normalizeArticle, rankNews } = require('../pipeline');
const { triageKey } = require('../llm-triage');
const now = '2026-12-27T12:00:00Z';
const raw = require('../evaluation/cases.json').map(({article},i) =>
    ({ ...article, url: 'https://source.example/' + i, pubDate: now }));

test('worker preserves deterministic pipeline, embeddings, cache keys and news order', async t => {
    const worker = createRunner();
    t.after(() => worker.close());
    const baseline = runPipeline(raw, { now });
    const early = await worker.run('preliminary', raw, now);
    assert.deepEqual(early, { situations: baseline.situations, audit: baseline.audit });
    const articles = await worker.run('prepare', raw, now);
    const embeddingsById = new Map();
    for (const a of articles.slice(0, 4)) {
        a.embedding = [1,0,0];
        embeddingsById.set(a.id, a.embedding);
    }
    const result = await worker.run('finish', articles, { now });
    assert.deepEqual(result, runPipeline(raw, { now, embeddingsById }));
    assert.deepEqual(await worker.run('keys', raw, now), raw.map(r => triageKey(normalizeArticle(r, now))));
    assert.deepEqual(await worker.run('rank', raw, result.situations, now, new Map()),
        rankNews(raw, result.situations, now).slice(0,100));
});

test('a failed job does not poison subsequent work and close rejects new jobs', async () => {
    const worker = createRunner();
    try {
        await assert.rejects(worker.run('prepare', null, now));
        assert.deepEqual(await worker.run('prepare', [], now), []);
    } finally { await worker.close(); }
    await assert.rejects(worker.run('prepare', [], now), /closed/);
});
