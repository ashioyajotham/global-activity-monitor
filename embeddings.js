'use strict';

/**
 * embeddings.js — Batched Gemini Semantic Embeddings & IDF-Weighted Fallback
 *
 * - Batches uncached relevant articles via `gemini-embedding-2:batchEmbedContents`
 *   (`outputDimensionality: 256`, L2-normalized `Float32Array` stored as 1 KB BLOB in SQLite).
 * - Fails open to IDF-weighted rare-token cosine similarity whenever GEMINI_API_KEY is unset
 *   or an embedding call fails.
 */

const { createHash } = require('node:crypto');

function embeddingText(a) {
    return `${a.title}. ${a.triage?.summary || a.snippet || ''}`.slice(0, 600);
}

function embeddingKey(a, dim) {
    return createHash('sha256').update(JSON.stringify([a.id, 'CLUSTERING', dim, embeddingText(a)])).digest('hex');
}

function getEmbeddingConfig() {
    return {
        apiKey: process.env.GEMINI_API_KEY || '',
        model: process.env.GEMINI_EMBEDDING_MODEL || 'gemini-embedding-2',
        dim: 256,
        batchSize: 80,
        dailyBudget: Math.max(1, parseInt(process.env.EMBEDDING_DAILY_BUDGET || '300', 10) || 300),
    };
}

function l2Normalize(values) {
    const arr = new Float32Array(values.length);
    let sumSq = 0;
    for (let i = 0; i < values.length; i++) {
        const v = Number(values[i]) || 0;
        arr[i] = v;
        sumSq += v * v;
    }
    const norm = Math.sqrt(sumSq);
    if (norm > 0) {
        for (let i = 0; i < arr.length; i++) arr[i] /= norm;
    }
    return arr;
}

function cosineSimilarity(vecA, vecB) {
    if (!vecA || !vecB || vecA.length !== vecB.length || !vecA.length) return 0;
    let dot = 0;
    for (let i = 0; i < vecA.length; i++) dot += vecA[i] * vecB[i];
    return dot;
}

function vectorToBlob(float32) {
    return Buffer.from(float32.buffer, float32.byteOffset, float32.byteLength);
}

function blobToVector(buf) {
    if (!buf) return null;
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    const copy = new Uint8Array(b.length);
    copy.set(b);
    return new Float32Array(copy.buffer);
}

async function callGeminiEmbeddingsBatch(articles, config, fetchImpl = fetch) {
    const modelPath = `models/${config.model}`;
    const url = `https://generativelanguage.googleapis.com/v1beta/${modelPath}:batchEmbedContents?key=${encodeURIComponent(config.apiKey)}`;
    const requests = articles.map(a => ({
        model: modelPath,
        taskType: 'CLUSTERING',
        outputDimensionality: config.dim,
        content: {
            parts: [{ text: embeddingText(a) }],
        },
    }));

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    try {
        const res = await fetchImpl(url, {
            method: 'POST',
            signal: ctrl.signal,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ requests }),
        });
        if (!res.ok) {
            const err = new Error(`Embedding HTTP ${res.status}`);
            err.httpStatus = res.status;
            throw err;
        }
        const payload = await res.json();
        const embeddings = payload?.embeddings;
        if (!Array.isArray(embeddings) || embeddings.length !== articles.length) {
            throw new Error('Unexpected batchEmbedContents response shape');
        }
        return embeddings.map(e => Array.isArray(e?.values) && e.values.length ? l2Normalize(e.values) : null);
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Attaches `.embedding` (`Float32Array`) to relevant articles in-place, caching vectors in SQLite.
 */
