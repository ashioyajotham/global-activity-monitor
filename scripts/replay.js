'use strict';
const fs = require('node:fs');
const { parseArgs } = require('node:util');
const { runPipeline, advanceAlerts } = require('../pipeline');

// Saved runs contain immutable situations but only the latest text for each article.
// Replay alert transitions directly from snapshots, never from future article text.
function* snapshots(path) {
    const db = require('better-sqlite3')(path, { readonly: true, fileMustExist: true });
    try {
        const list = db.prepare('SELECT data FROM evidence_snapshots WHERE run_id=? ORDER BY situation_id');
        for (const run of db.prepare('SELECT id, recorded_at, health FROM evidence_runs ORDER BY recorded_at, id').iterate()) {
            const status = JSON.parse(run.health).status;
            yield { now: run.recorded_at, successful: ['ok', 'live'].includes(status),
                snapshots: list.all(run.id).map(r => JSON.parse(r.data)) };
        }
    } finally { db.close(); }
}

function* replay(cycles, keyless = false) {
    let previous = [], state = {}, time = -Infinity;
    for (const cycle of cycles) {
        const { now, successful = true } = cycle;
        if (!Number.isFinite(Date.parse(now)) || Date.parse(now) < time) throw Error('Invalid or out-of-order cycle');
        time = Date.parse(now);
        let situations = cycle.snapshots;
        if (!situations) {
            const raw = keyless ? cycle.articles.map(a => {
                const local = { ...a };
                for (const field of ['_triage', '_route', 'embedding']) delete local[field];
                return local;
            }) : cycle.articles;
            situations = runPipeline(raw, { now, previous, history: cycle.history || {},
                countryBaselines: cycle.countryBaselines || null }).situations;
        }
        const step = advanceAlerts(situations, state, { successful, now });
        state = step.state;
        previous = situations;
        yield { now, situations, alerts: step.alerts };
    }
}

if (require.main === module) {
    const { positionals, values } = parseArgs({ allowPositionals: true, options: {
        rules: { type: 'boolean' }, snapshots: { type: 'boolean' }, summary: { type: 'boolean' },
    } });
    if (positionals.length !== 1 || (values.rules && values.snapshots))
        throw Error('Usage: npm run replay -- [--summary] [--rules cycles.json | --snapshots monitor.db | cycles.json]');
    const path = positionals[0];
    const cycles = values.snapshots ? snapshots(path) : JSON.parse(fs.readFileSync(path, 'utf8'));
    for (const step of replay(cycles, values.rules)) {
        console.log(JSON.stringify(values.summary ? { now: step.now, situations: step.situations.length,
            confirmed: step.situations.filter(s => s.evidenceState === 'confirmed').length,
            alerts: step.alerts.length } : step));
    }
}
module.exports = { replay, snapshots };
