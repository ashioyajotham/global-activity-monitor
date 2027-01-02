'use strict';

/**
 * llm-triage.js — Optional Batched Structured LLM Triage (Gemini API)
 *
 * Runs fail-open on uncached news articles (RSS / GDELT DOC), caching every
 * decision in SQLite by article revision, prompt and model.
 *
 * When GEMINI_API_KEY is unset or an API call fails, the pipeline falls back
 * transparently to the deterministic Phase 1 rules in pipeline.js.
 */

const { createHash } = require('node:crypto');
const { cleanEvent, prompt: eventPrompt } = require('./event-record');
const { grounded } = require('./event-evidence');
const { lookupCountry } = require('./countries-data');
const { resolvePlace } = require('./geo-engine');
const { canonicalizeIncidentKey } = require('./pipeline');

const ALLOWED_CATEGORIES = new Set([
    'Armed Conflict',
    'Terrorism & Insurgency',
    'Military Operations',
    'Geopolitical Tension',
    'Diplomacy', 'Policy',
    'Civil Unrest',
    'Humanitarian Crisis',
    'Disaster',
]);

function getConfig() {
    return {
        apiKey: process.env.GEMINI_API_KEY || '',
        model: process.env.GEMINI_MODEL || 'gemini-4-carbon',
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
        'Reject sports, entertainment, metaphorical language (e.g. "political tsunami", "election battle"), routine domestic/street crime (murders, stabbings, subway/bar assaults), single-vehicle road/boating crashes, wildlife attacks, individual medical emergencies, corporate/business earnings, opinion/editorial commentary, historical anniversaries, and negated/denied events (e.g. "no casualties").',
        'Return ONLY a JSON array matching the input ids, where each element has:',
        '- "id": string (exact input id)',
        '- "relevant": boolean',
        '- "category": one of ["Armed Conflict","Terrorism & Insurgency","Military Operations","Geopolitical Tension","Diplomacy","Policy","Civil Unrest","Humanitarian Crisis","Disaster"] or null if irrelevant. Use "Terrorism & Insurgency" for non-state militant/extremist/bandit attacks, car bombs, suicide bombings, hostage-takings, and village/mine raids; "Military Operations" for naval/air interdictions, vessel seizures, friendly fire, and force posture; "Geopolitical Tension" for espionage/sabotage accusations, deterrence warnings, sanctions, ambassador summons, option-weighing/reviews, and concern/condemnation reactions; "Diplomacy" for peace talks, treaties, diplomatic appeals for restraint/ceasefire, and cooperation summits. Use "Policy" for concrete national measures affecting security, migration, trade or energy. Reject personal profiles and background mentions of refugee status without a current emergency.',
        '- "severity": continuous number from 1.0 to 10.0 (1 decimal place), or null if irrelevant. Anchors: 1.0-3.5 diplomatic/sanctions/localized protests; 4.0-6.5 active strikes/clashes/moderate disaster/refugee emergency; 7.0-8.5 lethal strikes with casualties/major offensive/declared emergency; 9.0-10.0 mass-casualty war/declared famine/catastrophic M7.5+ disaster',
        '- "locationName": string or null (specific city/town/province/strait where the event physically occurs, NOT where a diplomat is speaking)',
        '- "countryCode": 2-letter ISO alpha-2 code (e.g. "UA","PS","SD","IR","PK","NG") or null for international waters',
        '- "incidentKey": short normalized lowercase slug "<ISO2-or-SEA>-<theater>-<topic>" grouping reports of the same incident (sort bilateral/multilateral ISO-2 prefixes alphabetically, e.g. "ir-us-fordow-strikes", "pk-balochistan-mine-bombing", "xh-hormuz-jet-downed") or null',
        '- "relations": optional object for interstate events: {"initiators":["ISO2"],"targets":["ISO2"],"posture":"offensive|coercive|defensive|diplomatic|spillover"} (only ISO-2 country codes explicitly acting/targeted in the event, never news-desk prefixes or concerned bystanders, and initiators/targets must be disjoint; use "offensive" ONLY for completed kinetic strikes, "coercive" for embassy closures/expulsions/sanctions/retaliation, "defensive" for missile intercepts/airspace closures/evacuations, "diplomatic" for talks/reviews/warnings/concerns/advisories; null if purely domestic)',
        '- "highlights": array of up to 3 concise factual chips (e.g. ["9 killed", "Car bomb", "Reko Diq mine"])',
        '- "actors": array of up to 3 key actors/countries/groups involved',
        '- "summary": concise 1-sentence factual summary (max 160 chars)',
        '- "evidenceQuote": short verbatim phrase from title/snippet justifying the classification (required for relevant entries)',
        eventPrompt,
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
    const incidentKey = canonicalizeIncidentKey(entry.incidentKey);
    const cleanedEvent = cleanEvent(entry.event);
    const ALLOWED_POSTURES = new Set(['offensive', 'coercive', 'defensive', 'diplomatic', 'spillover']);
    const SECURITY_CATS = new Set(['Armed Conflict', 'Terrorism & Insurgency', 'Military Operations']);
    let relations = null;
    if (entry.relations && typeof entry.relations === 'object') {
        const cleanCodes = arr => Array.isArray(arr)
            ? [...new Set(arr.filter(x => typeof x === 'string' && /^[A-Z]{2}$/i.test(x.trim())).map(x => x.trim().toUpperCase()).filter(c => lookupCountry(c)))].sort()
            : [];
        const initiators = cleanCodes(entry.relations.initiators);
        const targets = cleanCodes(entry.relations.targets);
        let posture = ALLOWED_POSTURES.has(entry.relations.posture) ? entry.relations.posture : null;
        if (posture === 'offensive' && (!SECURITY_CATS.has(category) || ['review', 'warning'].includes(cleanedEvent?.development))) {
            posture = 'diplomatic';
        }
        if (posture && (initiators.length || targets.length) && !initiators.some(c => targets.includes(c))) {
            relations = { initiators, targets, posture };
        }
    }
    const highlights = Array.isArray(entry.highlights)
        ? entry.highlights.filter(x => typeof x === 'string' && x.trim()).map(x => x.trim().slice(0, 50)).slice(0, 3)
        : [];
    const actors = Array.isArray(entry.actors)
        ? entry.actors.filter(x => typeof x === 'string' && x.trim()).map(x => x.trim().slice(0, 50)).slice(0, 4)
        : [];
    const summary = typeof entry.summary === 'string' ? entry.summary.trim().slice(0, 220) : '';
    const evidenceQuote = typeof entry.evidenceQuote === 'string' ? entry.evidenceQuote.trim().slice(0, 180) : '';
    const reason = typeof entry.reason === 'string' && entry.reason.trim()
        ? entry.reason.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 40)
        : (relevant ? 'llm-event' : 'llm-filtered');

    // Resolve coordinates via offline GeoNames 34k-city + maritime engine first, then country centroid
    const placeHit = locationName ? resolvePlace(locationName, countryCode) : null;
    const country = countryCode ? lookupCountry(countryCode) : (placeHit?.countryCode ? lookupCountry(placeHit.countryCode) : null);
    const resolvedLat = placeHit ? placeHit.lat : (country ? country.lat : null);
    const resolvedLng = placeHit ? placeHit.lng : (country ? country.lng : null);
    const resolvedCode = placeHit?.isMaritime ? placeHit.countryCode : (country ? country.code : (placeHit?.countryCode || null));
    const resolvedCountryName = placeHit?.isMaritime ? placeHit.name : (country ? country.name : (placeHit?.countryName || null));
    const resolvedPrecision = placeHit ? placeHit.precision : (country ? 'country-approximate' : 'unknown');

    return {
        id: entry.id,
        relevant,
        category: relevant ? category : null,
        score: relevant ? score : null,
        locationName: placeHit?.name || locationName,
        countryCode: resolvedCode,
        countryName: resolvedCountryName,
        lat: resolvedLat,
        lng: resolvedLng,
        precision: resolvedPrecision,
        incidentKey,
        ...(relations ? { relations } : {}),
        highlights,
        actors,
        summary,
        evidenceQuote,
        event: cleanedEvent,
        reason,
    };
}

