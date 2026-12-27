'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const Database = require('better-sqlite3');
const { evaluate, latest } = require('../scripts/compare-scan');
const { normalizeArticle, classify } = require('../pipeline');

test('latest reads only the last scan and keeps stored model decisions private and intact', t => {
    const dir = fs.mkdtempSync(join(tmpdir(), 'gam-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = join(dir,'monitor.db');
    const db = new Database(file);
    db.exec(`CREATE TABLE evidence_runs(id INTEGER PRIMARY KEY,recorded_at TEXT,version TEXT);
        INSERT INTO evidence_runs VALUES(1,'old','v1'),(2,'new','v2');
        CREATE TABLE evidence_articles(id TEXT PRIMARY KEY,data TEXT,last_seen TEXT);
        INSERT INTO evidence_articles VALUES('expired','{}','old')`);
    const a = { id: 'a', title: 'US deploys troops to Cuba', triage: { note: 'private' },
        classification: { engine: 'gemini', relevance: 'irrelevant' } };
    db.prepare('INSERT INTO evidence_articles VALUES(?,?,?)').run(a.id,JSON.stringify(a),'new');
    db.close();
    const before = fs.readFileSync(file);
    const {run, articles} = latest(file);
    assert.equal(run.id,2);
    assert.deepEqual(articles,[a]);
    const result = evaluate(articles);
    assert.equal(result.counts.shadowOnly,1);
    assert.equal(result.errors,null);
    assert.equal(result.meanAbsoluteDelta,null);
    assert.equal(result.rows[0].engine,'gemini');
    assert.doesNotMatch(JSON.stringify(result), /private|Cuba/);
    assert.equal(evaluate(articles,{a:true}).errors.servingMisses,1);
    assert.equal(evaluate(articles,{a:false}).errors.shadowFalsePositives,1);
    assert.deepEqual(fs.readFileSync(file),before);
});

test('counts each report once, excludes structured and geo feeds and measures severity separately', () => {
    const article = normalizeArticle({title:'Japan reports fighter jets intercepted'});
    article.classification = classify(article);
    const result = evaluate([article,{...article,geoOnly:true},{...article,authoritative:true}]);
    assert.equal(result.counts.excluded,2);
    assert.equal(result.counts.both,1);
    assert.equal(result.counts.largeChanges,1);
    assert.equal(result.rows[0].delta,-2);
    assert.equal(result.meanAbsoluteDelta,2);
});

test('a secondary action can qualify a report without multiplying its weight', () => {
    const result = evaluate([{ id:'b', title:'Protesters in Kenya demand action after airstrikes kill 3 in Yemen',
        classification:{engine:'rules',relevance:'relevant',score:2,category:'Civil Unrest'} }]);
    assert.equal(result.rows[0].claims.length,2);
    assert.equal(result.counts.pairedScores,1);
    assert.equal(result.counts.categoryChanges,1);
    assert.equal(result.rows[0].shadow.score,7.1);
});
