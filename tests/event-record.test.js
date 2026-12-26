'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeArticle, classify, runPipeline, rankNews } = require('../pipeline');
const { validateEntry, buildPrompt } = require('../llm-triage');
const now = '2026-12-26T12:00:00Z';
const raw = (title, extra = {}) => ({ title, link: 'https://example.org/story', pubDate: now, ...extra });
const decide = (title, extra) => classify(normalizeArticle(raw(title, extra), now));
const triage = (evidenceQuote, event) => validateEntry({ id: 'a', relevant: true,
    severity: 8, category: 'Armed Conflict', evidenceQuote, event });

test('retrospectives and denials stay off the map even with a cached high score', () => {
    for (const [title, key, value] of [
        ['Army denies airstrikes in Yemen', 'assertion', 'denied'],
        ['Army disputes reports of airstrikes in Yemen', 'assertion', 'disputed'],
        ['Russia may launch airstrikes in Ukraine', 'temporality', 'hypothetical'],
        ['Survivors recall airstrikes in Yemen in 2021', 'temporality', 'historical'],
        ['Exhibition documents airstrikes in Sudan', 'development', 'background'],
    ]) {
        for (const _triage of [null, triage('airstrikes', { assertion: 'reported', temporality: 'current' })]) {
            const result = runPipeline([raw(title, { _triage })], { now });
            const c = result.articles[0].classification;
            assert.equal(c.event[key], value, title);
            assert.equal(c.score, null, title);
            assert.equal(result.situations.length, 0);
        }
    }
});

test('target and responsibility context preserve current attacks', () => {
    for (const title of ['Airstrikes hit museum in Yemen', 'Russia denies responsibility for airstrikes in Ukraine']) {
        const c = decide(title);
        assert.equal(c.category, 'Armed Conflict');
        assert.equal(c.event.assertion, 'reported');
    }
});

test('decision to review military action does not assert an attack', () => {
    const title = 'US to review potential military action against Cuba';
    for (const _triage of [null, triage('military action')]) {
        const c = decide(title, { _triage });
        assert.equal(c.category, 'Geopolitical Tension');
        assert.equal(c.event.development, 'review');
        assert.equal(c.event.impact, 'unknown');
        assert.ok(c.score < 4.5);
    }
    assert.equal(decide('Cuba warns of military action').event.development, 'warning');
});

test('a reported resolution can reach the wire without creating a fresh crisis', () => {
    const item = raw('Fighting ends after airstrikes in Sudan');
    assert.equal(runPipeline([item], { now }).situations.length, 0);
    const [news] = rankNews([item], [], now);
    assert.equal(news.event.development, 'resolution');
    assert.equal(news.score, null);
    assert.equal(news.isBreaking, false);
});

test('evidence offsets resolve against normalized source text on both paths', () => {
    const title = 'Shelling continues in Ukraine';
    const snippet = 'Five people injured during the night';
    const _triage = triage('Five people injured', { impact: 'casualties', assertion: 'confirmed', development: 'invented' });
    assert.deepEqual(_triage.event, { impact: 'casualties' });
    assert.ok(buildPrompt([]).includes('temporality'));
    const a = normalizeArticle(raw(title, { snippet, _triage }), now);
    const event = classify(a).event;
    assert.equal(event.temporality, 'ongoing');
    assert.equal(event.assertion, 'reported');
    assert.equal(event.impact, 'casualties');
    assert.ok(event.evidence.some(e => e.source === 'snippet' && e.origin === 'gemini'));
    for (const e of event.evidence) assert.equal(a[e.source].slice(e.start, e.start + e.text.length), e.text);
    const old = decide(title, { _triage: triage('Shelling') });
    assert.equal(old.event.development, 'continuation');
    assert.equal(old.event.impact, 'unknown');
});

test('impact and development are independent of source count', () => {
    const article = raw('Shelling intensifies in Yemen, 4 killed');
    const [s] = runPipeline([article], { now }).situations;
    assert.equal(s.event.development, 'escalation');
    assert.equal(s.event.impact, 'casualties');
    assert.equal(s.evidenceState, 'developing');
    assert.deepEqual(s.event, s.topArticles[0].classification.event);
    assert.equal(decide('Kenya bans exports of maize').event.impact, 'policy');
    assert.equal(decide('Wildfire scorches 200 homes in Italy').event.impact, 'infrastructure');
});

test('field evaluations count only explicit labels and identify individual regressions', () => {
    const { evaluate } = require('../scripts/evaluate');
    const samples = require('../evaluation/events.json');
    const { events } = evaluate(samples);
    assert.equal(Object.values(events).reduce((total, e) => total + e.correct, 0), 19);
    const example = structuredClone(samples[0]);
    example.expected.event.impact = 'unknown';
    assert.deepEqual(evaluate([example]).events.impact.errors, [example.id]);
    example.expected.event.impact = 'invalid';
    assert.throws(() => evaluate([example]), /Invalid field/);
});

test('a future question cannot turn an intervention into a confirmed incident', () => {
    const c = decide('Will military intervention happen in Cuba?', {
        _triage: triage('military intervention', { assertion: 'confirmed' }),
    });
    assert.equal(c.event.temporality, 'hypothetical');
    assert.equal(c.score, null);
});
