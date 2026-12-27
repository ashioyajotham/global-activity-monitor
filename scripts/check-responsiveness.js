'use strict';

// Local synthetic load only. No external providers or production writes.
const http = require('node:http');
const db = require('../db');
const { createApp } = require('../server');
const cases = require('../evaluation/cases.json');
const now = '2026-12-27T12:00:00Z';
const items = Array.from({ length: 450 }, (_, i) => ({
    title: [cases[i % cases.length].article.title,
        cases[(i * 13 + Math.floor(i / cases.length)) % cases.length].article.title, i].join(' '),
    url: 'https://news.example/' + i, pubDate: now,
}));

async function main() {
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_MAPS_API_KEY;
    db.init(':memory:');
    const controller = createApp({
        now: () => now,
        fetchNewsImpl: async () => ({ items, health: { success: 1, failed: 0 } }),
        fetchGdeltImpl: async () => ({ events: [], sources: [{ id: 'doc:test', status: 'ok' }] }),
        fetchCrisisImpl: async () => ({ events: [], sources: [] }),
        triageImpl: async () => ({ enabled: false }),
        embedImpl: async () => ({ enabled: false }),
    });
    const server = http.createServer(controller.app);
    let done = false;
    try {
        await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
        const url = 'http://127.0.0.1:' + server.address().port + '/api/health';
        async function probe() {
            const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
            if (!response.ok) throw Error('Health returned ' + response.status);
            return response.json();
        }
        await probe();
        const times = [];
        async function sample() {
            while (!done) {
                const start = performance.now();
                await probe();
                times.push(performance.now() - start);
                await new Promise(resolve => setTimeout(resolve, 50));
            }
        }
        const start = performance.now();
        const [, result] = await Promise.all([sample(), controller.runDiscovery().finally(() => { done = true; })]);
        if (result.source !== 'live') throw Error('Synthetic discovery failed');
        console.log({ elapsedMs: Math.round(performance.now()-start), situations: result.activities.length,
            probes: times.length, slowestMs: Math.round(Math.max(...times)),
            peakMiB: Math.round(process.resourceUsage().maxRSS / 1024), metrics: (await probe()).performance });
    } finally {
        done = true;
        controller.close();
        server.close();
        db.close();
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
