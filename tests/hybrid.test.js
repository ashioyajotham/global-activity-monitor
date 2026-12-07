'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db');
const { parseUsgs, parseGdacs, parseEonet, parseReliefWeb, fetchCrisisFeeds } = require('../crisis-feeds');
const { validateEntry, triageRawItems } = require('../llm-triage');
const { runPipeline, normalizeArticle, computeSignal, rankNews } = require('../pipeline');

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

        // Invalid LLM entry fails open (returns null so deterministic rules classify instead of caching false irrelevant)
        assert.equal(validateEntry({ id: 'x', relevant: true, category: 'Bogus', severity: 99 }), null);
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
});

test('OSINT core accuracy: rejects shark/cyber/speech false positives, merges demonym massacres, and pins accurate theaters', () => {
    // 1. Shark attacks, subway crime, cyberattacks, and hypothetical rhetoric are NEVER Armed Conflict
    const falsePositives = runPipeline([
        { title: 'Surfer dies in shark attack in eastern Australia', url: 'https://bbc.co.uk/shark', pubDate: now, language: 'English' },
        { title: 'New Yorkers march to honour immigrant chef killed in subway attack', url: 'https://bbc.co.uk/subway', pubDate: now, language: 'English' },
        { title: "South Korea's LG battery plants hit by cyberattack: What we know", snippet: 'Amid a wave of global attacks worldwide.', url: 'https://aljazeera.com/lg', pubDate: now, language: 'English' },
        { title: 'Eisenkot would be open to attack on Iran, party says', url: 'https://theguardian.com/eisenkot', pubDate: now, language: 'English' },
    ], { now });
    assert.equal(falsePositives.situations.length, 0);

    // 2. Interstate warnings & spy accusations map to Geopolitical Tension; bilateral cooperation maps to Diplomacy
    const tensionAndDip = runPipeline([
        { title: "Zelensky warns UK that Russia 'hates you'", snippet: 'Ukraine president says Russia will increase hybrid attacks on financial markets.', url: 'https://bbc.co.uk/uk', pubDate: now, language: 'English' },
        { title: "Pakistan accuses India's spy agency of masterminding copper mine attack", snippet: 'India rejected claims of involvement in the attack as baseless.', url: 'https://bbc.co.uk/india', pubDate: now, language: 'English' },
        { title: 'Ukraine: Volodymyr Zelenskyy in UK to strengthen cooperation', url: 'https://dw.com/ukcoop', pubDate: now, language: 'English' },
    ], { now });
    assert.equal(tensionAndDip.situations.find(s => s.topArticles[0].url.includes('bbc.co.uk/uk')).type, 'Geopolitical Tension');
    assert.equal(tensionAndDip.situations.find(s => s.topArticles[0].url.includes('bbc.co.uk/india')).type, 'Geopolitical Tension');
    assert.equal(tensionAndDip.situations.find(s => s.topArticles[0].url.includes('dw.com/ukcoop')).type, 'Diplomacy');

    // 3. Demonym + continuous-score corroboration: DW ("Plateau State, Nigeria" bandits) + BBC ("Nigerian plateau") merge & CONFIRM as CRITICAL Terrorism & Insurgency
    const nigeria = runPipeline([
        { title: 'Nigeria: At least 80 killed in bandit attacks in Plateau State', snippet: 'Scores were killed in attacks attributed to bandits in Barkin Ladi.', url: 'https://dw.com/ng1', pubDate: now, language: 'English' },
        { title: 'Dozens killed in gunmen attacks in Nigerian plateau, local group says', snippet: 'Violence spread across 11 villages.', url: 'https://bbc.co.uk/ng2', pubDate: now, language: 'English' },
    ], { now });
    assert.equal(nigeria.situations.length, 1);
    assert.equal(nigeria.situations[0].evidenceState, 'confirmed');
    assert.equal(nigeria.situations[0].status, 'critical');
    assert.equal(nigeria.situations[0].region, 'Plateau State');
    assert.equal(nigeria.situations[0].type, 'Terrorism & Insurgency');

    // 4. Theater & 8-category taxonomy attribution: Gulf of Oman (Military Operations), Strait of Hormuz (Military Operations), Khan Younis (Armed Conflict), Balochistan (Terrorism & Insurgency)
    const theaters = runPipeline([
        { title: 'US military attacks LPG tanker in Gulf of Oman', url: 'https://aj.example/oman', pubDate: now, language: 'English' },
        { title: "Fighter jet downed near Hormuz was 'friendly fire' incident, US military says", url: 'https://bbc.co.uk/hormuz', pubDate: now, language: 'English' },
        { title: 'Israeli bombing kills Palestinian child who sought treatment in Jordan', snippet: 'The Israeli air strike wounded the child in Khan Younis in southern Gaza.', url: 'https://mee.example/gaza', pubDate: now, language: 'English' },
        { title: "IDF kills Hamas military chief in Gaza strike despite 'ceasefire'", url: 'https://rt.example/gaza2', pubDate: now, language: 'English' },
        { title: 'Car bomb used in militant attack on Pakistani mine, officials say', snippet: 'Saturday militant attack on a mine in Balochistan killed at least nine people.', url: 'https://bbc.co.uk/pk', pubDate: now, language: 'English' },
    ], { now });

    const byUrl = keyword => theaters.situations.find(s => s.topArticles.some(a => a.url.includes(keyword)));
    assert.equal(byUrl('oman').region, 'Gulf of Oman');
    assert.equal(byUrl('oman').type, 'Military Operations');
    assert.equal(byUrl('hormuz').region, 'Strait of Hormuz');
    assert.equal(byUrl('hormuz').type, 'Military Operations');
    assert.equal(byUrl('mee.example').region, 'Khan Younis');
    assert.equal(byUrl('mee.example').type, 'Armed Conflict');
    assert.ok(byUrl('mee.example').parties.includes('Israel'));
    assert.equal(byUrl('gaza2').type, 'Armed Conflict');
    assert.ok(byUrl('gaza2').parties.includes('Hamas'));
    assert.equal(byUrl('bbc.co.uk/pk').region, 'Balochistan');
    assert.equal(byUrl('bbc.co.uk/pk').type, 'Terrorism & Insurgency');

    // 5. Weapon designations ("F-16") do not inflate casualty count; >24h active EONET ocean cyclones stay confirmed in Indian Ocean
    const f16 = runPipeline([{ title: 'F-16 airstrike kills one militant in Syria', url: 'https://a.example/f16', pubDate: now, language: 'English' }], { now }).articles[0];
    const twoKilled = runPipeline([{ title: 'Airstrike kills two militants in Syria', url: 'https://a.example/two', pubDate: now, language: 'English' }], { now }).articles[0];
    assert.ok(f16.classification.score < twoKilled.classification.score);

    const fortyHoursAgo = new Date(nowMs - 40 * 3600000).toISOString();
    const cyclone = parseEonet({
        events: [{
            id: 'EONET_1', title: 'Tropical Cyclone Bertrand',
            categories: [{ id: 'severeStorms', title: 'Severe Storms' }],
            geometry: [{ date: fortyHoursAgo, type: 'Point', coordinates: [83.3, -4.8], magnitudeValue: 75, magnitudeUnit: 'kts' }],
        }],
    }, nowMs);
    const cycSit = runPipeline(cyclone, { now }).situations[0];
    assert.equal(cycSit.evidenceState, 'confirmed');
    assert.equal(cycSit.region, 'Indian Ocean');
    assert.ok(cycSit.brief.includes('Tropical Cyclone Bertrand'));

    // 6. News river drops 53-day-old backlog and non-OSINT chatter
    const staleDate = new Date(nowMs - 50 * 24 * 3600000).toISOString();
    const river = rankNews([
        { title: 'Old conflict report kills 5 in Sudan', link: 'https://old.example/1', pubDate: staleDate, language: 'English' },
        { title: 'New 23-hour-a-day Wall Street trading kicks off', link: 'https://biz.example/1', pubDate: now, language: 'English' },
        { title: "Fighter jet downed near Hormuz was 'friendly fire' incident, US military says", link: 'https://bbc.co.uk/hormuz', pubDate: now, language: 'English' },
    ], theaters.situations, now);
    assert.equal(river.length, 1);
    assert.ok(river[0].title.includes('Fighter jet downed'));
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
