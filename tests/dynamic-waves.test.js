'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db');
const { resolvePlace, locateCoordinate } = require('../geo-engine');
const { l2Normalize, cosineSimilarity, embedArticles, buildIdfTable, idfCosineSimilarity } = require('../embeddings');
const { runPipeline, computeSignal } = require('../pipeline');
const { fetchSingleFeed, computeAdaptiveIntervalMs } = require('../feeds');
const { buildDocQuery, THEME_GROUPS } = require('../discovery');

const now = '2026-12-07T14:00:00Z';
const nowMs = Date.parse(now);

test('Wave 2: Offline GeoNames 34k-city gazetteer disambiguates homonyms and upgrades unlisted towns', () => {
    // Unlisted Nigerian & Ukrainian towns resolve offline with exact GeoNames coordinates
    const bama = resolvePlace('Bama', 'NG');
    assert.ok(bama && bama.countryCode === 'NG');
    assert.equal(bama.precision, 'geonames-city');
    assert.ok(Math.abs(bama.lat - 11.52) < 0.3 && Math.abs(bama.lng - 13.69) < 0.3);

    // Homonym disambiguation: Tripoli, Libya vs Tripoli, Lebanon
    const tripoliLy = resolvePlace('Tripoli', 'LY');
    const tripoliLb = resolvePlace('Tripoli', 'LB');
    assert.ok(tripoliLy && tripoliLb);
    assert.equal(tripoliLy.countryCode, 'LY');
    assert.equal(tripoliLb.countryCode, 'LB');
    assert.ok(Math.abs(tripoliLy.lng - 13.19) < 0.5);
    assert.ok(Math.abs(tripoliLb.lng - 35.84) < 0.5);

    // Pipeline automatically upgrades "in Bama, Nigeria" to GeoNames city precision offline
    const res = runPipeline([
        { title: 'Militant car bomb attack in Bama kills 12 in Nigeria', url: 'https://a.example/bama', pubDate: now, language: 'English' },
    ], { now });
    assert.equal(res.situations[0].region, 'Bama');
    assert.equal(res.situations[0].locationPrecision, 'geonames-city');
});

test('Wave 2: Natural Earth polygon reverse-geocoding resolves Kamchatka to Russia and open ocean to basin', () => {
    // Kamchatka Peninsula (56N, 159E) is ~6,700 km from Moscow and ~2,300 km from Tokyo:
    // capital-centroid nearest-neighbor falsely returns Japan, whereas polygon containment returns Russia!
    const kamchatka = locateCoordinate(56.0, 159.0);
    assert.equal(kamchatka.code, 'RU');
    assert.equal(kamchatka.isOcean, false);

    // Vanuatu island nearshore buffer (-17.73, 168.32) resolves to Vanuatu
    const vanuatu = locateCoordinate(-17.73, 168.32);
    assert.equal(vanuatu.code, 'VU');

    // Open Southern Indian Ocean (-4.8, 83.3) resolves to Indian Ocean, NOT Sri Lanka
    const ocean = locateCoordinate(-4.8, 83.3);
    assert.equal(ocean.code, 'OC');
    assert.equal(ocean.name, 'Indian Ocean');
    assert.equal(ocean.isOcean, true);
});

