'use strict';

const { compare } = require('./claim-shadow');
const { assess } = require('./score-claims');

// Read both tables in one snapshot. Article rows are overwritten on later
// scans, so last_seen cannot reconstruct arbitrary historical runs.
function latest(path) {
    const db = new (require('better-sqlite3'))(path, { readonly: true, fileMustExist: true });
    try {
        return db.transaction(() => {
            const run = db.prepare('SELECT id, recorded_at, version FROM evidence_runs ORDER BY id DESC LIMIT 1').get();
            if (!run) throw Error('No saved scan');
            const articles = db.prepare('SELECT data FROM evidence_articles WHERE last_seen=? ORDER BY id')
                .all(run.recorded_at).map(row => JSON.parse(row.data));
            return { run, articles };
        })();
    } finally { db.close(); }
}

function evaluate(articles, labels = {}) {
    const counts = { excluded: 0, both: 0, neither: 0, servingOnly: 0, shadowOnly: 0,
        categoryChanges: 0, pairedScores: 0, largeChanges: 0 };
    const errors = { reviewed: 0, servingMisses: 0, shadowMisses: 0, servingFalsePositives: 0, shadowFalsePositives: 0 };
    const rows = [];
    let absolute = 0;
    for (const a of articles) {
        const old = a.classification;
        if (a.geoOnly || a.authoritative || a.structured || old.engine === 'agency') {
            counts.excluded++;
            continue;
        }
        const [report] = compare([{ title: a.title, snippet: a.snippet, url: a.url, publishedAt: a.publishedAt }]);
        const claims = report.claims.map(c => ({ action: c.action, ...assess(c), spans: c.evidence.map(({ field, source, start, end }) => ({ field, source, start, end })) }));
        const best = claims.filter(c => c.score !== null).sort((x,y) => y.score - x.score)[0];
        const serving = old.relevance === 'relevant';
        const bucket = serving ? (best ? 'both' : 'servingOnly') : (best ? 'shadowOnly' : 'neither');
        counts[bucket]++;
        const changed = bucket === 'both' && best.category !== old.category;
        if (changed) counts.categoryChanges++;
        let delta = null;
        if (bucket === 'both' && Number.isFinite(old.score)) {
            delta = Number((best.score - old.score).toFixed(2));
            counts.pairedScores++;
            absolute += Math.abs(delta);
            if (Math.abs(delta) >= 2) counts.largeChanges++;
        }
        const expected = labels[a.id];
        if (typeof expected === 'boolean') {
            errors.reviewed++;
            if (expected && !serving) errors.servingMisses++;
            if (expected && !best) errors.shadowMisses++;
            if (!expected && serving) errors.servingFalsePositives++;
            if (!expected && best) errors.shadowFalsePositives++;
        }
        rows.push({ id: a.id, bucket, changed, delta, engine: old.engine, relevance: old.relevance,
            category: old.category, score: old.score, shadow: best ?? null, claims });
    }
    return { counts, meanAbsoluteDelta: counts.pairedScores ? Number((absolute/counts.pairedScores).toFixed(2)) : null,
        errors: errors.reviewed ? errors : null, rows };
}

if (require.main === module) {
    const [, , path, labelPath] = process.argv;
    const { run, articles } = latest(path || process.env.DB_PATH || 'monitor.db');
    const labels = labelPath ? JSON.parse(require('node:fs').readFileSync(labelPath, 'utf8')) : {};
    if (!labels || typeof labels !== 'object' || Array.isArray(labels) ||
        Object.values(labels).some(v => typeof v !== 'boolean')) throw Error('Expected article ID to boolean labels');
    console.log(JSON.stringify({ run, ...evaluate(articles, labels) }, null, 2));
}
module.exports = { evaluate, latest };
