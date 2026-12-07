'use strict';

/**
 * llm-triage.js — Optional Batched Structured LLM Triage (Gemini API)
 *
 * Runs fail-open on uncached news articles (RSS / GDELT DOC), caching every
 * decision permanently in SQLite (`llm_triage_cache`) by (article_id, model).
 *
 * When GEMINI_API_KEY is unset or an API call fails, the pipeline falls back
 * transparently to the deterministic Phase 1 rules in pipeline.js.
 */

const { lookupCountry } = require('./countries-data');

const ALLOWED_CATEGORIES = new Set([
    'Armed Conflict',
    'Terrorism & Insurgency',
    'Military Operations',
    'Geopolitical Tension',
    'Diplomacy',
    'Civil Unrest',
    'Humanitarian Crisis',
    'Disaster',
]);

function getConfig() {
    return {
        apiKey: process.env.GEMINI_API_KEY || '',
        model: process.env.GEMINI_MODEL || 'gemini-2.5-flash-lite',
        batchSize: Math.max(1, Math.min(25, parseInt(process.env.LLM_BATCH_SIZE || '15', 10) || 15)),
        dailyBudget: Math.max(1, parseInt(process.env.LLM_DAILY_BUDGET || '500', 10) || 500),
    };
}

function isEnabled() {
    return !!getConfig().apiKey;
}

function buildPrompt(batch) {
    const items = batch.map(a => ({
        id: a.id,
        source: a.publisher,
        title: a.title,
        snippet: (a.snippet || '').slice(0, 260),
    }));
    return [
        'You are a strict geopolitical event triage classifier for a global situation monitor.',
        'For each input news article, classify whether it reports a REAL, CURRENT geopolitical, security, humanitarian, or major natural-disaster event.',
        'Reject sports, entertainment, metaphorical language (e.g. "political tsunami", "election battle"), corporate/business earnings, opinion/editorial commentary, historical anniversaries, and negated/denied events (e.g. "no casualties").',
        'Return ONLY a JSON array matching the input ids, where each element has:',
        '- "id": string (exact input id)',
        '- "relevant": boolean',
        '- "category": one of ["Armed Conflict","Terrorism & Insurgency","Military Operations","Geopolitical Tension","Diplomacy","Civil Unrest","Humanitarian Crisis","Disaster"] or null if irrelevant. Use "Terrorism & Insurgency" for non-state militant/extremist/bandit attacks, car bombs, suicide bombings, hostage-takings, and village/mine raids; "Military Operations" for naval/air interdictions, vessel seizures, friendly fire, and force posture; "Geopolitical Tension" for espionage/sabotage accusations, deterrence warnings, sanctions, and ambassador summons; "Diplomacy" for peace talks, treaties, and cooperation summits.',
        '- "severity": continuous number from 1.0 to 10.0 (1 decimal place), or null if irrelevant. Anchors: 1.0-3.5 diplomatic/sanctions/localized protests; 4.0-6.5 active strikes/clashes/moderate disaster/refugee emergency; 7.0-8.5 lethal strikes with casualties/major offensive/declared emergency; 9.0-10.0 mass-casualty war/declared famine/catastrophic M7.5+ disaster',
        '- "locationName": string or null (specific city/region/country where the event occurs, NOT where a politician is speaking)',
        '- "countryCode": 2-letter ISO alpha-2 code (e.g. "UA","PS","SD","IR") or null',
        '- "actors": array of up to 3 key actors/countries/groups involved',
        '- "summary": concise 1-sentence factual summary (max 160 chars)',
        '- "evidenceQuote": short verbatim phrase from title/snippet justifying the classification (or empty string)',
        '- "reason": short tag (e.g. "explicit-event","metaphorical","sports","business","opinion","negated","routine-news")',
        '',
        'Articles:',
        JSON.stringify(items),
    ].join('\n');
}

