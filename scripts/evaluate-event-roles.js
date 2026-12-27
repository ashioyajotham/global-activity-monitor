'use strict';

const { runPipeline } = require('../pipeline');
const cases = require('../evaluation/event-roles.json');
const now = '2026-12-27T05:37:34Z';

// An explicit null is a reviewed abstention. Missing labels are never negatives.
function score(rows) {
    const counts = { correctPin: 0, wrongPin: 0, missingPin: 0, unsupportedPin: 0,
        correctAbstention: 0, missingStoryRows: 0, linkedPairs: 0, separatePairs: 0,
        fragmented: 0, overmerged: 0 };
    const failures = [];
    const seen = new Set();
    function record(kind, ids, expected, actual) {
        counts[kind]++;
        if (expected !== actual) failures.push({ kind, ids, expected, actual });
    }
    const covered = [];
    for (const { id, venue, actual, story, card, reasons } of rows) {
        if (!id || seen.has(id) || ![venue, actual].every(v => v === null ||
            (typeof v === 'string' && /^[A-Z]{2,3}$/.test(v)))) throw Error('Invalid or duplicate row ' + id);
        seen.add(id);
        const kind = venue === null ? (actual ? 'unsupportedPin' : 'correctAbstention')
            : !actual ? 'missingPin' : actual === venue ? 'correctPin' : 'wrongPin';
        record(kind, [id], venue, actual);
        if (!story) continue;
        if (!card) {
            record('missingStoryRows', [id], story, null);
            failures.at(-1).reasons = reasons || [];
            continue;
        }
        for (const other of covered) {
            const linked = story === other.story;
            const sameCard = card === other.card;
            record(linked ? (sameCard ? 'linkedPairs' : 'fragmented')
                : (sameCard ? 'overmerged' : 'separatePairs'), [other.id, id], linked, sameCard);
        }
        covered.push({ id, story, card });
    }
    return { counts, failures };
}

function evaluate(fixtures = cases, run = runPipeline) {
    // Construct only raw text inputs, excluding labels, geocodes and model output.
    const raw = fixtures.map(({ title, snippet }, i) => ({
        title, snippet, url: 'https://fixture' + i + '.example/report', pubDate: now
    }));
    const { articles, situations } = run(raw, { now });
    const cards = new Map();
    for (const s of situations) {
        for (const id of s.articleIds) cards.set(id, s.storyline?.id || s.id);
    }
    return score(fixtures.map(({ id, venue, story }, i) => {
        const article = articles.find(a => a.url === raw[i].url);
        if (!article) throw Error('Missing normalized article ' + id);
        return { id, venue, story, actual: article.location?.country ?? null, card: cards.get(article.id), reasons: article.classification.reasons };
    }));
}

if (require.main === module) console.log(JSON.stringify(evaluate(), null, 2));
module.exports = { score, evaluate };