// Hash the exact single-report prompt, including the instructions and truncation.
function triageKey(article) {
    return createHash('sha256').update(buildPrompt([article])).digest('hex');
}

async function callGeminiBatch(batch, config, fetchImpl = fetch) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.model)}:generateContent?key=${encodeURIComponent(config.apiKey)}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 35000);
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
        if (!res.ok) {
            const err = new Error(`Gemini HTTP ${res.status}`);
            err.httpStatus = res.status;
            throw err;
        }
        const payload = await res.json();
        const parts = payload?.candidates?.[0]?.content?.parts || [];
        const answerPart = [...parts].reverse().find(p => typeof p?.text === 'string' && !p.thought) || parts[0];
        const text = answerPart?.text || '';
        const parsed = JSON.parse(text);
        if (!Array.isArray(parsed)) throw new Error('Gemini output was not a JSON array');
        const inputs = new Map(batch.map(a => [a.id, a]));
        return parsed.map(validateEntry).filter(e => e && inputs.has(e.id) && grounded(e, inputs.get(e.id)));
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Enriches raw items in-place with `_triage` when GEMINI_API_KEY is configured.
 * Reuse matching decisions across scans of the same database.
 */
async function triageRawItems(rawItems, { db, normalizeArticle, fetchImpl = fetch, now = () => new Date().toISOString() } = {}) {
    const config = getConfig();
    // RSS objects survive across scans. Never reuse a decision from an earlier key or model.
    for (const raw of rawItems) {
        delete raw._triage;
        raw._route = config.apiKey ? 'not eligible' : 'keyless';
    }
    if (!config.apiKey) return { enabled: false, model: config.model, cached: 0, triaged: 0, errors: 0 };

    const timestamp = now();
    const today = timestamp.slice(0, 10);
    let budget = db.getState('llmTriageBudget', { day: today, calls: 0 });
    if (budget.day !== today) budget = { day: today, calls: 0 };

    const toTriage = [];
    const itemById = new Map();
    let cached = 0;

    const nowMs = Date.parse(timestamp);
    const maxAgeMs = 48 * 3600 * 1000;
    const obviousNoiseUrl = /\/(sport|sports|football|soccer|entertainment|culture|lifestyle|arts|travel|food|film|music|autos)\//i;

    let processed = 0;
    for (const raw of rawItems) {
        if (++processed % 16 === 0) await new Promise(resolve => setImmediate(resolve));
        if (raw._authoritative || raw._isGdelt) { raw._route = 'structured or geo feed'; continue; }
        const normalized = normalizeArticle(raw, timestamp);
        if (!normalized.title || !/^(english|en)$/i.test(normalized.language)) continue;
        if (obviousNoiseUrl.test(normalized.url || '')) { raw._route = 'section excluded'; continue; }
        if (normalized.publishedAt && Number.isFinite(nowMs) && (nowMs - Date.parse(normalized.publishedAt)) > maxAgeMs) continue;
        if (itemById.has(normalized.id)) continue;
        itemById.set(normalized.id, raw);

        const hit = db.getCachedTriage(triageKey(normalized), config.model);
        if (hit && grounded(hit, normalized)) {
            raw._route = 'cache';
            raw._triage = { ...hit, model: config.model };
            cached++;
        } else {
            raw._route = 'budget exhausted';
            toTriage.push(normalized);
        }
    }

    let triaged = 0;
    let errors = 0;
    let aborted = false;

    const batches = [];
    for (let i = 0; i < toTriage.length; i += config.batchSize) {
        batches.push(toTriage.slice(i, i + config.batchSize));
    }

    const concurrency = 3;
    for (let b = 0; b < batches.length && !aborted; b += concurrency) {
        const remainingBudget = config.dailyBudget - budget.calls;
        if (remainingBudget <= 0) break;
        const wave = batches.slice(b, b + Math.min(concurrency, remainingBudget));
        await Promise.all(wave.map(async batch => {
            if (aborted) return;
            try {
                budget.calls++;
                db.setState('llmTriageBudget', budget);
                const results = await callGeminiBatch(batch, config, fetchImpl);
                const keys = new Map(batch.map(a => [a.id, triageKey(a)]));
                for (const a of batch) itemById.get(a.id)._route = 'missing or invalid response';
                for (const entry of results) {
                    db.setCachedTriage(keys.get(entry.id), config.model, entry, timestamp);
                    const raw = itemById.get(entry.id);
                    raw._route = 'fresh';
                    if (raw) raw._triage = { ...entry, model: config.model };
                    triaged++;
                }
            } catch (err) {
                for (const a of batch) itemById.get(a.id)._route = 'request failed';
                errors++;
                console.warn(`[llm-triage] Batch failed (falling back to rules): ${err.message}`);
                if ([400, 401, 403, 404, 429].includes(err.httpStatus)) aborted = true;
            }
        }));
    }

    if (aborted) for (const raw of itemById.values()) {
        if (raw._route === 'budget exhausted') raw._route = 'requests stopped';
    }
    return { enabled: true, model: config.model, cached, misses: toTriage.length, triaged, errors, callsToday: budget.calls, dailyBudget: config.dailyBudget };
}

module.exports = {
    categories: [...ALLOWED_CATEGORIES],
    getConfig,
    isEnabled,
    buildPrompt,
    validateEntry,
    callGeminiBatch,
    triageKey, triageRawItems,
};
