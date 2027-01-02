'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    classifyAircraftRole,
    normalizeAircraft,
    parsePointsParam,
    createAdsbClient,
} = require('../adsb');
const Sitrep = require('../public/sitrep');

test('adsb.js classifies standard military ICAO types, descriptions, and emitter categories accurately', () => {
    assert.equal(classifyAircraftRole({ t: 'K35R', desc: 'Boeing KC-135R Stratotanker' }), 'Tanker');
    assert.equal(classifyAircraftRole({ t: 'A332', desc: 'Airbus A330 MRTT Tanker' }), 'Tanker');
    assert.equal(classifyAircraftRole({ t: 'R135', desc: 'RC-135V Rivet Joint' }), 'ISR / AWACS');
    assert.equal(classifyAircraftRole({ t: 'P8', desc: 'Boeing P-8A Poseidon' }), 'ISR / AWACS');
    assert.equal(classifyAircraftRole({ t: 'HRON', desc: 'IAI Heron' }), 'UAV / Drone');
    assert.equal(classifyAircraftRole({ t: 'UNKN', category: 'B6' }), 'UAV / Drone');
    assert.equal(classifyAircraftRole({ t: 'F35' }), 'Combat / Strike');
    assert.equal(classifyAircraftRole({ t: 'SU34' }), 'Combat / Strike');
    assert.equal(classifyAircraftRole({ t: 'C17', desc: 'Boeing C-17A Globemaster III' }), 'Strategic Airlift');
    assert.equal(classifyAircraftRole({ t: 'A400' }), 'Strategic Airlift');
    assert.equal(classifyAircraftRole({ t: 'C130' }), 'Tactical Airlift');
    assert.equal(classifyAircraftRole({ t: 'H60', category: 'A7' }), 'Helicopter');
    assert.equal(classifyAircraftRole({ t: 'CRJ2', desc: 'Regional Jet CRJ-200' }), 'Gov / Support');
    assert.equal(classifyAircraftRole({ t: 'ZZZZ' }), 'Military');
});

test('adsb.js caches global /v2/mil for 45s, fails over from adsb.fi to adsb.lol, and filters by theater anchors', async () => {
    let calls = 0;
    let clockMs = Date.parse('2027-01-02T12:00:00Z');
    const mockFetch = async url => {
        calls++;
        if (url.includes('opendata.adsb.fi') && calls === 1) {
            return { ok: false, status: 503 };
        }
        return {
            ok: true,
            status: 200,
            json: async () => ({
                ac: [
                    // ~180 km from Baghdad (33.34, 44.40)
                    { hex: 'ae1001', flight: 'RCH412  ', r: '07-7178', t: 'C17', desc: 'Boeing C-17A Globemaster III', ownOp: 'United States Air Force', lat: 31.8, lon: 44.9, alt_baro: 31000, gs: 452, track: 284, squawk: '4405', seen: 0.4 },
                    // ~260 km from Baghdad — higher priority ISR role
                    { hex: 'ae1002', flight: 'JAKE21  ', r: '64-14845', t: 'R135', desc: 'RC-135V Rivet Joint', ownOp: 'United States Air Force', lat: 31.2, lon: 45.8, alt_baro: 33000, gs: 430, track: 112, seen: 1.1 },
                    // ~1600 km away in Europe — outside 550 km radius
                    { hex: '43c001', flight: 'RRR9901 ', t: 'A400', lat: 51.5, lon: -0.1, alt_baro: 28000, gs: 380, track: 90, seen: 0.8 },
                    // Invalid coordinates should be skipped cleanly
                    { hex: 'bad001', flight: 'BAD1', t: 'C130', lat: null, lon: null },
                ],
            }),
        };
    };

    const client = createAdsbClient({ fetchImpl: mockFetch, now: () => clockMs, cacheTtlMs: 45000 });

    // First call: primary 503 -> failover to adsb.lol (2 upstream fetch attempts)
    const r1 = await client.queryTheaterAircraft({ points: [{ lat: 33.34, lng: 44.4 }], radiusKm: 550 });
    assert.equal(r1.available, true);
    assert.equal(r1.provider, 'adsb.lol');
    assert.equal(r1.cached, false);
    assert.equal(r1.globalMilCount, 3);
    assert.equal(r1.matchedCount, 2);
    assert.equal(calls, 2);
    // Operational priority sorting: ISR / AWACS comes before Strategic Airlift
    assert.equal(r1.aircraft[0].role, 'ISR / AWACS');
    assert.equal(r1.aircraft[0].callsign, 'JAKE21');
    assert.equal(r1.aircraft[1].role, 'Strategic Airlift');
    assert.equal(r1.byRole['ISR / AWACS'], 1);
    assert.equal(r1.byRole['Strategic Airlift'], 1);

    // Second call within 45s uses shared cache (zero additional upstream fetches!)
    clockMs += 20000;
    const r2 = await client.queryTheaterAircraft({ points: [{ lat: 33.34, lng: 44.4 }], radiusKm: 550 });
    assert.equal(r2.cached, true);
    assert.equal(calls, 2);

    // Validation helper checks
    assert.deepEqual(parsePointsParam({ points: '33.34,44.40;25.2,55.3' }), [{ lat: 33.34, lng: 44.4 }, { lat: 25.2, lng: 55.3 }]);
    assert.equal(parsePointsParam({ points: '999,44.4' }), null);
    assert.equal(parsePointsParam({}), null);
    assert.equal(normalizeAircraft({ hex: 'ae1', lat: 10, lon: 20, alt_baro: 'ground' }).onGround, true);
});

