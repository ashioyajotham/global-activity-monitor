'use strict';

const { replay } = require('./link-claims');
const fixtures = require('../evaluation/incident-links.json');

function evaluate(rows = fixtures) {
    const now = '2026-12-27T06:30:00Z';
    const articles = rows.map(([key,,,title]) => ({ title, publishedAt: now, url: 'https://' + key + '.example/story' }));
    const [scan] = replay([{ now, articles }]);
    const missing = [], failures = [];
    const pairs = () => ({ linked: 0, separate: 0, fragmented: 0, overmerged: 0 });
    const incident = pairs(), story = pairs();
    const matches = rows.map(([key], i) => {
        const claims = scan.claims.filter(c => c.sourceUrl === articles[i].url);
        const found = scan.incidents.filter(s => claims.some(c => s.claimIds.includes(c.claimId)));
        if (found.length === 1) return found[0];
        missing.push(key);
        return null;
    });
    for (let i = 0; i < rows.length; i++) {
        for (let j = 0; j < i; j++) {
            if (!matches[i] || !matches[j]) continue;
            for (const [counts, col, field] of [[incident, 1, 'id'], [story, 2, 'storyId']]) {
                const expected = rows[i][col] === rows[j][col];
                const linked = matches[i][field] === matches[j][field];
                counts[expected ? linked ? 'linked' : 'fragmented' : linked ? 'overmerged' : 'separate']++;
                if (expected !== linked) failures.push({ field, pair: [rows[j][0], rows[i][0]], expected });
            }
        }
    }
    return { reports: rows.length, missing, incident, story, failures };
}

if (require.main === module) console.log(JSON.stringify(evaluate(), null, 2));
module.exports = { evaluate };
