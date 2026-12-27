'use strict';

const { compare } = require('./claim-shadow');
const { assess } = require('./score-claims');

for (const suite of ['cases', 'events']) {
    const rows = require('../evaluation/' + suite + '.json');
    const predictions = compare(rows.map(({ article }) => article)).map(r => assess(r.claim));
    const misses = rows.filter(({ expected }, i) => predictions[i].category !== expected.category);
    console.log({ suite, reports: rows.length, abstentions: predictions.filter(p => p.score === null).length,
        categoryMatches: rows.length - misses.length, misses: misses.map(r => r.id) });
    if (misses.length) process.exitCode = 1;
}
