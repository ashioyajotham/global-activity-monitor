'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { compare } = require('../scripts/claim-shadow');
const { assess, scoreCycles } = require('../scripts/score-claims');

const now = '2026-12-27T06:00:00Z';
const report = (title, i = 0) => ({ title, pubDate: now, url: 'https://source' + i + '.example/news' });
const score = title => assess(compare([{ title }])[0].claim);

test('synthetic escalation changes the active story peak without combining incidents', () => {
    const reports = ['US considers deploying troops to Cuba', 'US threatens Cuba with invasion',
        'US deploys troops to Cuba', 'US invades Cuba'].map(report);
    const scans = scoreCycles(reports.map((_, i) => ({ now, articles: reports.slice(0,i+1) })));
    assert.deepEqual(scans.map(s => s.stories.length), [1,1,1,1]);
    assert.deepEqual(scans.map(s => s.incidents.length), [1,2,3,4]);
    assert.deepEqual(scans.map(s => s.stories[0].peak.score), [2.8,3.5,5,8]);
    assert.deepEqual(scans.map(s => s.stories[0].peak.category),
        ['Geopolitical Tension','Geopolitical Tension','Military Operations','Armed Conflict']);
});

test('speech acts and plans do not imply actual force', () => {
    assert.equal(score('US warns that it may launch airstrikes on Cuba').score, 3);
    assert.equal(score('Army says troops will be deployed to Cuba').score, 3);
    for (const title of ['US could threaten invasion of Cuba','US could invade Cuba',
        'US denies invading Cuba','Iran: Victims without justice one year after protests']) {
        assert.equal(score(title).score, null, title);
    }
});

test('impact is local to the action and respects bounds', () => {
    const [row] = compare([{ title: 'Protesters in Kenya demand action after airstrikes kill 3 in Yemen' }]);
    assert.deepEqual(row.claims.map(c => assess(c).score), [2,7.1]);
    assert.equal(score('Israeli strike kills up to 50 in Beirut').score, 5);
    assert.equal(score('Israeli strike kills at least 50 in Beirut').score, 8.4);
    assert.equal(score('20 killed in Israeli strike near Beirut').score, 7.9);
});

test('repetition and upstream scores cannot inflate severity', () => {
    const a = report('US deploys troops to Cuba');
    const [scan] = scoreCycles([{ now, articles: [a,a,{ ...report(a.title,1), severity: 10, category: 'Armed Conflict' }] }]);
    assert.equal(scan.incidents.length, 1);
    assert.equal(scan.incidents[0].assessment.score, 5);
    assert.equal(scan.incidents[0].reportIds.length, 2);
    const claim = scan.claims[0];
    assert.equal(assess({ ...claim, evidence: [] }).score, null);
});

test('missing, expired and future dates cannot establish a peak', () => {
    const articles = [null,'2026-12-25T06:00:00Z','2026-12-28T06:00:00Z'].map((pubDate,i) =>
        ({ ...report('US invades Cuba', i), pubDate }));
    const [scan] = scoreCycles([{ now, articles }]);
    assert.equal(scan.incidents.length, 0);
    assert.equal(scan.stories.length, 0);
});
