'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const db = require('../db');
const { runPipeline } = require('../pipeline');
const { capture } = require('../scripts/archive-scan');
const { replay, blind, evaluate, reviewers } = require('../scripts/severity-review');
const { exportHistory } = require('../scripts/export-history');

const start = '2026-12-01T00:00:00.000Z';
const at = minutes => new Date(Date.parse(start) + minutes * 60000).toISOString();
const result = runPipeline(['one','two'].map(host => ({
    title:'Kenya flooding triggers mass evacuation across the region',
    url:'https://' + host + '.example/news', pubDate:start,
})), {now:start});
const s = result.situations[0];
const record = (minute,situations) => db.storeCycle({...result,situations},{status:'ok'},{},[],at(minute));

test('score basis identifies an eligible maximum, preserving ties', () => {
    const driver = s.topArticles.find(a => a.id === s.scoreBasis.id);
    assert.equal(driver.classification.score,s.score);
    assert.equal(s.scoreBasis.ties,2);
    const review = runPipeline([{title:'US reviews military action against Cuba', pubDate:start,
        url:'https://one.example/review'}],{now:start}).situations[0];
    assert.equal(review.score,2.8);
    assert.equal(review.topArticles[0].classification.engine,'rules');
});

test('history survives restarts, records gaps and lead changes, then expires independently', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(),'gam-history-'));
    const file = path.join(dir,'history.db');
    t.after(()=>{ db.close(); fs.rmSync(dir,{recursive:true,force:true}); });
    db.init(file);
    const member = (id,leadId) => ({...s,id,storyline:{id:'episode',key:'pair',leadId}});
    record(0,[member('a','a')]);
    record(10,[member('a','a')]);
    record(20,[]);
    record(30,[member('a','a')]);
    record(40,[member('a','b'),member('b','b')]);
    record(90,[member('a','b')]);
    db.close();
    db.init(file);
    db.cleanup(30,at(31*1440));
    assert.equal(db.getStats().snapshots,0);
    assert.deepEqual(db.historyFor('a').map(r=>r.samples),[2,1,1,1]);
    assert.deepEqual(db.historyFor('episode',true).filter(r=>r.lead).map(r=>r.incident),['a','a','b']);
    let output = '';
    exportHistory(file,chunk=>{output+=chunk;});
    assert.equal(replay(JSON.parse(output)).length,5);
    assert.equal(JSON.parse(output)[0].observations[0].through,at(10));
    db.cleanup(30,at(367*1440));
    assert.deepEqual(db.historyFor('a'),[]);
});

test('sampling keeps channels separate, omits private payloads and refuses incomplete scans', () => {
    const data = {activities:[{...s,embedding:'private'}],lastFetch:start,pipelineVersion:'v2',health:{note:'private'}};
    const scan = capture(data,'live');
    assert.throws(()=>capture({...data,health:{preliminary:true}},'live'));
    assert.throws(()=>capture({...data,source:'stale'},'live'));
    assert.doesNotMatch(JSON.stringify(scan),/private|https:|snippet|triageCache/);
    assert.equal(replay([scan,scan,capture(data,'pages')]).length,2);
});

test('blind review counts scored cases once and never fills missing human labels', () => {
    const scan = capture({activities:[s],lastFetch:start,pipelineVersion:'v2'},'live');
    const rows = replay([scan,{...scan,at:at(10)}]);
    const labels = blind(rows);
    assert.equal(labels.length,1);
    assert.doesNotMatch(JSON.stringify(labels),/"score"|"engine"|"category"/);
    assert.equal(evaluate(rows,labels).agreement,null);
    assert.equal(reviewers(rows,labels,labels).agreement,null);
    labels[0].rating = 'critical';
    assert.equal(reviewers(rows,labels,[{...labels[0],rating:'monitoring'}]).agreement,0);
    assert.equal(evaluate(rows,labels).rated,1);
    assert.equal(evaluate(rows,labels).agreement,Number(s.score>=7.5));
    assert.throws(()=>evaluate(rows,labels.concat(labels)));
    assert.throws(()=>evaluate(rows,[{id:'missing',rating:'critical'}]));
});
