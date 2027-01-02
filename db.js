'use strict';
const Database = require('better-sqlite3');
const path = require('node:path');
const { observation } = require('./observation');
let db;

function init(filename = process.env.DB_PATH || path.join(__dirname, 'monitor.db')) {
    db = new Database(filename);
    db.pragma('journal_mode = WAL');
    db.pragma('busy_timeout = 5000');
    db.pragma('foreign_keys = ON');
    // Additive migration: legacy tables remain intact for backward compatibility.
    db.exec(`
        CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS evidence_runs(id INTEGER PRIMARY KEY, recorded_at TEXT NOT NULL, version TEXT NOT NULL, health TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS provider_responses(run_id INTEGER NOT NULL REFERENCES evidence_runs(id), provider_id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(run_id,provider_id));
        CREATE TABLE IF NOT EXISTS evidence_articles(id TEXT PRIMARY KEY, data TEXT NOT NULL, first_seen TEXT NOT NULL, last_seen TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS evidence_snapshots(run_id INTEGER NOT NULL REFERENCES evidence_runs(id), situation_id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(run_id,situation_id));
        CREATE TABLE IF NOT EXISTS evidence_links(run_id INTEGER NOT NULL, situation_id TEXT NOT NULL, article_id TEXT NOT NULL, PRIMARY KEY(run_id,situation_id,article_id));
        CREATE TABLE IF NOT EXISTS evidence_alerts(id TEXT PRIMARY KEY, data TEXT NOT NULL, recorded_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS evidence_state(key TEXT PRIMARY KEY, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS geocode_cache(query TEXT PRIMARY KEY, lat REAL, lng REAL, formatted_address TEXT, found INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')));
        CREATE TABLE IF NOT EXISTS llm_triage_cache(article_id TEXT NOT NULL, model TEXT NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(article_id, model));
        CREATE TABLE IF NOT EXISTS article_embeddings(article_id TEXT NOT NULL, model TEXT NOT NULL, dim INTEGER NOT NULL, vector BLOB NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(article_id, model));
        CREATE INDEX IF NOT EXISTS evidence_run_time ON evidence_runs(recorded_at);
        CREATE INDEX IF NOT EXISTS evidence_snapshot_id ON evidence_snapshots(situation_id);
        CREATE TABLE IF NOT EXISTS history_segments(
            id INTEGER PRIMARY KEY, incident TEXT NOT NULL, story TEXT, version TEXT NOT NULL,
            first_at TEXT NOT NULL, last_at TEXT NOT NULL, samples INTEGER NOT NULL, data TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS history_incident ON history_segments(incident,id);
        CREATE INDEX IF NOT EXISTS history_story ON history_segments(story,last_at);
        CREATE INDEX IF NOT EXISTS history_time ON history_segments(last_at);
        INSERT OR IGNORE INTO schema_migrations VALUES(7, datetime('now'));
        INSERT OR IGNORE INTO schema_migrations VALUES(6, datetime('now'));
    `);
    return db;
}

function getState(key, fallback = null) {
    const row = db.prepare('SELECT data FROM evidence_state WHERE key=?').get(key);
    return row ? JSON.parse(row.data) : fallback;
}

function setState(key, value) {
    db.prepare('INSERT INTO evidence_state VALUES(?,?) ON CONFLICT(key) DO UPDATE SET data=excluded.data').run(key, JSON.stringify(value));
}

// Independent of raw snapshot pruning. Only adjacent identical observations
// may share a segment. Missing scans and episode/lead changes break continuity.
function recordHistory(situations, version, now, runId) {
    const prior = db.prepare('SELECT recorded_at FROM evidence_runs WHERE id < ? ORDER BY id DESC LIMIT 1').get(runId);
    const gap = Date.parse(now) - Date.parse(prior?.recorded_at);
    const last = db.prepare('SELECT * FROM history_segments WHERE incident=? ORDER BY id DESC LIMIT 1');
    const extend = db.prepare('UPDATE history_segments SET last_at=?,samples=samples+1 WHERE id=?');
    const add = db.prepare('INSERT INTO history_segments(incident,story,version,first_at,last_at,samples,data) VALUES(?,?,?,?,?,1,?)');
    for (const s of situations) {
        const row = observation(s);
        const data = JSON.stringify(row);
        const old = last.get(s.id);
        if (old && old.version === version && old.data === data && gap > 0 && gap <= 30*60000 &&
            old.last_at === prior.recorded_at && old.first_at.slice(0,10) === now.slice(0,10)) {
            extend.run(now,old.id);
        } else add.run(s.id,row.story,version,now,now,data);
    }
}

function historyFor(id, story = false) {
    const column = story ? 'story' : 'incident';
    return db.prepare(`SELECT * FROM history_segments WHERE ${column}=? ORDER BY first_at,id`).all(id)
        .map(({version,first_at,last_at,samples,data}) => ({version,first_at,last_at,samples,...JSON.parse(data)}));
}