async function embedArticles(articles, { db, fetchImpl = fetch, now = () => new Date().toISOString() } = {}) {
    const config = getEmbeddingConfig();
    if (!config.apiKey || !db?.getCachedEmbedding) {
        return { enabled: false, model: config.model, cached: 0, embedded: 0, errors: 0 };
    }

    const timestamp = now();
    const today = timestamp.slice(0, 10);
    let budget = db.getState('embeddingBudget', { day: today, calls: 0 });
    if (budget.day !== today) budget = { day: today, calls: 0 };

    const missing = [];
    let cached = 0;

    for (const a of articles) {
        if (a.geoOnly || a.classification?.relevance !== 'relevant') continue;
        const hit = db.getCachedEmbedding(embeddingKey(a, config.dim), config.model);
        if (hit) {
            a.embedding = blobToVector(hit);
            cached++;
        } else {
            missing.push(a);
        }
    }

    let embedded = 0;
    let errors = 0;

    for (let i = 0; i < missing.length; i += config.batchSize) {
        if (budget.calls >= config.dailyBudget) break;
        const batch = missing.slice(i, i + config.batchSize);
        try {
            budget.calls++;
            db.setState('embeddingBudget', budget);
            const vectors = await callGeminiEmbeddingsBatch(batch, config, fetchImpl);
            for (let j = 0; j < batch.length; j++) {
                const vec = vectors[j];
                if (!vec) continue;
                batch[j].embedding = vec;
                db.setCachedEmbedding(embeddingKey(batch[j], config.dim), config.model, vec.length, vectorToBlob(vec), timestamp);
                embedded++;
            }
        } catch (err) {
            errors++;
            console.warn(`[embeddings] Batch failed (falling back to IDF similarity): ${err.cause?.code || err.message}`);
            if ([400, 401, 403, 404, 429].includes(err.httpStatus)) break;
        }
    }

    return { enabled: true, model: config.model, cached, misses: missing.length, embedded, errors, callsToday: budget.calls, dailyBudget: config.dailyBudget };
}

const CLUSTER_STOP_WORDS = new Set([
    'the','a','an','in','on','of','to','and','for','with','at','as','by','is','are','was','were','be','been',
    'after','says','said','say','from','over','into','amid','that','this','its','it','has','have','had','will',
    'new','news','report','reports','reported','reportedly','video','videos','watch','live','updates','latest',
    'today','now','their','his','her','they','who','what','why','how','more','than','about','under','between',
    'against','before','during','through','people','official','officials','local','group','ministry','state',
    'country','region','area','announces','announced','announce','claims','claimed','confirms','confirmed',
    'confirm','according','sources','source','other','further','fresh','also','top','major','several',
]);

const IRREGULAR_STEMS = {
    struck: 'strike', shot: 'shoot', fled: 'flee', met: 'meet', began: 'begin', begun: 'begin',
    sank: 'sink', sunk: 'sink', flew: 'fly', flown: 'fly', dead: 'kill', death: 'kill', deaths: 'kill',
    wounded: 'injure', injured: 'injure', casualties: 'casualty', airstrike: 'strike', airstrikes: 'strike',
};

const CONCEPT_STEMS = {
    airstrik: 'strik', attack: 'strik', bombard: 'bomb',
    weigh: 'review', consider: 'review', option: 'review', discuss: 'review', deliberat: 'review',
};

const GENERIC_EVENT_STEMS = new Set(['strik', 'hit', 'target', 'military', 'forc', 'troop', 'kill', 'clash', 'war', 'conflict']);

function stemToken(raw) {
    let w = IRREGULAR_STEMS[raw] || raw;
    if (w.length > 4 && w.endsWith('ies')) w = w.slice(0, -3) + 'y';
    else if (w.length > 4 && /(?:ches|shes|xes|zes|sses)$/.test(w)) w = w.slice(0, -2);
    else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) w = w.slice(0, -1);

    if (w.length > 6 && w.endsWith('ation')) w = w.slice(0, -5);
    else if (w.length > 6 && w.endsWith('ment')) w = w.slice(0, -4);
    else if (w.length > 5 && w.endsWith('ing')) {
        w = w.slice(0, -3);
        if (w.length > 3 && w.at(-1) === w.at(-2) && !/[lsz]$/.test(w)) w = w.slice(0, -1);
    } else if (w.length > 4 && w.endsWith('ed')) {
        w = w.slice(0, -2);
        if (w.length > 3 && w.at(-1) === w.at(-2) && !/[lsz]$/.test(w)) w = w.slice(0, -1);
    }
    if (w.length >= 5 && w.endsWith('e') && /[^aeiou]e$/.test(w)) w = w.slice(0, -1);
    return CONCEPT_STEMS[w] || w;
}