function validateEntry(entry) {
    if (!entry || typeof entry.id !== 'string' || typeof entry.relevant !== 'boolean') return null;
    const relevant = entry.relevant === true;
    const category = relevant && ALLOWED_CATEGORIES.has(entry.category) ? entry.category : null;
    const rawScore = Number(entry.severity);
    const score = relevant && category && Number.isFinite(rawScore) && rawScore >= 1 && rawScore <= 10
        ? Number(rawScore.toFixed(1)) : null;
    // Fail open: if Gemini said relevant=true with an invalid category/score, reject the entry (null)
    // so deterministic rules classify it instead of caching a false 'irrelevant'.
    if (relevant && (!category || score === null)) return null;

    const countryCode = typeof entry.countryCode === 'string' && /^[A-Z]{2}$/i.test(entry.countryCode.trim())
        ? entry.countryCode.trim().toUpperCase() : null;
    const locationName = typeof entry.locationName === 'string' && entry.locationName.trim()
        ? entry.locationName.trim().slice(0, 80) : null;
    const actors = Array.isArray(entry.actors)
        ? entry.actors.filter(x => typeof x === 'string' && x.trim()).map(x => x.trim().slice(0, 50)).slice(0, 4)
        : [];
    const summary = typeof entry.summary === 'string' ? entry.summary.trim().slice(0, 220) : '';
    const evidenceQuote = typeof entry.evidenceQuote === 'string' ? entry.evidenceQuote.trim().slice(0, 180) : '';
    const reason = typeof entry.reason === 'string' && entry.reason.trim()
        ? entry.reason.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 40)
        : (relevant ? 'llm-event' : 'llm-filtered');

    const country = countryCode ? lookupCountry(countryCode) : null;

    return {
        id: entry.id,
        relevant,
        category: relevant ? category : null,
        score: relevant ? score : null,
        locationName,
        countryCode: country ? country.code : null,
        countryName: country ? country.name : null,
        lat: country ? country.lat : null,
        lng: country ? country.lng : null,
        actors,
        summary,
        evidenceQuote,
        reason,
    };
}

async function callGeminiBatch(batch, config, fetchImpl = fetch) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.model)}:generateContent?key=${encodeURIComponent(config.apiKey)}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 25000);
    try {
        const res = await fetchImpl(url, {
            method: 'POST',
            signal: ctrl.signal,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                contents: [{ role: 'user', parts: [{ text: buildPrompt(batch) }] }],
                generationConfig: {
                    temperature: 0,
                    responseMimeType: 'application/json',
                },
            }),
        });
        if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
        const payload = await res.json();
        const text = payload?.candidates?.[0]?.content?.parts?.[0]?.text || '';
        const parsed = JSON.parse(text);
        if (!Array.isArray(parsed)) throw new Error('Gemini output was not a JSON array');
        return parsed.map(validateEntry).filter(Boolean);
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Enriches raw items in-place with `_triage` when GEMINI_API_KEY is configured.
 * Uses SQLite cache so each article is triaged at most once per model.
 */
async function triageRawItems(rawItems, { db, normalizeArticle, fetchImpl = fetch, now = () => new Date().toISOString() } = {}) {
    const config = getConfig();
    if (!config.apiKey) return { enabled: false, model: config.model, cached: 0, triaged: 0, errors: 0 };

    const timestamp = now();
    const today = timestamp.slice(0, 10);
    let budget = db.getState('llmTriageBudget', { day: today, calls: 0 });
    if (budget.day !== today) budget = { day: today, calls: 0 };

    const toTriage = [];
    const itemById = new Map();
    let cached = 0;

    for (const raw of rawItems) {
        if (raw._authoritative || raw._isGdelt) continue;
        const normalized = normalizeArticle(raw, timestamp);
        if (!normalized.title || !/^(english|en)$/i.test(normalized.language)) continue;
        if (itemById.has(normalized.id)) continue;
        itemById.set(normalized.id, raw);

        const hit = db.getCachedTriage(normalized.id, config.model);
        if (hit) {
            raw._triage = { ...hit, model: config.model };
            cached++;
        } else {
            toTriage.push(normalized);
        }
    }

    let triaged = 0;
    let errors = 0;

    for (let i = 0; i < toTriage.length; i += config.batchSize) {
        if (budget.calls >= config.dailyBudget) break;
        const batch = toTriage.slice(i, i + config.batchSize);
        budget.calls++;
        db.setState('llmTriageBudget', budget);
        try {
            const results = await callGeminiBatch(batch, config, fetchImpl);
            for (const entry of results) {
                db.setCachedTriage(entry.id, config.model, entry, timestamp);
                const raw = itemById.get(entry.id);
                if (raw) raw._triage = { ...entry, model: config.model };
                triaged++;
            }
        } catch (err) {
            errors++;
            console.warn(`[llm-triage] Batch failed (falling back to rules): ${err.message}`);
        }
    }

    return { enabled: true, model: config.model, cached, triaged, errors, callsToday: budget.calls, dailyBudget: config.dailyBudget };
}

module.exports = {
    getConfig,
    isEnabled,
    buildPrompt,
    validateEntry,
    callGeminiBatch,
    triageRawItems,
};
