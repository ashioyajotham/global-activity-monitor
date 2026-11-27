'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db');
const { parseUsgs, parseGdacs, parseReliefWeb, fetchCrisisFeeds } = require('../crisis-feeds');
const { validateEntry, triageRawItems } = require('../llm-triage');
const { runPipeline, normalizeArticle, computeSignal } = require('../pipeline');

const now = '2026-11-27T12:00:00Z';
const nowMs = Date.parse(now);

test('USGS parser keeps M6.0+ or elevated PAGER/tsunami quakes and drops routine offshore GREEN tremors', () => {
    const geojson = {
        features: [
            { id: 'minor', geometry: { coordinates: [140.0, 35.0, 10] }, properties: { mag: 4.8, place: 'Japan', time: nowMs - 3600000 } },
            { id: 'green-offshore', geometry: { coordinates: [-109.3, 19.8, 10] }, properties: { mag: 5.7, place: 'Revilla Gigedo Islands region', alert: 'green', time: nowMs - 3600000 } },
            { id: 'major', geometry: { coordinates: [140.5, 36.1, 22] }, properties: { mag: 6.4, place: '50 km E of Sendai, Japan', alert: 'yellow', time: nowMs - 1800000, url: 'https://earthquake.usgs.gov/earthquakes/eventpage/major' } },
            { id: 'severe', geometry: { coordinates: [-71.5, -33.0, 15] }, properties: { mag: 7.3, place: 'Valparaiso, Chile', alert: 'red', tsunami: 1, time: nowMs - 600000, url: 'https://earthquake.usgs.gov/earthquakes/eventpage/severe' } },
        ],
    };
    const parsed = parseUsgs(geojson);
    assert.equal(parsed.length, 2);
    assert.ok(parsed[1]._structured.score > parsed[0]._structured.score);
    assert.ok(parsed[0]._structured.score >= 5 && parsed[0]._structured.score < 7.5);
    assert.ok(parsed[1]._structured.score >= 8.5);
    assert.equal(parsed[1]._authoritative, true);
    assert.ok(parsed[1]._structured.highlights.includes('Tsunami Advisory'));
});

test('GDACS parser drops Orange slow-burn droughts, cleans multi-country lists, and keeps acute alerts', () => {
    const geojson = {
        features: [
            { geometry: { coordinates: [125.0, 11.0] }, properties: { eventid: 1, eventtype: 'TC', alertlevel: 'Green', country: 'Philippines', datemodified: now } },
            { geometry: { coordinates: [-66.2, 7.0] }, properties: { eventid: 10, eventtype: 'DR', alertlevel: 'Orange', country: 'Aruba, , Brazil, Colombia, Venezuela', datemodified: now } },
            { geometry: { coordinates: [-66.2, 7.0] }, properties: { eventid: 11, eventtype: 'DR', alertlevel: 'Red', country: 'Aruba, , Brazil, Colombia, Venezuela', datemodified: now } },
            { geometry: { coordinates: [125.0, 11.0] }, properties: { eventid: 2, eventtype: 'TC', alertlevel: 'Red', country: 'Philippines', name: 'Red Tropical Cyclone alert', datemodified: now } },
            { geometry: { coordinates: [35.0, -15.0] }, properties: { eventid: 3, eventtype: 'FL', alertlevel: 'Orange', country: 'Mozambique', datemodified: '2026-11-01T00:00:00Z' } },
        ],
    };
    const parsed = parseGdacs(geojson, nowMs);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0]._structured.locationName, 'Aruba & 3 countries');
    assert.ok(parsed[1]._structured.score >= 7.5);
    assert.equal(parsed[1]._structured.countryCode, 'PH');
});

test('ReliefWeb JSON parser classifies humanitarian vs disaster alerts', () => {
    const payload = {
        data: [
            {
                id: '101',
                fields: {
                    name: 'Sudan: Complex Emergency - Nov 2026',
                    status: 'alert',
                    glide: 'CE-2026-0001-SDN',
                    url: 'https://reliefweb.int/disaster/101',
                    date: { changed: now },
                    primary_country: { name: 'Sudan', location: { lat: 15.5, lon: 32.5 } },
                    primary_type: { name: 'Complex Emergency' },
                },
            },
        ],
    };
    const parsed = parseReliefWeb(payload, nowMs);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0]._structured.category, 'Humanitarian Crisis');
    assert.equal(parsed[0]._structured.score, 8);
    assert.equal(parsed[0]._authoritative, true);
});