function clusterTokens(text, excluded = new Set()) {
    const cleaned = String(text || '')
        .replace(/<[^>]*>/g, ' ')
        .replace(/^[^:]{0,80}\blive(?: updates?)?\s*:\s*(?=.{15})/i, '')
        .replace(/\s*[–—-]\s*(?:live(?:\s+updates?)?|as it happened)\s*$/i, '')
        .replace(/\bU\.S\.(?:A\.)?/g, 'usa')
        .replace(/\bUS\b/g, 'usa')
        .replace(/\bU\.K\./g, 'britain')
        .replace(/\bUK\b/g, 'britain')
        .replace(/\bair\s+strikes?\b/gi, 'airstrike')
        .replace(/['’]s\b/g, '')
        .toLowerCase();
    const raw = cleaned.match(/[a-z0-9]+/g) || [];
    const out = [];
    for (const tok of raw) {
        if (tok.length <= 2 || CLUSTER_STOP_WORDS.has(tok) || excluded.has(tok)) continue;
        const stemmed = stemToken(tok);
        if (stemmed.length <= 2 || CLUSTER_STOP_WORDS.has(stemmed) || excluded.has(stemmed)) continue;
        out.push(stemmed);
    }
    return out;
}

/**
 * Corpus-level Inverse Document Frequency (IDF) weighted cosine similarity (offline fallback).
 * Rare proper nouns ("Reko", "Faisaliah", "Pokrovsk", "Bertrand") carry ~3-4x the weight of generic verbs.
 */
function buildIdfTable(documentsTokens) {
    const df = new Map();
    const n = Math.max(1, documentsTokens.length);
    for (const doc of documentsTokens) {
        for (const w of new Set(doc)) df.set(w, (df.get(w) || 0) + 1);
    }
    const idf = new Map();
    for (const [w, count] of df) {
        idf.set(w, Math.log(1 + n / count) + 0.5);
    }
    return idf;
}

function idfCosineSimilarity(tokensA, tokensB, idfMap, excludedSet = new Set(), options = {}) {
    const setA = [...new Set(tokensA)].filter(w => w.length > 2 && !excludedSet.has(w));
    const setB = [...new Set(tokensB)].filter(w => w.length > 2 && !excludedSet.has(w));
    if (!setA.length || !setB.length) return 0;
    const downweightSet = options.downweightSet || null;
    const downweightFactor = options.downweightFactor ?? 0.45;
    const genericSet = options.genericSet || null;
    const weightOf = w => {
        let wt = idfMap?.get(w) ?? (genericSet ? (genericSet.has(w) ? 0.9 : 1.6) : 1.5);
        if (downweightSet?.has(w)) wt *= downweightFactor;
        return wt;
    };
    const weightsA = new Map();
    let normA = 0, normB = 0, dot = 0;
    for (const w of setA) {
        const wt = weightOf(w);
        weightsA.set(w, wt);
        normA += wt * wt;
    }
    for (const w of setB) {
        const wt = weightOf(w);
        normB += wt * wt;
        const wa = weightsA.get(w);
        if (wa !== undefined) dot += wa * wt;
    }
    return normA && normB ? dot / Math.sqrt(normA * normB) : 0;
}

module.exports = {
    getEmbeddingConfig,
    l2Normalize,
    cosineSimilarity,
    vectorToBlob,
    blobToVector,
    callGeminiEmbeddingsBatch,
    embedArticles,
    CLUSTER_STOP_WORDS,
    GENERIC_EVENT_STEMS,
    stemToken,
    clusterTokens,
    buildIdfTable,
    idfCosineSimilarity,
};