test('adsb.js serves stale cache on upstream outage and fails open gracefully when cache is empty', async () => {
    let clockMs = Date.parse('2027-01-02T12:00:00Z');
    let failAll = false;
    const client = createAdsbClient({
        now: () => clockMs,
        cacheTtlMs: 45000,
        staleMaxMs: 300000,
        fetchImpl: async () => {
            if (failAll) throw new Error('network down');
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    ac: [{ hex: 'ae2001', flight: 'LAGR10', t: 'K35R', lat: 25.1, lon: 51.3, alt_baro: 26000, gs: 410, track: 35 }],
                }),
            };
        },
    });

    const ok = await client.queryTheaterAircraft({ points: [{ lat: 25.2, lng: 51.5 }], radiusKm: 300 });
    assert.equal(ok.available, true);
    assert.equal(ok.stale, false);

    // Expire TTL and fail upstream -> should return stale cache honestly
    clockMs += 60000;
    failAll = true;
    const staleRes = await client.queryTheaterAircraft({ points: [{ lat: 25.2, lng: 51.5 }], radiusKm: 300 });
    assert.equal(staleRes.available, true);
    assert.equal(staleRes.stale, true);
    assert.equal(staleRes.matchedCount, 1);

    // Cold empty client failing -> fails open cleanly (available: false, no throw)
    const cold = createAdsbClient({ fetchImpl: async () => { throw new Error('offline'); } });
    const down = await cold.queryTheaterAircraft({ points: [{ lat: 25.2, lng: 51.5 }] });
    assert.equal(down.available, false);
    assert.deepEqual(down.aircraft, []);
});