test('Wave 1: Semantic 256d embeddings + incidentKey merge zero-word-overlap reports and cache in SQLite BLOBs', async () => {
    db.init(':memory:');
    process.env.GEMINI_API_KEY = 'test-embed-key';
    try {
        // Two outlets reporting the exact same Gaza strike with completely different vocabulary
        const raw = [
            { title: 'IDF eliminates senior militant commander in Gaza raid', url: 'https://bbc.co.uk/g1', pubDate: now, language: 'English' },
            { title: 'Israeli airstrike kills top Hamas figure in northern strip', url: 'https://aljazeera.com/g2', pubDate: now, language: 'English', snippet: 'Strike hit Gaza neighborhood.' },
        ];
        // Build two closely aligned 256d vectors (cosine > 0.95)
        const baseVec = Array.from({ length: 256 }, (_, i) => Math.sin(i * 0.1));
        const nearVec = baseVec.map((v, i) => v + (i % 5 === 0 ? 0.02 : -0.01));
        assert.ok(cosineSimilarity(l2Normalize(baseVec), l2Normalize(nearVec)) > 0.95);

        let embedCalls = 0;
        const mockEmbedFetch = async () => {
            embedCalls++;
            return {
                ok: true,
                json: async () => ({
                    embeddings: [{ values: baseVec }, { values: nearVec }],
                }),
            };
        };

        const pre = runPipeline(raw, { now }).articles;
        const stats1 = await embedArticles(pre, { db, fetchImpl: mockEmbedFetch, now: () => now });
        assert.equal(stats1.embedded, 2);
        assert.equal(embedCalls, 1);

        // Second pass hits SQLite BLOB cache with 0 HTTP calls
        const pre2 = runPipeline(raw, { now }).articles;
        const stats2 = await embedArticles(pre2, { db, fetchImpl: mockEmbedFetch, now: () => now });
        assert.equal(stats2.cached, 2);
        assert.equal(embedCalls, 1);

        const embeddingsById = new Map(pre2.map(a => [a.id, a.embedding]));
        const merged = runPipeline(raw, { now, embeddingsById });
        assert.equal(merged.situations.length, 1);
        assert.equal(merged.situations[0].evidenceState, 'confirmed');

        // IDF-weighted fallback gives much higher similarity to shared rare proper nouns ("Faisaliah") than generic verbs ("attack")
        const docs = [
            ['attack', 'killed', 'forces', 'military'],
            ['attack', 'killed', 'forces', 'troops'],
            ['attack', 'killed', 'faisaliah', 'riyadh'],
            ['drone', 'struck', 'faisaliah', 'riyadh'],
        ];
        const idf = buildIdfTable(docs);
        const rareSim = idfCosineSimilarity(['attack', 'faisaliah'], ['struck', 'faisaliah'], idf);
        const genericSim = idfCosineSimilarity(['attack', 'forces'], ['attack', 'troops'], idf);
        assert.ok(rareSim > genericSim);

        // Split-after-merge lineage never produces duplicate situation IDs
        const single = runPipeline([raw[1]], { now });
        const mergedWithLineage = runPipeline(raw, { now, embeddingsById, previous: single.situations });
        assert.equal(mergedWithLineage.situations[0].id, single.situations[0].id);
        const splitAgain = runPipeline(raw, { now, previous: mergedWithLineage.situations });
        const uniqueIds = new Set(splitAgain.situations.map(s => s.id));
        assert.equal(uniqueIds.size, splitAgain.situations.length);
    } finally {
        delete process.env.GEMINI_API_KEY;
        db.close();
    }
});

test('Wave 3: Laplace-smoothed country anomaly surge & category-aware decay half-lives', () => {
    const baselines = { DJ: 0.05, US: 6.0 };
    // 3 independent origins in 6h in Djibouti (baseline 0.05) triggers anomalous surge
    const djibouti = computeSignal({
        score: 5.5, category: 'Military Operations', sourceDiversity: 3,
        newestEvidenceAt: now, now, corroborated: true,
        countryCode: 'DJ', countryOrigins6h: 3, countryBaselines: baselines,
    });
    // 3 independent origins in 6h in US (baseline 6.0) gets zero anomaly surge
    const usa = computeSignal({
        score: 5.5, category: 'Military Operations', sourceDiversity: 3,
        newestEvidenceAt: now, now, corroborated: true,
        countryCode: 'US', countryOrigins6h: 3, countryBaselines: baselines,
    });
    assert.equal(djibouti.isAnomalous, true);
    assert.equal(djibouti.momentum, 'anomalous');
    assert.ok(djibouti.anomalyBonus > 0.8);
    assert.equal(usa.isAnomalous, false);
    assert.equal(usa.anomalyBonus, 0);

    // Category half-life: at 12 hours old, Disaster (18h half-life) retains much higher recency than Armed Conflict (6h half-life)
    const twelveHoursAgo = new Date(nowMs - 12 * 3600000).toISOString();
    const disasterSig = computeSignal({ score: 6, category: 'Disaster', sourceDiversity: 1, newestEvidenceAt: twelveHoursAgo, now });
    const conflictSig = computeSignal({ score: 6, category: 'Armed Conflict', sourceDiversity: 1, newestEvidenceAt: twelveHoursAgo, now });
    assert.equal(disasterSig.halfLifeHours, 18);
    assert.equal(conflictSig.halfLifeHours, 6);
    assert.ok(disasterSig.recencyFactor > conflictSig.recencyFactor * 2);
});

