'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const Forecast = require('../public/forecast');

test('legacy local forecast receives evidence and retains its original score across reloads', () => {
    const key = 'gam:forecast:v1:abc';
    const now = Date.now();
    const localStorage = {
        getItem(k) { return this[k] ?? null; },
        setItem(k,v) { this[k] = v; },
        [key]: JSON.stringify({ id:'abc',question:'Will US invade Cuba',probability:0.8,
            criteria:'Raids',created:new Date(now-60000),deadline:new Date(now+60000),resolution:null }),
    };
    function load() {
        const events = {};
        const body = { dataset:{}, addEventListener(k,fn) { events[k] = fn; } };
        const trigger = { classList:{ toggle(){} } }, dialog = { querySelector:s => s === '.fc-body' ? body : {},
            showModal(){},addEventListener(){} };
        const document = { getElementById:id => id === 'forecastDialog' ? dialog : trigger };
        const window = {};
        vm.runInNewContext(fs.readFileSync(require.resolve('../public/forecast-ui.js'),'utf8'), {
            window, localStorage, document, Forecast, URL, DOMException, crypto:require('node:crypto').webcrypto,
            FormData: class { constructor(form) { return Object.entries(form.values); } },
        });
        return { window, body, trigger,
            click: fc => events.click({ target:{ closest:()=>({ dataset:{ fc } }) } }),
            submit: (id,values) => events.submit({ preventDefault(){},target:{ id, dataset:{id:'abc'},values } }) };
    }
    const ui = load();
    ui.window.observeForecasts([{ id:'c',storyline:{ id:'pair',label:'Cuba · United States' },
        type:'Armed Conflict',topArticles:[{ id:'article',title:'Strike <reported>',url:'https://example.org',
            publishedAt:new Date(now-1000).toISOString() }] }]);
    assert.match(ui.trigger.textContent,/Ask GAM · 1/);
    ui.trigger.onclick();
    assert.match(ui.body.innerHTML,/Strike &lt;reported&gt;/);
    ui.click('review-abc');
    assert.match(ui.body.innerHTML,/example.org/);
    ui.click('seen-abc');
    assert.equal(ui.trigger.textContent,'Ask GAM');
    assert.doesNotMatch(ui.body.innerHTML,/>Resolve</);
    ui.submit('fc-watch',{story:'',toward:'Cuba + strike',outcome:'Cuba + ground invasion'});
    ui.window.observeForecastWire([{id:'wire',title:'Strike on Cuba',pubDate:new Date(now-500).toISOString()}]);
    ui.trigger.onclick();
    assert.match(ui.body.innerHTML,/Early signal toward Yes/);
    ui.click('review-abc');
    ui.click('seen-abc');
    ui.window.observeForecastWire([{id:'repeat',title:'Cuba strike news',pubDate:new Date(now-250).toISOString()}]);
    assert.equal(ui.trigger.textContent,'Ask GAM');
    ui.submit('fc-revise',{ probability:'90',reason:'New report' });
    const fresh = load();
    fresh.trigger.onclick();
    assert.match(fresh.body.innerHTML,/Latest estimate · 90%/);
    fresh.click('review-abc');
    fresh.click('decision-abc');
    assert.match(fresh.body.innerHTML,/Strike &lt;reported&gt;/);
    fresh.submit('fc-resolve',{outcome:'yes',evidence:'Synthetic test outcome'});
    assert.match(fresh.body.innerHTML,/Brier 0.040/);
    fresh.click('new');
    assert.doesNotMatch(fresh.body.innerHTML,/name="probability"/);
    fresh.window.observeForecastWire([{id:'w2',title:'US strikes Cuba',pubDate:new Date(now-500).toISOString()}]);
    fresh.submit('fc-create',{ question:'Will America invade Cuba within 48 hours?' });
    assert.match(fresh.body.innerHTML,/Already reported/);
    assert.match(fresh.body.innerHTML,/Probability unavailable/);
    assert.equal(Object.keys(localStorage).filter(k=>k.startsWith('gam:forecast:')).length,1);
    fresh.click('track');
    assert.match(fresh.body.innerHTML,/GAM assessment/);
    assert.doesNotMatch(fresh.body.innerHTML,/>0% YES|NaN/);
    const saved = load();
    saved.trigger.onclick();
    assert.match(saved.body.innerHTML,/Reports describe strikes/);
    assert.match(saved.body.innerHTML,/Brier 0.040/);
});