test('Sitrep strictly gates kinetic storylines and extracts conventional war assets, movements, sites, and attributed impacts without double-counting', () => {
    const now = '2027-01-02T12:00:00Z';

    // Non-kinetic diplomatic storyline must NOT produce a Theater SITREP
    const diploOnly = [
        {
            id: 'dip-1', type: 'Diplomacy', score: 3.5, region: 'Geneva', lat: 46.2, lng: 6.14,
            headline: 'Ministers hold trade summit talks in Geneva',
            storyline: { id: 'story-dip', key: 'dip/FR/DE', label: 'France · Germany', kind: 'bilateral', leadId: 'dip-1', type: 'Diplomacy', count: 1 },
        },
    ];
    assert.equal(Sitrep.isKineticStoryline(diploOnly), false);
    assert.equal(Sitrep.buildTheaterSitrep('story-dip', diploOnly, { now }), null);

    // Multi-front conventional conflict storyline
    const storyMeta = {
        id: 'story-me', key: 'security/IL/IR/US', label: 'Israel · Iran · United States',
        kind: 'coalition', countries: ['IL', 'IR', 'US'], leadId: 'sit-fordow',
        type: 'Armed Conflict', count: 3, since: '2027-01-01T10:00:00Z',
    };
    const activities = [
        {
            id: 'sit-fordow', type: 'Armed Conflict', score: 8.8, evidenceState: 'confirmed', sourceDiversity: 4,
            region: 'Fordow', lat: 34.88, lng: 50.99, locationPrecision: 'subnational-theater',
            theater: { code: 'IR', name: 'Iran' },
            newestEvidenceAt: '2027-01-01T14:00:00Z',
            eventTitle: 'US B-2 stealth bombers drop GBU-57 bunker-buster bombs on Fordow',
            brief: 'US CENTCOM confirmed F-35 fighter jets escorted B-2 bombers striking Fordow while IRGC fired ballistic missiles.',
            highlights: ['12 killed', 'GBU-57 bunker-buster'],
            signalBreakdown: { surgeRatio: 6.9, isAnomalous: true },
            storyline: { ...storyMeta, memberRole: 'core' },
            topArticles: [
                { title: 'US B-2 bombers drop GBU-57 on Fordow', snippet: 'F-35 jets and CENTCOM forces involved.', source: 'Reuters', origin: 'reuters', publishedAt: '2027-01-01T14:00:00Z' },
                { title: 'IRGC fires ballistic missiles after Fordow strike', snippet: '12 killed at site.', source: 'BBC World', origin: 'bbc', publishedAt: '2027-01-01T13:30:00Z' },
            ],
        },
        {
            id: 'sit-hormuz', type: 'Military Operations', score: 7.2, evidenceState: 'confirmed', sourceDiversity: 2,
            region: 'Strait of Hormuz', lat: 26.56, lng: 56.25, locationPrecision: 'maritime-theater',
            theater: { code: 'XH', name: 'Strait of Hormuz' },
            newestEvidenceAt: '2027-01-02T09:00:00Z',
            eventTitle: 'USS Abraham Lincoln carrier strike group deploys toward Strait of Hormuz',
            brief: 'US Navy guided-missile destroyer enters Strait of Hormuz as Iran warns commercial oil tankers.',
            storyline: { ...storyMeta, memberRole: 'core' },
            topArticles: [
                { title: 'Carrier strike group USS Abraham Lincoln deploys toward Strait of Hormuz', snippet: 'Guided-missile destroyer escorts oil tankers.', source: 'The War Zone', origin: 'twz', publishedAt: '2027-01-02T09:00:00Z' },
            ],
        },
        {
            id: 'sit-dubai', type: 'Armed Conflict', score: 6.6, evidenceState: 'developing', sourceDiversity: 1,
            region: 'Dubai', lat: 25.08, lng: 55.31, locationPrecision: 'geonames-city',
            theater: { code: 'AE', name: 'United Arab Emirates' },
            newestEvidenceAt: '2027-01-02T11:00:00Z',
            eventTitle: 'UAE closes airspace after air defence interception of Shahed-136 drones over Dubai',
            brief: 'Patriot air defences intercepted incoming drones; flights suspended.',
            storyline: { ...storyMeta, memberRole: 'spillover', subTheater: 'United Arab Emirates' },
            topArticles: [
                { title: 'UAE closes airspace after Patriot intercepts Shahed-136 drones in Dubai', snippet: 'Airport suspends flights.', source: 'Clash Report', origin: 'clashreport', publishedAt: '2027-01-02T11:00:00Z' },
            ],
        },
    ];

    const sitrep = Sitrep.buildTheaterSitrep('story-me', activities, { now });
    assert.ok(sitrep);
    assert.equal(sitrep.tempo.core, 2);
    assert.equal(sitrep.tempo.spillover, 1);
    assert.equal(sitrep.tempo.confirmed, 2);
    assert.equal(sitrep.tempo.developing, 1);
    assert.equal(sitrep.sites.length, 3);
    assert.ok(sitrep.sites.find(s => s.name === 'Dubai')?.isNew12h, 'Dubai spillover within 12h should be marked NEW');
    assert.equal(sitrep.sites.find(s => s.name === 'Fordow')?.isNew12h, false, 'Older Fordow site should not be marked NEW');

    // Assets extracted dynamically with exact evidence IDs
    const airLabels = sitrep.assets.air.map(x => x.label);
    assert.ok(airLabels.includes('B-2'), `expected B-2 in ${airLabels}`);
    assert.ok(airLabels.includes('F-35'), `expected F-35 in ${airLabels}`);
    assert.ok(airLabels.includes('Shahed-136'), `expected Shahed-136 in ${airLabels}`);
    const strikeLabels = sitrep.assets.strikeAd.map(x => x.label);
    assert.ok(strikeLabels.includes('GBU-57'), `expected GBU-57 in ${strikeLabels}`);
    assert.ok(strikeLabels.includes('Patriot'), `expected Patriot in ${strikeLabels}`);
    assert.ok(strikeLabels.includes('Ballistic missiles'));
    const navalLabels = sitrep.assets.naval.map(x => x.label);
    assert.ok(navalLabels.includes('USS Abraham Lincoln'));
    assert.ok(navalLabels.includes('Carrier strike group'));
    const unitLabels = sitrep.assets.groundUnits.map(x => x.label);
    assert.ok(unitLabels.includes('IRGC / Quds Force'));
    assert.ok(unitLabels.includes('CENTCOM / AFRICOM'));

    // Force movements separated cleanly
    assert.ok(sitrep.movements.some(m => m.kind === 'Deployment' && m.situationId === 'sit-hormuz'));
    assert.ok(sitrep.movements.some(m => m.kind === 'Airspace / Logistics' && m.situationId === 'sit-dubai'));

    // Per-incident impacts stay attributed (never summed)
    assert.equal(sitrep.impacts.length, 1);
    assert.equal(sitrep.impacts[0].situationId, 'sit-fordow');
    assert.equal(sitrep.impacts[0].impact, '12 killed');

    // Markdown export contains structured attribution & optional live ADS-B section
    const md = Sitrep.formatMarkdown(sitrep, {
        available: true, provider: 'adsb.fi', radiusKm: 550,
        aircraft: [{ callsign: 'RCH412', icaoType: 'C17', role: 'Strategic Airlift', operator: 'USAF', altFt: 31000, speedKt: 450, distanceKm: 190 }],
    });
    assert.match(md, /# THEATER SITREP — Israel · Iran · United States/);
    assert.match(md, /B-2/);
    assert.match(md, /RCH412/);
    assert.match(md, /combat sorties typically fly dark/i);
});

test('Sitrep extracts insurgency territorial control shifts, asymmetric tactics, and omits empty asset domains', () => {
    const now = '2027-01-02T12:00:00Z';
    const storyMeta = {
        id: 'story-so', key: 'actor/SO/Al-Shabaab', label: 'Somalia · Al-Shabaab',
        kind: 'actor', countries: ['SO'], leadId: 'so-1',
        type: 'Terrorism & Insurgency', count: 2, since: '2027-01-01T08:00:00Z',
    };
    const activities = [
        {
            id: 'so-1', type: 'Terrorism & Insurgency', score: 7.4, evidenceState: 'confirmed', sourceDiversity: 2,
            region: 'Baidoa', lat: 3.11, lng: 43.65, locationPrecision: 'subnational-theater',
            theater: { code: 'SO', name: 'Somalia' },
            newestEvidenceAt: '2027-01-02T10:00:00Z',
            eventTitle: 'Al-Shabaab car bomb targets military checkpoint outside Baidoa before SNA retakes village',
            brief: 'Militants launched a VBIED and convoy ambush near Baidoa; Somali National Army forces recaptured the village hours later.',
            storyline: { ...storyMeta, memberRole: 'core' },
            topArticles: [
                { title: 'Al-Shabaab VBIED hits checkpoint near Baidoa; SNA retakes village', snippet: 'Ambush on supply convoy preceded fighting.', source: 'Somali Guardian', origin: 'somaliguardian', publishedAt: '2027-01-02T10:00:00Z' },
            ],
        },
        {
            id: 'so-2', type: 'Terrorism & Insurgency', score: 6.5, evidenceState: 'developing', sourceDiversity: 1,
            region: 'Beledweyne', lat: 4.74, lng: 45.2, locationPrecision: 'subnational-theater',
            theater: { code: 'SO', name: 'Somalia' },
            newestEvidenceAt: '2027-01-01T12:00:00Z',
            eventTitle: 'Militants overrun army base and cut main supply route near Beledweyne',
            brief: 'Al-Shabaab fighters stormed a forward base using mortar fire and roadside bombs.',
            storyline: { ...storyMeta, memberRole: 'core' },
            topArticles: [
                { title: 'Al-Shabaab overruns base near Beledweyne, cuts supply route', snippet: 'Roadside bombs and mortar attacks reported.', source: 'Hiiraan Online', origin: 'hiiraan', publishedAt: '2027-01-01T12:00:00Z' },
            ],
        },
    ];

    const sitrep = Sitrep.buildTheaterSitrep('story-so', activities, { now });
    assert.ok(sitrep);
    // Territorial control shifts captured cleanly
    assert.ok(sitrep.controlShifts.some(c => c.kind === 'Retaken' && c.situationId === 'so-1'));
    assert.ok(sitrep.controlShifts.some(c => c.kind === 'Captured' && c.situationId === 'so-2'));
    // Asymmetric tactics captured cleanly
    const tacLabels = sitrep.tactics.map(t => t.label);
    assert.ok(tacLabels.includes('VBIED / Car Bomb'));
    assert.ok(tacLabels.includes('IED / Roadside Bomb'));
    assert.ok(tacLabels.includes('Ambush / Convoy Attack'));
    assert.ok(tacLabels.includes('Drone / Mortar Harassment'));
    // Local units captured; empty naval domain stays cleanly empty (zero slop!)
    const unitLabels = sitrep.assets.groundUnits.map(x => x.label);
    assert.ok(unitLabels.includes('Al-Shabaab'));
    assert.ok(unitLabels.includes('SNA (Somali National Army)'));
    assert.equal(sitrep.assets.naval.length, 0);
    assert.equal(sitrep.assets.air.length, 0);

    // Regression guards: never surface event.impact === 'unknown', review-only movements, or NEW on single-site stories
    const guardStory = {
        id: 'story-guard', key: 'security/CU/US', label: 'Cuba · United States',
        kind: 'bilateral', countries: ['CU', 'US'], leadId: 'g-1', type: 'Armed Conflict', count: 1,
    };
    const guardSitrep = Sitrep.buildTheaterSitrep('story-guard', [{
        id: 'g-1', type: 'Armed Conflict', score: 5.0, evidenceState: 'confirmed', sourceDiversity: 2,
        region: 'Cuba', lat: 23.11, lng: -82.37, theater: { code: 'CU', name: 'Cuba' },
        newestEvidenceAt: '2027-01-02T11:30:00Z',
        eventTitle: 'Officials meet to review options for strikes',
        brief: 'Leaders met to discuss potential options.',
        event: { development: 'review', impact: 'unknown' },
        storyline: { ...guardStory, memberRole: 'core' },
        topArticles: [{ title: 'Officials meet to review options', snippet: 'After troops withdrew last year, aides discussed options.', source: 'BBC', origin: 'bbc' }],
    }], { now });
    assert.equal(guardSitrep.dispatches[0].impact, null, 'event.impact="unknown" must never render as an impact pill');
    assert.equal(guardSitrep.movements.length, 0, 'review articles and background snippets must not fire Force Movements');
    assert.equal(guardSitrep.sites[0].isNew12h, false, 'single-site story must not falsely label its only site NEW');
});
