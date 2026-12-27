'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const db = require('../db');
const { normalizeArticle } = require('../pipeline');
const { triageKey, triageRawItems, getConfig } = require('../llm-triage');
const { embedArticles } = require('../embeddings');
const now = () => '2026-12-27T06:20:00Z';
const raw = { title: 'Kenya approves border controls', url: 'https://test.example/story', pubDate: now() };

function setup(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gam-cache-'));
    const file = path.join(dir, 'test.db');
    const previous = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = 'mock';
    db.init(file);
    t.after(() => {
        db.close();
        fs.rmSync(dir, { recursive: true });
        if (previous == null) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = previous;
    });
    return file;
}

test('same SQLite file reuses negative decisions after restart, edited report at same URL misses', async t => {
    const file = setup(t);
    const a = normalizeArticle(raw, now());
    const model = getConfig().model;
    db.setCachedTriage(triageKey(a), model, { id: a.id, relevant: false }, now());
    db.close();
    db.init(file);
    let calls = 0;
    const opts = { db, now, normalizeArticle, fetchImpl: async () => { calls++; return { ok: false, status: 429 }; } };
    assert.equal((await triageRawItems([{ ...raw }], opts)).cached, 1);
    assert.equal(calls, 0);
    const result = await triageRawItems([{ ...raw, snippet: 'New casualty figures' }], opts);
    assert.equal(result.misses, 1);
    assert.equal(calls, 1);
    assert.equal(result.errors, 1);
    assert.equal(db.getState('llmTriageBudget').calls, 1);
});

test('embedding cache follows actual text and failures count toward budget', async t => {
    setup(t);
    const report = () => ({ id: 'one', title: raw.title, classification: { relevance: 'relevant' } });
    const opts = { db, now, fetchImpl: async () => ({ ok: true, json: async () =>
        ({ embeddings: [{ values: Array(256).fill(1) }] }) }) };
    assert.equal((await embedArticles([report()], opts)).embedded, 1);
    assert.equal((await embedArticles([report()], opts)).cached, 1);
    const changed = { ...report(), triage: { summary: 'New assessment' } };
    const result = await embedArticles([changed], { ...opts, fetchImpl: async () => ({ ok: false, status: 429 }) });
    assert.equal(result.errors, 1);
    assert.equal(result.misses, 1);
    assert.equal(db.getState('embeddingBudget').calls, 2);
});
