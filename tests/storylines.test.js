'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { attachStorylines } = require('../storylines');
const { runPipeline } = require('../pipeline');
const { evaluate } = require('../scripts/evaluate-storylines');
const { snapshot } = require('../public/forecast');
const now = '2026-12-27T00:00:00Z';
const later = mins => new Date(Date.parse(now) + mins * 60000).toISOString();
const article = (title, i) => ({ title, pubDate: now, url: 'https://source' + i + '.example/1' });
const cuba = ['US to review potential military action against Cuba', 'US imposes sanctions on Cuba',
    'US Navy expeditionary mobile base filmed operating off Cuba'].map(article);

test('Cuba cycle associates actors across categories without transferring evidence', () => {
    const { situations: rows } = runPipeline(cuba, { now });
    assert.equal(rows.length, 3);
    assert.equal(new Set(rows.map(r => r.storyline.id)).size, 1);
    for (const row of rows) {
        assert.equal(row.theater.code, 'CU');
        assert.equal(row.evidenceState, 'developing');
        assert.equal(row.sourceDiversity, 1);
        assert.equal(row.topArticles.length, 1);
        assert.equal(row.storyline.count, 3);
    }
    assert.ok(rows.some(r => r.locationKey === null));
    const saved = snapshot(rows[0], now, rows);
    assert.equal(saved.storyline.developments.length, 3);
    const rotated = runPipeline([cuba[2]], { now: later(15), previous: rows }).situations;
    assert.equal(rotated[0].storyline.id, saved.storyline.id);
    assert.equal(rotated[0].storyline.count, 1);
    assert.equal(saved.storyline.developments.length, 3);
});

test('two named cities retain distinct incidents despite shared model key or embeddings', () => {
    const cities = ['Gaza City', 'Rafah'];
    const raw = cities.map((city, i) => ({ ...article('Israeli airstrikes hit ' + city, i),
        embedding: [1,0], _triage: { relevant: true, category: 'Armed Conflict', score: 5, incidentKey: 'same',
            countryCode: 'PS', countryName: 'Palestine', locationName: city, lat: 31.5, lng: 34.47,
            precision: 'geonames-city', evidenceQuote: 'airstrikes' } }));
    const rows = runPipeline(raw, { now }).situations;
    assert.equal(rows.length, 2);
    assert.ok(rows.every(r => r.evidenceState === 'developing'));
    assert.equal(rows[0].storyline.id, rows[1].storyline.id);
});

function scan(mins, previous, score, confirmed = false) {
    const time = later(mins);
    const rows = [
        { id: 'a', headline: 'US sanctions on Cuba', type: 'Geopolitical Tension', score: 3 },
        { id: 'b', headline: 'US warships off Cuba', type: 'Military Operations', score },
    ].map(r => ({ ...r, newestEvidenceAt: time, lastChecked: time, locationKey: 'CU:Cuba',
        evidenceState: confirmed && r.id === 'b' ? 'confirmed' : 'developing' }));
    return attachStorylines(rows, previous, time);
}

test('a material lead change needs a distinct second scan unless confirmed', () => {
    const first = scan(0, [], 1);
    const second = scan(5, first, 5);
    assert.equal(second[0].storyline.type, 'Geopolitical Tension');
    assert.equal(second[0].storyline.pending, 'Military Operations');
    assert.equal(scan(5, second, 5)[0].storyline.type, 'Geopolitical Tension');
    const third = scan(10, second, 5);
    assert.equal(third[0].storyline.type, 'Military Operations');
    assert.equal(third[0].storyline.previousType, 'Geopolitical Tension');
    assert.equal(third[0].storyline.id, first[0].storyline.id);
    assert.equal(scan(5, first, 5, true)[0].storyline.type, 'Military Operations');
    assert.notEqual(scan(3000, first, 5)[0].storyline.id, first[0].storyline.id);
});

test('small changes do not oscillate or displace the incumbent', () => {
    const first = scan(0, [], 1);
    const second = scan(5, first, 2.75);
    assert.equal(second[0].storyline.pending, null);
    assert.equal(scan(10, second, 2.75)[0].storyline.type, 'Geopolitical Tension');
});

