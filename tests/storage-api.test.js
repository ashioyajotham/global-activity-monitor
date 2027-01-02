'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const db = require('../db');
const { createApp, fetchJson } = require('../server');
const { runPipeline, VERSION } = require('../pipeline');

const now = '2026-09-23T12:00:00Z';
const raw = [
    { title: 'Kenya flooding triggers mass evacuation across the region', url: 'https://one.example/a', pubDate: now },
    { title: 'Kenya floods force mass evacuation throughout the region', url: 'https://two.example/b', pubDate: now },
];

test('additive migration preserves legacy data; cleanup handles provider_responses foreign keys; triage cache round trips', () => {
    const native = db.init(':memory:');
    native.exec("CREATE TABLE situation_snapshots(name TEXT,score REAL); INSERT INTO situation_snapshots VALUES('legacy',10)");

    // Store an old cycle (>30 days ago) WITH provider_responses to verify cleanup(30) never hits SQLITE_CONSTRAINT_FOREIGNKEY
    const oldTime = '2026-08-01T12:00:00Z';
    const oldResult = runPipeline(raw.map(r => ({ ...r, pubDate: oldTime })), { now: oldTime });
    db.storeCycle(oldResult, { status: 'ok' }, {}, [], oldTime, [{ id: 'doc:armed-conflict', status: 'ok', count: 2 }]);
    assert.equal(db.getStats().providerResponses, 1);
    db.cleanup(30, now);
    assert.equal(db.getStats().providerResponses, 0);
    assert.equal(db.getStats().runs, 0);

    // Store current cycle and verify caches & state
    const result = runPipeline(raw, { now });
    db.storeCycle(result, { status: 'ok' }, { example: { version: VERSION } }, [], now, [{ id: 'crisis:usgs', status: 'ok', count: 0 }]);
    assert.equal(db.getState('latest').situations[0].id, result.situations[0].id);
    assert.equal(native.prepare('SELECT count(*) n FROM evidence_links').get().n, 2);

    db.setCachedTriage('art-1', 'gemini-test', { relevant: true, category: 'Disaster', score: 6.5 }, now);
    assert.equal(db.getCachedTriage('art-1', 'gemini-test').score, 6.5);
    assert.equal(native.prepare('SELECT score FROM situation_snapshots').get().score, 10);
    db.close();
});

