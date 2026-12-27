'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const source = require('node:fs').readFileSync('public/app.js', 'utf8');
const section = (start,end) => source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));

function client(fetchJsonWithTimeout) {
    const ctx = { state: {}, IS_GITHUB_PAGES:true, API_BASE:'https://live', useStaticSnapshot:false,
        fetchJsonWithTimeout, renderTopBar() {},
        applyActivitiesPayload(data) { ctx.state.envelope = data; },
        applyNewsPayload(data) { ctx.state.news = data; } };
    vm.runInNewContext(section('function apiUrl(', 'function wsUrl(') +
        section('function hydrateSnapshotFallback(', 'function connectWebSocket('), ctx);
    return ctx;
}

test('alerts can finish first without blocking map or news fallback', async () => {
    const c = client(async url => {
        if (url.endsWith('/api/escalations')) return null;
        if (url.startsWith('https')) { await new Promise(r => setImmediate(r)); return null; }
        return { activities:[1], news:[2], escalations:[3] };
    });
    await c.hydrateAll();
    assert.deepEqual(c.state.envelope.activities,[1]);
    assert.deepEqual(c.state.news,[2]);
    assert.deepEqual(c.state.escalations,[3]);
    assert.equal(c.useStaticSnapshot,true);
});

test('a news outage leaves the live map connected', async () => {
    const c = client(async url => url.endsWith('/api/news') ? null : { activities:[1], news:[2] });
    await c.hydrateAll();
    assert.equal(c.useStaticSnapshot,false);
    assert.deepEqual(c.state.news,[2]);
});

test('late cold-start snapshot cannot replace an intervening live update', async () => {
    const c = client(async url => {
        if (url.endsWith('/api/activities')) return { source:'bootstrap', activities:[] };
        if (url.endsWith('activities.json')) c.state.envelope = { activities:['live'] };
        return { activities:['snapshot'] };
    });
    await c.hydrateAll();
    assert.deepEqual(c.state.envelope.activities,['live']);
    assert.equal(c.useStaticSnapshot,false);
});