test('fetchCrisisFeeds fails open when one provider errors', async () => {
    const res = await fetchCrisisFeeds({
        now: () => nowMs,
        fetchImpl: async url => {
            if (url.includes('usgs')) return { features: [{ id: 'q1', geometry: { coordinates: [140, 36, 10] }, properties: { mag: 6.2, place: 'Japan', time: nowMs } }] };
            throw new Error('upstream down');
        },
    });
    assert.equal(res.events.length, 1);
    assert.equal(res.sources.filter(s => s.status === 'ok').length, 1);
    assert.equal(res.sources.filter(s => s.status === 'failed').length, 2);
});

test('authoritative crisis events confirm directly in pipeline without needing 2 news outlets', () => {
    const usgsEvents = parseUsgs({
        features: [{ id: 'q1', geometry: { coordinates: [140.5, 36.1, 20] }, properties: { mag: 6.5, place: 'Sendai, Japan', alert: 'yellow', time: nowMs - 1000, url: 'https://earthquake.usgs.gov/earthquakes/eventpage/q1' } }],
    });
    const result = runPipeline(usgsEvents, { now });
    assert.equal(result.situations.length, 1);
    assert.equal(result.situations[0].evidenceState, 'confirmed');
    assert.equal(result.situations[0].confidence, 'authoritative');
    assert.equal(result.situations[0].locationPrecision, 'verified-sensor');
});

test('metaphorical disaster ("Blue Tsunami") and ice hockey / Dortmund noise are filtered even without LLM', () => {
    const raw = [
        { title: 'How the Gaza Encampments Unleashed the Blue Tsunami of Campus Politics', url: 'https://one.example/1', pubDate: now, language: 'English' },
        { title: 'Ice hockey impasse as Russia threatens sanctions over tournament', url: 'https://one.example/2', pubDate: now, language: 'English' },
        { title: 'Borussia Dortmund bows to fan pressure and ends Rheinmetall deal', url: 'https://one.example/3', pubDate: now, language: 'English' },
    ];
    const result = runPipeline(raw, { now });
    assert.equal(result.situations.length, 0);
    assert.equal(result.articles[0].classification.relevance, 'irrelevant');
});

test('LLM triage caches decisions in SQLite, overrides false positives, enriches actors/summary, and fails open', async () => {
    db.init(':memory:');
    process.env.GEMINI_API_KEY = 'test-key';
    process.env.GEMINI_MODEL = 'gemini-4-carbon-test';
    try {
        const raw = [
            { title: 'Political tsunami hits capital ahead of vote', url: 'https://news.example/tsunami', pubDate: now, language: 'English' },
            { title: 'Artillery barrage hits Kharkiv power grid', url: 'https://news.example/kharkiv', pubDate: now, language: 'English' },
        ];
        const norm0 = normalizeArticle(raw[0], now);
        const norm1 = normalizeArticle(raw[1], now);
        let apiCalls = 0;
        const mockFetch = async () => {
            apiCalls++;
            return {
                ok: true,
                json: async () => ({
                    candidates: [{
                        content: {
                            parts: [{
                                text: JSON.stringify([
                                    { id: norm0.id, relevant: false, category: null, severity: null, locationName: null, countryCode: null, actors: [], summary: 'Metaphorical politics', evidenceQuote: '', reason: 'metaphorical' },
                                    { id: norm1.id, relevant: true, category: 'Armed Conflict', severity: 5, locationName: 'Kharkiv', countryCode: 'UA', actors: ['Russia', 'Ukraine'], summary: 'Artillery strikes hit power infrastructure in Kharkiv.', evidenceQuote: 'Artillery barrage hits Kharkiv power grid', reason: 'explicit-event' },
                                ]),
                            }],
                        },
                    }],
                }),
            };
        };

        const stats1 = await triageRawItems(raw, { db, normalizeArticle, fetchImpl: mockFetch, now: () => now });
        assert.equal(stats1.triaged, 2);
        assert.equal(apiCalls, 1);

        const result = runPipeline(raw, { now });
        assert.equal(result.situations.length, 1);
        assert.equal(result.situations[0].type, 'Armed Conflict');
        assert.equal(result.situations[0].region, 'Kharkiv');
        assert.deepEqual(result.situations[0].parties, ['Russia', 'Ukraine']);
        assert.equal(result.situations[0].description, 'Artillery strikes hit power infrastructure in Kharkiv.');

        // Second cycle should hit SQLite cache and make 0 API calls
        const raw2 = raw.map(({ _triage, ...rest }) => rest);
        const stats2 = await triageRawItems(raw2, { db, normalizeArticle, fetchImpl: mockFetch, now: () => now });
        assert.equal(stats2.cached, 2);
        assert.equal(stats2.triaged, 0);
        assert.equal(apiCalls, 1);

        // Invalid LLM entry fails validation safely
        assert.equal(validateEntry({ id: 'x', relevant: true, category: 'Bogus', severity: 99 }).relevant, false);
    } finally {
        delete process.env.GEMINI_API_KEY;
        delete process.env.GEMINI_MODEL;
        db.close();
    }
});