test('API uses public allowlist, CORS allowlist, common envelope, and single-flight discovery', async () => {
    db.init(':memory:');
    process.env.CORS_ORIGINS = 'https://ashioyajotham.github.io';
    let calls = 0, time = now, items = raw, failed = false;
    const controller = createApp({
        now: () => time,
        fetchNewsImpl: async () => ({ items, health: { success: failed ? 0 : 1, failed: failed ? 1 : 0 } }),
        fetchCrisisImpl: async () => ({ events: [], sources: [] }),
        triageImpl: async () => ({ enabled: false, model: 'test' }),
        embedImpl: async () => ({ enabled: false, model: 'test' }),
        adsbImpl: {
            queryTheaterAircraft: async ({ points, radiusKm }) => ({
                available: true, provider: 'adsb.fi', fetchedAt: time, cached: false, stale: false,
                radiusKm: Number(radiusKm) || 550, globalMilCount: 1, matchedCount: 1, byRole: { Tanker: 1 },
                aircraft: [{ hex: 'ae1234', callsign: 'LAGR10', icaoType: 'K35R', role: 'Tanker', lat: points[0].lat, lng: points[0].lng, altFt: 28000, speedKt: 420, track: 90, distanceKm: 12 }],
            }),
        },
        fetchGdeltImpl: async () => {
            calls++;
            await new Promise(r => setTimeout(r, 10));
            return { events: [], sources: [{ id: 'doc:test', status: failed ? 'failed' : 'ok' }] };
        },
    });
    const server = http.createServer(controller.app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    try {
        await Promise.all([controller.runDiscovery(), controller.runDiscovery()]);
        assert.equal(calls, 1);
        const res = await fetch(origin + '/api/activities', { headers: { Origin: 'https://ashioyajotham.github.io' } });
        assert.equal(res.headers.get('access-control-allow-origin'), 'https://ashioyajotham.github.io');
        const data = await res.json();
        assert.equal(data.source, 'live');
        assert.equal(data.activities[0].evidenceState, 'confirmed');
        assert.deepEqual((await (await fetch(origin + "/api/health")).json()).audit, data.health.audit);
        assert.ok(data.health.audit.total > 0);
        const metrics = (await (await fetch(origin + '/api/health')).json()).performance;
        assert.ok(metrics.scanMs >= 0 && metrics.rssMiB > 0);
        for (const name of ['rank','preliminary','prepare','finish']) assert.ok(metrics.workerMs[name] >= 0);
        assert.ok((await (await fetch(origin + '/api/news')).json()).news.length);
        time = '2026-09-26T12:00:00Z';
        assert.deepEqual((await (await fetch(origin + '/api/news')).json()).news, []);
        time = now;
        for (const file of ['LICENSE', 'NOTICE']) {
            const response = await fetch(origin + '/' + file);
            assert.equal(response.status, 200);
            assert.match(response.headers.get('content-type'), /text\/plain/);
            assert.equal(await response.text(), require('node:fs').readFileSync(require('node:path').join(__dirname, '..', file), 'utf8'));
        }
        for (const filename of ['/.env', '/db.js', '/monitor.db', '/package.json', '/pipeline.js']) {
            assert.equal((await fetch(origin + filename)).status, 404);
        }
        const icoRes = await fetch(origin + '/favicon.ico');
        assert.equal(icoRes.status, 200);
        assert.match(icoRes.headers.get('content-type'), /icon/);
        const touchRes = await fetch(origin + '/apple-touch-icon.png');
        assert.equal(touchRes.status, 200);
        assert.match(touchRes.headers.get('content-type'), /image\/png/);
        const atomRes = await fetch(origin + '/api/alerts.xml');
        assert.equal(atomRes.status, 200);
        assert.match(atomRes.headers.get('content-type'), /application\/atom\+xml/);
        assert.match(await atomRes.text(), /<feed xmlns="http:\/\/www\.w3\.org\/2005\/Atom">/);
        assert.equal((await fetch(origin + '/api/adsb/mil')).status, 400);
        assert.equal((await fetch(origin + '/api/adsb/mil?points=999,10')).status, 400);
        const adsbRes = await fetch(origin + '/api/adsb/mil?points=33.34,44.40&radiusKm=550', { headers: { Origin: 'https://ashioyajotham.github.io' } });
        assert.equal(adsbRes.status, 200);
        assert.equal(adsbRes.headers.get('access-control-allow-origin'), 'https://ashioyajotham.github.io');
        const adsbData = await adsbRes.json();
        assert.equal(adsbData.available, true);
        assert.equal(adsbData.aircraft[0].callsign, 'LAGR10');
        time = '2026-09-23T12:25:00Z';
        assert.equal((await (await fetch(origin + '/api/activities')).json()).source, 'stale');
        failed = true;
        await controller.refreshNews();
        await controller.runDiscovery();
        assert.equal(controller.envelope().health.status, 'failed');
        assert.equal(controller.envelope().activities[0].evidenceState, 'developing');
    } finally {
        delete process.env.CORS_ORIGINS;
        controller.close();
        await new Promise(resolve => server.close(resolve));
        db.close();
    }
});

test('fetch timeout includes a response body that never completes', async () => {
    const server = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.write('{'); });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    try { await assert.rejects(fetchJson('http://127.0.0.1:' + server.address().port, 50)); }
    finally { server.closeAllConnections(); await new Promise(r => server.close(r)); }
});
