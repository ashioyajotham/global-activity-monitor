'use strict';
// Provisional design targets on existing synthetic examples. No live accuracy claim.
const cases = require('../evaluation/cases.json');
const anchors = require('../evaluation/severity-anchors.json');
const { runPipeline } = require('../pipeline');
const { capture } = require('./archive-scan');
const { replay, evaluate } = require('./severity-review');
const at = '2026-12-01T00:00:00.000Z';
const rows = [], labels = [], unscored = [];
const seen = new Set();
for (const [rating,numbers] of Object.entries(anchors)) {
    for (const number of numbers) {
        const id = 'v1-' + String(number).padStart(3,'0');
        const example = cases.find(c => c.id === id);
        if (!example || seen.has(id)) throw Error('Invalid anchor ' + id);
        seen.add(id);
        const result = runPipeline([{ ...example.article, pubDate:at, url:'https://fixture.example/' + id }],{now:at});
        const [row] = replay([capture({ activities:result.situations, lastFetch:at, pipelineVersion:result.pipelineVersion },'local')]);
        if (!row?.basis) { unscored.push(id); continue; }
        rows.push({ ...row, id });
        labels.push({id,rating});
    }
}
console.log(JSON.stringify({unscored,...evaluate(rows,labels)},null,2));
