'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db');
const { parseUsgs, parseGdacs, parseReliefWeb, fetchCrisisFeeds } = require('../crisis-feeds');
const { validateEntry, triageRawItems } = require('../llm-triage');
const { runPipeline, normalizeArticle } = require('../pipeline');

const now = '2026-11-27T12:00:00Z';
const nowMs = Date.parse(now);

test('USGS parser keeps M5.5+ / alerted quakes and drops minor tremors', () => {
    const geojson = {
        features: [
            { id: 'minor', geometry: { coordinates: [140.0, 35.0, 10] }, properties: { mag: 4.8, place: 'Japan', time: nowMs - 3600000 } },
            { id: 'major', geometry: { coordinates: [140.5, 36.1, 22] }, properties: { mag: 6.4, place: '50 km E of Sendai, Japan', alert: 'yellow', time: nowMs - 1800000, url: 'https://earthquake.usgs.gov/earthquakes/eventpage/major' } },
            { id: 'severe', geometry: { coordinates: [-71.5, -33.0, 15] }, properties: { mag: 7.3, place: 'Valparaiso, Chile', alert: 'red', tsunami: 1, time: nowMs - 600000, url: 'https://earthquake.usgs.gov/earthquakes/eventpage/severe' } },
        ],
    };
    const parsed = parseUsgs(geojson);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0]._structured.score, 5);
    assert.equal(parsed[1]._structured.score, 8);
    assert.equal(parsed[1]._authoritative, true);
});

test('GDACS parser keeps active Orange/Red alerts and ignores Green or stale alerts', () => {
    const geojson = {
        features: [
            { geometry: { coordinates: [125.0, 11.0] }, properties: { eventid: 1, eventtype: 'TC', alertlevel: 'Green', country: 'Philippines', datemodified: now } },
            { geometry: { coordinates: [125.0, 11.0] }, properties: { eventid: 2, eventtype: 'TC', alertlevel: 'Red', country: 'Philippines', name: 'Red Tropical Cyclone alert', datemodified: now } },
            { geometry: { coordinates: [35.0, -15.0] }, properties: { eventid: 3, eventtype: 'FL', alertlevel: 'Orange', country: 'Mozambique', datemodified: '2026-11-01T00:00:00Z' } },
        ],
    };
    const parsed = parseGdacs(geojson, nowMs);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0]._structured.score, 8);
    assert.equal(parsed[0]._structured.countryCode, 'PH');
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
