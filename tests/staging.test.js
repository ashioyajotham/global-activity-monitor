'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { runPipeline, rankNews, visibility } = require('../pipeline');
const now = '2026-12-27T06:17:00Z';
const report = (title, snippet = '') => ({ title, snippet, pubDate: now, url: 'https://news.example/update' });

test('visibility follows pin and support without changing verification', () => {
    const item = { lat: null, lng: null, score: 3, sourceDiversity: 1, evidenceState: 'developing' };
    assert.equal(visibility(item), 'pending');
    assert.equal(visibility({ ...item, score: 7.5 }), 'watch');
    assert.equal(visibility({ ...item, sourceDiversity: 2 }), 'watch');
    assert.equal(visibility({ ...item, lat: 0, lng: 0 }), 'active');
    const first = runPipeline([report("Hezbollah's top military commander killed in Israeli air strike")], { now }).situations;
    assert.equal(first[0].visibility, 'pending');
    const next = runPipeline([report("Hezbollah's top military commander killed in Israeli air strike near Beirut")],
        { now, previous: first }).situations;
    assert.equal(next[0].visibility, 'active');
    assert.equal(next[0].id, first[0].id);
    assert.equal(next[0].evidenceState, 'developing');
});

test('anniversary coverage stays available in the wire while renewed unrest stays active', () => {
    const old = report('Iran: Victims without justice one year after protests', 'A year ago, Iranians rose up in mass protests.');
    assert.equal(runPipeline([old], { now }).situations.length, 0);
    const [wire] = rankNews([old], [], now);
    assert.equal(wire.event.temporality, 'historical');
    assert.equal(wire.isBreaking, false);
    const current = report('Clashes erupt in Iran one year after protests');
    assert.equal(runPipeline([current], { now }).situations[0].visibility, 'active');
});

test('a full matching sentence replaces the banner and unrelated roundup text', () => {
    const sentence = 'Israel kills Hezbollah chief of staff in an airstrike near Beirut, according to the military.';
    const input = report('Iran war live: Israel kills Hezbollah chief of staff near Beirut',
        'Meanwhile, protests continued in another country. ' + sentence);
    const [row] = runPipeline([input], { now }).situations;
    assert.equal(row.brief, sentence);
    assert.equal(row.headline, input.title);
});