test('Wave 4: Conditional ETag 304 caching, adaptive publish-cadence intervals, and GDELT GKG themes', async () => {
    const sampleXml = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0"><channel><title>Test</title>
        <item><title>Airstrike hits port</title><link>https://t.example/1</link><pubDate>Mon, 07 Dec 2026 12:00:00 GMT</pubDate></item>
        <item><title>Second report</title><link>https://t.example/2</link><pubDate>Mon, 07 Dec 2026 02:00:00 GMT</pubDate></item>
        <item><title>Third report</title><link>https://t.example/3</link><pubDate>Sun, 06 Dec 2026 16:00:00 GMT</pubDate></item>
        <item><title>Fourth report</title><link>https://t.example/4</link><pubDate>Sun, 06 Dec 2026 06:00:00 GMT</pubDate></item>
      </channel></rss>`;

    let httpCalls = 0;
    const mockFetch = async (_url, opts) => {
        httpCalls++;
        if (opts.headers['If-None-Match'] === '"etag-v1"') {
            return { status: 304, ok: false, headers: { get: () => null } };
        }
        return {
            status: 200,
            ok: true,
            headers: { get: k => (k === 'etag' ? '"etag-v1"' : null) },
            text: async () => '\uFEFF  ' + sampleXml, // leading BOM + whitespace handled cleanly
        };
    };

    const feed = { name: 'Slow Investigative', url: 'https://t.example/rss' };
    const first = await fetchSingleFeed(feed, {}, mockFetch, nowMs);
    assert.equal(first.status, 'ok');
    assert.equal(first.items.length, 4);
    assert.equal(first.state.etag, '"etag-v1"');
    // 10h median gap -> adaptive interval clamps to MAX_INTERVAL_MS (30 min)
    assert.equal(first.state.intervalMs, 30 * 60 * 1000);

    // Poll 2 minutes later -> skipped due to adaptive cadence (0 HTTP calls!)
    const second = await fetchSingleFeed(feed, first.state, mockFetch, nowMs + 2 * 60000);
    assert.equal(second.status, 'cached-cadence');
    assert.equal(httpCalls, 1);

    // Poll 35 minutes later -> sends If-None-Match, gets 304 Not Modified, reuses cached items
    const third = await fetchSingleFeed(feed, first.state, mockFetch, nowMs + 35 * 60000);
    assert.equal(third.status, 'not-modified');
    assert.equal(third.items.length, 4);
    assert.equal(httpCalls, 2);

    // Fast wire cadence (items 5 min apart) clamps to MIN_INTERVAL_MS (3 min)
    const fastItems = [0, 5, 10, 15, 20].map(m => ({ pubDate: new Date(nowMs - m * 60000).toISOString() }));
    assert.equal(computeAdaptiveIntervalMs(fastItems), 3 * 60 * 1000);

    // GDELT GKG themes format cleanly unquoted alongside sourcelang:english
    const q = new URL(buildDocQuery(THEME_GROUPS[0].docQuery)).searchParams.get('query');
    assert.ok(q.includes('theme:ARMEDCONFLICT'));
    assert.ok(!q.includes('"theme:ARMEDCONFLICT"'));
    assert.ok(q.endsWith('sourcelang:english'));
});
