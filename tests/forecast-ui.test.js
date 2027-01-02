'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const Forecast = require('../public/forecast');

test('legacy local forecast receives evidence, scores Opening + Revision Value across reloads, and supports 1-step creation & delete', () => {
    const key = 'gam:forecast:v1:abc';
    const now = Date.now();
    const localStorage = {
        getItem(k) { return this[k] ?? null; },
        setItem(k, v) { this[k] = v; },
        removeItem(k) { delete this[k]; },
        [key]: JSON.stringify({
            id: 'abc',
            question: 'Will US invade Cuba',
            probability: 0.8,
            criteria: 'Ground troops enter',
            created: new Date(now - 60000).toISOString(),
            deadline: new Date(now + 60000).toISOString(),
            resolution: null,
        }),
    };

    function load() {
        const events = {};
        const body = {
            dataset: {},
            innerHTML: '',
            scrollTop: 0,
            addEventListener(k, fn) { events[k] = fn; },
            querySelector() { return null; },
            querySelectorAll() { return []; },
        };
        const statusEl = { textContent: '' };
        const trigger = { textContent: '', title: '', classList: { toggle() {} } };
        const dialog = {
            open: false,
            scrollTop: 0,
            querySelector: s => s === '.fc-body' ? body : s === '[role=status]' ? statusEl : {},
            showModal() { this.open = true; },
            close() { this.open = false; },
            addEventListener() {},
        };
        const document = { getElementById: id => id === 'forecastDialog' ? dialog : trigger };
        const window = {};
        vm.runInNewContext(fs.readFileSync(require.resolve('../public/forecast-ui.js'), 'utf8'), {
            window, localStorage, document, Forecast, URL, DOMException, crypto: require('node:crypto').webcrypto,
            FormData: class { constructor(form) { return Object.entries(form.values); } },
        });
        return {
            window, body, trigger, statusEl,
            click: fc => events.click({ target: { closest: () => ({ dataset: { fc } }) } }),
            submit: (id, values) => events.submit({ preventDefault() {}, target: { id, dataset: { id: 'abc' }, values, elements: {} } }),
        };
    }

    const ui = load();
    ui.window.observeForecasts([{
        id: 'c',
        score: 7.4,
        storyline: { id: 'pair', label: 'Cuba · United States' },
        type: 'Armed Conflict',
        topArticles: [{
            id: 'article',
            title: 'Strike <reported>',
            url: 'https://example.org',
            publishedAt: new Date(now - 1000).toISOString(),
        }],
    }]);

    // Badge updates cleanly to "Forecasts · 1" (zero Ask GAM branding)
    assert.match(ui.trigger.textContent, /Forecasts · 1/);
    ui.trigger.onclick();
    assert.match(ui.body.innerHTML, /1 new dated report/);
    assert.doesNotMatch(ui.body.innerHTML, /Ask GAM|GAM assessment|Probability unavailable/);

    // Evidence view escapes HTML & displays source link; Mark reviewed clears badge
    ui.click('evidence-abc');
    assert.match(ui.body.innerHTML, /Strike &lt;reported&gt;/);
    assert.match(ui.body.innerHTML, /example\.org/);
    ui.click('seen-abc');
    assert.equal(ui.trigger.textContent, 'Forecasts');

    // Update probability 80% -> 90%, reload, verify Opening 80% -> 90% persists
    ui.submit('fc-revise', { probability: '90', note: 'New buildup reported' });
    const fresh = load();
    fresh.trigger.onclick();
    assert.match(fresh.body.innerHTML, /80% YES.*→ 90%/);

    // Resolve Yes -> verify Opening Brier 0.040 and Revision Value (+0.030)
    fresh.click('resolve-abc');
    assert.match(fresh.body.innerHTML, /Strike &lt;reported&gt;/);
    fresh.submit('fc-resolve', { outcome: 'yes', note: 'Confirmed by dated sources' });
    assert.match(fresh.body.innerHTML, /Opening Brier <strong>0\.040<\/strong>/);
    assert.match(fresh.body.innerHTML, /Updates helped \(\+0\.030\)/);

    // 1-step creation locks immediately with probability & horizon (no preview slop)
    fresh.submit('fc-create', {
        question: 'Will a ceasefire hold for 7 days?',
        probability: '40',
        horizon: '7d',
        criteria: '',
        keywords: 'ceasefire',
    });
    const keysAfterCreate = Object.keys(localStorage).filter(k => k.startsWith('gam:forecast:v1:'));
    assert.equal(keysAfterCreate.length, 2);
    const newId = keysAfterCreate.map(k => k.slice('gam:forecast:v1:'.length)).find(id => id !== 'abc');
    assert.match(fresh.body.innerHTML, /40% YES/);

    // Inline 2-step Delete removes the newly created forecast cleanly
    fresh.click('del-ask-' + newId);
    assert.match(fresh.body.innerHTML, /Delete\?/);
    fresh.click('del-yes-' + newId);
    assert.equal(Object.keys(localStorage).filter(k => k.startsWith('gam:forecast:v1:')).length, 1);

    // Reload preserves resolved Brier score
    const saved = load();
    saved.trigger.onclick();
    assert.match(saved.body.innerHTML, /0\.040/);
});