function storeCycle({ articles, situations, pipelineVersion }, health, alertState, alerts, now, providerResponses = []) {
    return db.transaction(() => {
        const run = db.prepare('INSERT INTO evidence_runs(recorded_at,version,health) VALUES(?,?,?)').run(now, pipelineVersion, JSON.stringify(health));
        const runId = Number(run.lastInsertRowid);
        recordHistory(situations, pipelineVersion, now, runId);
        const providerInsert = db.prepare('INSERT INTO provider_responses(run_id,provider_id,data) VALUES(?,?,?)');
        for (const response of providerResponses) providerInsert.run(runId, response.id, JSON.stringify(response));
        const articleInsert = db.prepare('INSERT INTO evidence_articles VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,last_seen=excluded.last_seen');
        for (const a of articles) articleInsert.run(a.id, JSON.stringify(a), now, now);
        const snap = db.prepare('INSERT INTO evidence_snapshots VALUES(?,?,?)');
        const link = db.prepare('INSERT INTO evidence_links VALUES(?,?,?)');
        for (const s of situations) {
            snap.run(runId, s.id, JSON.stringify(s));
            for (const id of s.articleIds) link.run(runId, s.id, id);
        }
        for (const a of alerts) db.prepare('INSERT OR IGNORE INTO evidence_alerts VALUES(?,?,?)').run(a.id, JSON.stringify(a), now);
        const identities = getState('identities', []).filter(s => Date.parse(now) - Date.parse(s.lastChecked) < 30 * 86400000 && !situations.some(n => n.id === s.id));
        setState('identities', [...identities, ...situations]);
        setState('alertState', alertState);
        setState('latest', { situations, health, recordedAt: now, pipelineVersion, runId });
        return runId;
    })();
}

function getTrend(id, days = 7, now = new Date().toISOString()) {
    return db.prepare(`SELECT s.data,r.recorded_at FROM evidence_snapshots s JOIN evidence_runs r ON r.id=s.run_id
        WHERE s.situation_id=? AND julianday(r.recorded_at)>=julianday(?,?) ORDER BY r.id`).all(id, now, `-${days} days`).map(r => {
        const s = JSON.parse(r.data);
        return { score: s.score, rankScore: s.rankScore ?? s.score, evidenceState: s.evidenceState, sourceDiversity: s.sourceDiversity ?? 1, status: s.status, recorded_at: r.recorded_at, pipelineVersion: s.pipelineVersion };
    });
}

function getRecentMomentum(hours = 3, now = new Date().toISOString()) {
    const rows = db.prepare(`SELECT s.situation_id, s.data, r.recorded_at FROM evidence_snapshots s JOIN evidence_runs r ON r.id=s.run_id
        WHERE julianday(r.recorded_at)>=julianday(?,?) ORDER BY r.id`).all(now, `-${hours} hours`);
    const map = {};
    for (const r of rows) {
        const s = JSON.parse(r.data);
        const cur = map[r.situation_id];
        const div = Number(s.sourceDiversity) || 0;
        const sc = Number(s.score) || 0;
        if (!cur) {
            map[r.situation_id] = { minDiversity: div, minScore: sc, firstSeenAt: r.recorded_at, snapshots: 1 };
        } else {
            cur.minDiversity = Math.min(cur.minDiversity, div);
            cur.minScore = Math.min(cur.minScore, sc);
            cur.snapshots++;
        }
    }
    return map;
}

function getAlerts(limit = 50) {
    return db.prepare('SELECT data FROM evidence_alerts ORDER BY recorded_at DESC LIMIT ?').all(limit).map(r => JSON.parse(r.data));
}

function getCachedGeocode(query) {
    const r = db.prepare('SELECT * FROM geocode_cache WHERE query=?').get(query);
    return r ? { lat: r.lat, lng: r.lng, formattedAddress: r.formatted_address, found: !!r.found } : undefined;
}

function setCachedGeocode(query, result) {
    db.prepare('INSERT INTO geocode_cache(query,lat,lng,formatted_address,found) VALUES(?,?,?,?,?) ON CONFLICT(query) DO UPDATE SET lat=excluded.lat,lng=excluded.lng,formatted_address=excluded.formatted_address,found=excluded.found')
        .run(query, result?.lat ?? null, result?.lng ?? null, result?.formattedAddress ?? null, result ? 1 : 0);
}

function getCachedTriage(articleId, model) {
    const r = db.prepare('SELECT data FROM llm_triage_cache WHERE article_id=? AND model=?').get(articleId, model);
    return r ? JSON.parse(r.data) : null;
}

function setCachedTriage(articleId, model, data, now = new Date().toISOString()) {
    db.prepare('INSERT INTO llm_triage_cache(article_id,model,data,created_at) VALUES(?,?,?,?) ON CONFLICT(article_id,model) DO UPDATE SET data=excluded.data,created_at=excluded.created_at')
        .run(articleId, model, JSON.stringify(data), now);
}

function getCachedEmbedding(articleId, model) {
    const r = db.prepare('SELECT vector FROM article_embeddings WHERE article_id=? AND model=?').get(articleId, model);
    return r ? r.vector : null;
}

