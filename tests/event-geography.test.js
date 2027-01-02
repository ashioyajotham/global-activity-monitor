'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeArticle, runPipeline } = require('../pipeline');
const { resolvePlace } = require('../geo-engine');
const { extractCountries } = require('../countries-data');
const now = '2026-12-27T05:37:34Z';
const run = reports => runPipeline(reports.map(([title, snippet], i) => ({
    title, snippet, pubDate: now, url: 'https://source' + i + '.example/item'
})), { now }).situations;

test('regional aliases cannot move an evacuation to another continent', () => {
    const [row] = run([['Paraguay announces evacuation of town before anticipated El Nino flooding',
        'Voluntary evacuation comes amid flooding across Latin America.']]);
    assert.equal(row.locationKey, 'PY:Paraguay');
    assert.deepEqual(row.parties, ['Paraguay']);
    assert.deepEqual(extractCountries('South America and the US').map(c => c.code), ['US']);
    assert.equal(normalizeArticle({title: 'Ecuador landslides kill 17 as death toll in Peru climbs'}).location.country, 'EC');
});

test('a separate update cannot change the headline country or reassign a curated place', () => {
    const title = 'Israeli fire kills at least 4 people in Gaza, and other Mideast news';
    const snippet = 'Four died in Gaza. Meanwhile, strikes in Yemen killed six. Hezbollah protests in Lebanon.';
    const [row] = run([[title, snippet]]);
    assert.equal(row.locationKey, 'PS:Gaza');
    assert.equal(row.storyline.key, 'security/IL/PS');
    assert.match(row.topArticles[0].audit.locationReason, /Headline/);
    assert.equal(resolvePlace('Gaza', 'YE'), null);
    assert.equal(resolvePlace('Gaza', 'PS').countryCode, 'PS');
    const _triage = { relevant: true, evidenceQuote: 'in Gaza', countryCode: 'YE',
        countryName: 'Yemen', locationName: 'Gaza', lat: 15, lng: 44 };
    assert.equal(normalizeArticle({title, snippet, _triage}).location.country, 'PS');
});

test('victim nationality gives context without asserting a cross-border incident or pin', () => {
    const [row] = run([['Boko Haram attack kills dozens of Chadian soldiers',
        'Chad faces threats from Nigeria-based armed groups carrying out transborder attacks.']]);
    assert.match(row.region, /Chad mentioned/);
    assert.equal(row.theater, null);
    assert.equal(row.lat, null);
    assert.equal(row.storyline.key, 'actor/TD/Boko Haram');
    assert.equal(normalizeArticle({title: 'Chadian soldiers killed in Nigeria'}).location.country, 'NG');
    assert.equal(normalizeArticle({title: 'Chadian soldiers killed in Chad'}).location.country, 'TD');
});

test('a strike actor can link to a uniquely supported story without acquiring its coordinates', () => {
    const rows = run([['Iran war live: Israel kills Hezbollah chief of staff in strike near Beirut'],
        ["Hezbollah's top military commander killed in Israeli air strike"]]);
    assert.equal(rows.length, 2);
    assert.ok(rows.every(s => s.storyline?.key === 'security/IL/LB' && s.sourceDiversity === 1));
    const unlocated = rows.find(s => !s.locationKey);
    assert.equal(unlocated.lat, null);
    assert.equal(unlocated.theater, null);
    assert.equal(normalizeArticle({title: 'Kenyan troops killed in Somali attack'}).location, null);
});

test('grammatical compound and attributive modifiers never pin foreign strikes onto domestic soil', () => {
    const jalili = normalizeArticle({
        title: "Iran's former nuclear negotiator Saeed Jalili and family killed in US-Israeli strike",
    });
    assert.equal(jalili.location?.country, 'IR');
    assert.deepEqual([...jalili.participants].sort(), ['IL', 'IR', 'US']);

    const irgc = normalizeArticle({
        title: "IRGC launches 'first wave' of missiles and drones",
        snippet: 'Missiles targeting US and Israeli positions across the region.',
    });
    assert.equal(irgc.location, null);

    const cuba = normalizeArticle({
        title: "Cuba says drones targeted in US strikes were for 'defensive' use",
    });
    assert.equal(cuba.location?.country, 'CU');

    const genericJoint = normalizeArticle({
        title: 'Damage reported after French-British airstrikes overnight',
    });
    assert.equal(genericJoint.location, null);

    const qatarBase = normalizeArticle({
        title: 'Iran strikes US base in Qatar',
    });
    assert.equal(qatarBase.location?.country, 'QA');

    const caliStorm = normalizeArticle({
        title: 'Winter storm triggers flooding in United States',
    });
    assert.equal(caliStorm.location?.country, 'US');
});