test('continuous signal ranking puts 8/10 lethal strike above 2/10 confirmed monitoring and curates non-duplicate brief', () => {
    const raw = [
        { title: 'Kenya ambassadors sign diplomatic treaty in Nairobi', url: 'https://one.example/dip', pubDate: now, language: 'English' },
        { title: 'Kenyan diplomats finalize diplomatic treaty in Nairobi', url: 'https://two.example/dip', pubDate: now, language: 'English' },
        {
            title: 'Israeli strikes kill 16 schoolchildren in Gaza',
            snippet: 'Israeli strikes kill 16 schoolchildren in Gaza. Local hospitals report severe shortages of trauma supplies across northern clinics.',
            url: 'https://three.example/gaza',
            pubDate: now,
            language: 'English',
        },
    ];
    const result = runPipeline(raw, { now });
    assert.equal(result.situations.length, 2);
    // Developing lethal strike must outrank 2/10 confirmed diplomacy
    assert.equal(result.situations[0].type, 'Armed Conflict');
    assert.ok(result.situations[0].score >= 7.5);
    assert.ok(result.situations[0].brief.includes('trauma supplies'));
    assert.ok(result.situations[0].severityReason.startsWith('Critical'));
    assert.ok(result.situations[0].parties.includes('Palestine'));
    assert.ok(result.situations[0].highlights.some(h => /Impact:/.test(h)));
});

test('dynamic signal engine: continuous casualty scaling, smooth exponential decay, velocity boost, and rolling percentile', () => {
    // 1. Casualty scaling is monotonic (200 killed > 16 killed > 2 killed)
    const small = runPipeline([{ title: 'Airstrikes kill 2 in Syria', url: 'https://a.example/1', pubDate: now, language: 'English' }], { now }).articles[0].classification.score;
    const med = runPipeline([{ title: 'Airstrikes kill 16 in Syria', url: 'https://a.example/2', pubDate: now, language: 'English' }], { now }).articles[0].classification.score;
    const large = runPipeline([{ title: 'Airstrikes kill 200 in Syria', url: 'https://a.example/3', pubDate: now, language: 'English' }], { now }).articles[0].classification.score;
    assert.ok(large > med && med > small);

    // 2. Smooth exponential decay: 1h59m vs 2h01m has no abrupt cliff
    const t1 = new Date(nowMs - 119 * 60000).toISOString();
    const t2 = new Date(nowMs - 121 * 60000).toISOString();
    const s1 = computeSignal({ score: 7, sourceDiversity: 1, newestEvidenceAt: t1, now });
    const s2 = computeSignal({ score: 7, sourceDiversity: 1, newestEvidenceAt: t2, now });
    assert.ok(s1.rawSignal > s2.rawSignal);
    assert.ok(s1.rawSignal - s2.rawSignal < 0.05);

    // 3. Velocity boost elevates accelerating situation and marks momentum 'rising'
    const stagnant = computeSignal({ score: 6, sourceDiversity: 3, newestEvidenceAt: now, now, history: { minDiversity: 3, minScore: 6 } });
    const rising = computeSignal({ score: 6, sourceDiversity: 3, newestEvidenceAt: now, now, history: { minDiversity: 1, minScore: 6 } });
    assert.ok(rising.rawSignal > stagnant.rawSignal);
    assert.equal(rising.momentum, 'rising');

    // 4. Rolling 14-day empirical percentile
    const baseline = Array.from({ length: 30 }, (_, i) => i * 0.3 + 1);
    const high = computeSignal({ score: 8.5, sourceDiversity: 2, newestEvidenceAt: now, now, corroborated: true, baseline });
    const cold = computeSignal({ score: 8.5, sourceDiversity: 2, newestEvidenceAt: now, now, corroborated: true, baseline: [1, 2, 3] });
    assert.ok(high.percentile >= 90 && high.percentile <= 100);
    assert.equal(cold.percentile, null);
});

test('curateBrief strips embedded RSS title prefixes and avoids repeating the headline', () => {
    const raw = [{
        title: "Kuwait summons Iranian ambassador over 'continuing attacks'",
        snippet: "Kuwait summons Iranian ambassador over 'continuing attacks' Kuwait has summoned Iran's ambassador and handed him a protest note over \"continuing Iranian attacks\", the Kuwaiti foreign ministry said on Friday.",
        url: 'https://news.example/kuwait',
        pubDate: now,
        language: 'English',
    }];
    const sit = runPipeline(raw, { now }).situations[0];
    assert.equal(sit.brief, 'Kuwait has summoned Iran\'s ambassador and handed him a protest note over "continuing Iranian attacks", the Kuwaiti foreign ministry said on Friday.');
    assert.equal((sit.brief.match(/summon/gi) || []).length, 1);
});