function setCachedEmbedding(articleId, model, dim, vectorBlob, now = new Date().toISOString()) {
    db.prepare('INSERT INTO article_embeddings(article_id,model,dim,vector,created_at) VALUES(?,?,?,?,?) ON CONFLICT(article_id,model) DO UPDATE SET dim=excluded.dim,vector=excluded.vector,created_at=excluded.created_at')
        .run(articleId, model, dim, vectorBlob, now);
}

/**
 * Computes empirical 6-hour baseline arrival rate (lambda_c) per country over the trailing 30 days,
 * smoothed with a shrinkage prior so cold-start databases never divide by zero or false-alarm.
 */
function getCountryBaselines(now = new Date().toISOString(), days = 30) {
    const runRows = db.prepare(`SELECT recorded_at FROM evidence_runs WHERE julianday(recorded_at)>=julianday(?,?)`).all(now, `-${days} days`);
    const activeRunBuckets = new Set();
    for (const r of runRows) {
        const ms = Date.parse(r.recorded_at);
        if (Number.isFinite(ms)) activeRunBuckets.add(Math.floor(ms / 21600000));
    }
    const rows = db.prepare(`SELECT data, first_seen FROM evidence_articles WHERE julianday(last_seen)>=julianday(?,?)`).all(now, `-${days} days`);
    if (!rows.length) return {};
    const bucketOriginsByCountry = {};

    for (const r of rows) {
        const a = JSON.parse(r.data);
        if (a.geoOnly || a.classification?.relevance !== 'relevant') continue;
        const cc = a.location?.country;
        if (!cc || cc === 'OC') continue;
        const seenMs = Date.parse(a.publishedAt || r.first_seen);
        const bucket = Number.isFinite(seenMs) ? Math.floor(seenMs / 21600000) : 0;
        activeRunBuckets.add(bucket);
        if (!bucketOriginsByCountry[cc]) bucketOriginsByCountry[cc] = new Set();
        bucketOriginsByCountry[cc].add(`${bucket}:${a.origin || a.storyId || a.id}`);
    }

    // Measure actual observed 6h windows (not offline laptop-sleep wall-clock span!)
    const observedBuckets6h = Math.max(2, activeRunBuckets.size);
    const empiricalWeight = observedBuckets6h / (observedBuckets6h + 12);
    const prior6h = 1.25;

    const baselines = { _defaultPrior: Number(((1 - empiricalWeight) * prior6h).toFixed(3)) };
    for (const [cc, pairSet] of Object.entries(bucketOriginsByCountry)) {
        const empirical6h = pairSet.size / observedBuckets6h;
        baselines[cc] = Number((empiricalWeight * empirical6h + (1 - empiricalWeight) * prior6h).toFixed(3));
    }
    return baselines;
}

function getStats() {
    return {
        runs: db.prepare('SELECT count(*) n FROM evidence_runs').get().n,
        snapshots: db.prepare('SELECT count(*) n FROM evidence_snapshots').get().n,
        articles: db.prepare('SELECT count(*) n FROM evidence_articles').get().n,
        providerResponses: db.prepare('SELECT count(*) n FROM provider_responses').get().n,
        triaged: db.prepare('SELECT count(*) n FROM llm_triage_cache').get().n,
        embedded: db.prepare('SELECT count(*) n FROM article_embeddings').get().n,
        geocoded: db.prepare('SELECT count(*) n FROM geocode_cache').get().n,
        escalations: db.prepare('SELECT count(*) n FROM evidence_alerts').get().n,
        schemaVersion: 7,
    };
}

function cleanup(days = 30, now = new Date().toISOString()) {
    db.transaction(() => {
        db.prepare("DELETE FROM history_segments WHERE last_at < ?").run(new Date(Date.parse(now) - 365 * 86400000).toISOString());
        const cutoffClause = `SELECT id FROM evidence_runs WHERE julianday(recorded_at)<julianday(?,?)`;
        db.prepare(`DELETE FROM provider_responses WHERE run_id IN (${cutoffClause})`).run(now, `-${days} days`);
        db.prepare(`DELETE FROM evidence_links WHERE run_id IN (${cutoffClause})`).run(now, `-${days} days`);
        db.prepare(`DELETE FROM evidence_snapshots WHERE run_id IN (${cutoffClause})`).run(now, `-${days} days`);
        db.prepare(`DELETE FROM evidence_runs WHERE julianday(recorded_at)<julianday(?,?)`).run(now, `-${days} days`);
        db.prepare(`DELETE FROM evidence_articles WHERE julianday(last_seen)<julianday(?,?) AND id NOT IN (SELECT article_id FROM evidence_links)`).run(now, `-${days} days`);
    })();
}

function close() { if (db) { db.close(); db = null; } }

module.exports = {
    init, close, historyFor, getState, setState, storeCycle, getTrend, getRecentMomentum, getCountryBaselines,
    getAlerts, getCachedGeocode, setCachedGeocode, getCachedTriage, setCachedTriage,
    getCachedEmbedding, setCachedEmbedding, getStats, cleanup,
};