test('labeled country and actor pairs bound fragmentation and overmerging', () => {
    const result = evaluate();
    assert.deepEqual(result.failures, []);
    assert.equal(result.linked, 9);
    assert.equal(result.separate, 181);
});

test('same-country reports need a shared actor and security topic', () => {
    const rows = ['RSF attack in Sudan', 'Rapid Support Forces clash in Khartoum',
        'Police clash in Sudan', 'RSF comments on flooding in Sudan'].map((headline, i) => ({
        id: String(i), headline, type: i === 3 ? 'Disaster' : 'Armed Conflict',
        locationKey: 'SD:Sudan', newestEvidenceAt: now, score: 4,
    }));
    attachStorylines(rows, [], now);
    assert.equal(rows[0].storyline.count, 2);
    assert.equal(rows[0].storyline.id, rows[1].storyline.id);
    assert.equal(rows[2].storyline, undefined);
    assert.equal(rows[3].storyline, undefined);
});

test('maritime place labels and explicit actor names resolve without inventing coordinates', () => {
    const rows = [{ id: 'navy', type: 'Military Operations', locationKey: 'CU:Coast of Cuba',
        headline: 'Naval vessel spotted off the coast of Cuba', parties: ['US Navy'], score: 3 },
    { id: 'review', type: 'Geopolitical Tension', headline: 'US reviews military options against Cuba', score: 2 }];
    attachStorylines(rows, [], now);
    assert.equal(rows[0].storyline.count, 2);
    assert.equal(rows[1].theater.code, 'CU');
    assert.equal(rows[1].lat, undefined);
});

const report = (id, headline, locationKey = 'LB:Lebanon', type = 'Armed Conflict') =>
    ({ id, headline, locationKey, type, newestEvidenceAt: now });
const strike = 'Israel kills Hezbollah chief of staff in strike near Beirut';

test('live coverage, national roundup and local confirmation share one card in either order', () => {
    const reports = [
        report('local', 'Hezbollah confirms chief of staff killed in Mount Lebanon'),
        report('city', 'Iran war live: ' + strike, 'LB:Beirut'),
        report('national', "Israel targets Hezbollah's leader in Lebanon while Iraq goes on alert over Iran"),
        report('protest', 'Hezbollah protesters block Beirut roads', 'LB:Beirut', 'Civil Unrest'),
        report('other', 'Israel, Iran and Lebanon report strikes'),
    ];
    for (const rows of [reports, [...reports].reverse()]) {
        attachStorylines(rows, [], now);
        for (const s of reports.slice(0, 3)) {
            assert.equal(s.storyline?.label, 'Israel · Lebanon');
            assert.equal(s.storyline.count, 3);
        }
        assert.equal(reports[3].storyline, undefined);
        assert.equal(reports[4].storyline, undefined);
        assert.equal(reports[1].headline, 'Iran war live: ' + strike);
    }
});

test('competing participants and unrelated local attacks stay separate', () => {
    const rows = [
        report('a', strike), report('b', strike.replace('Israel', 'Syria')),
        report('c', 'Hezbollah chief of staff killed in Lebanon'),
        report('d', 'Saudi Arabia attacks Houthis in Yemen', 'YE:Yemen'),
        report('e', 'Houthi drone strike hits a school in Taiz', 'YE:Taiz')
    ];
    attachStorylines(rows, [], now);
    assert.equal(rows[2].storyline?.countries.length, 1);
    assert.equal(rows[3].storyline?.label, 'Saudi Arabia · Yemen');
    assert.notEqual(rows[4].storyline?.key, rows[3].storyline.key);
});

test('a repeated update under a live banner cannot confirm itself', () => {
    const { situations } = runPipeline([article('Iran war live: ' + strike, 1), article(strike, 2)], { now });
    assert.equal(situations.length, 1);
    assert.equal(situations[0].evidenceState, 'developing');
    assert.equal(situations[0].storyline.label, 'Israel · Lebanon');
});

test('local reports cannot inherit from stale anchors', () => {
    const local = report('local', 'Hezbollah chief of staff killed in Mount Lebanon');
    attachStorylines([local, { ...report('city', strike), newestEvidenceAt: later(-361) }], [], now);
    assert.equal(local.storyline.countries.length, 1);
});
