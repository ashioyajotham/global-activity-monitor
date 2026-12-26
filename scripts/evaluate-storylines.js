'use strict';

const { attachStorylines } = require('../storylines');
const fixtures = require('../evaluation/storylines.json');

// Evaluate only the presentation layer with supplied incident labels and locations.
function evaluate(rows = fixtures) {
    const now = '2026-12-27T00:00:00Z';
    const items = rows.map(([, type, code, region, headline], i) => ({
        id: String(i), type, region, headline, locationKey: code && code + ':' + region,
        newestEvidenceAt: now, lastChecked: now, evidenceState: 'developing', score: 3,
    }));
    attachStorylines(items, [], now);
    const groups = items.map(s => s.storyline?.id || s.id);
    const counts = { linked: 0, separate: 0, overmerged: 0, fragmented: 0 };
    const failures = [];
    for (let i = 0; i < rows.length; i++) {
        for (let j = 0; j < i; j++) {
            const expected = rows[i][0] === rows[j][0], actual = groups[i] === groups[j];
            if (expected !== actual) failures.push([rows[i][3], rows[j][3], rows[i][4], rows[j][4]]);
            counts[expected ? (actual ? 'linked' : 'fragmented') : (actual ? 'overmerged' : 'separate')]++;
        }
    }
    const rate = (x, y) => x + y ? x / (x + y) : null;
    return { incidents: items.length, cards: new Set(groups).size, ...counts,
        precision: rate(counts.linked, counts.overmerged), recall: rate(counts.linked, counts.fragmented), failures };
}

if (require.main === module) console.log(JSON.stringify(evaluate(), null, 2));
module.exports = { evaluate };
