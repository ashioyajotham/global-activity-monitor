'use strict';
const fs = require('node:fs');
const path = require('node:path');
try {
    for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/)) {
        const match = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
        if (match && process.env[match[1]] === undefined) process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
    }
} catch (error) { if (error.code !== 'ENOENT') throw error; }
const express = require('express');
const { WebSocketServer } = require('ws');
const http = require('node:http');
const { timingSafeEqual, createHash } = require('node:crypto');
const { fetchAllNews } = require('./feeds');
const { fetchCrisisFeeds } = require('./crisis-feeds');
const { triageRawItems, getConfig: llmConfig } = require('./llm-triage');
const { THEME_GROUPS, buildGeoQuery, buildDocQuery, parseGeoResponse, parseDocResponse } = require('./discovery');
const { runPipeline, advanceAlerts, VERSION, WINDOW_MS, classify, normalizeArticle, rankNews } = require('./pipeline');
const db = require('./db');
const { geocodePlace, isEnabled: geocodingEnabled } = require('./geocoding');
const PASSWORD = process.env.AUTH_PASSWORD || '';
const USER = process.env.AUTH_USER || 'monitor';
const PORT = Number(process.env.PORT || 4000);
const HOST = process.env.HOST || '127.0.0.1';
const STALE_MS = 20 * 60000;
function same(a, b) { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); }
function authenticated(req) {
    if (!PASSWORD) return true;
    try {
        const raw = Buffer.from((req.headers.authorization || '').replace(/^Basic /, ''), 'base64').toString();
        const colon = raw.indexOf(':'); return same(raw.slice(0, colon), USER) && same(raw.slice(colon + 1), PASSWORD);
    } catch { return false; }
}
function localRequest(req) { return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress); }
function positive(value, fallback, max) { const n = Number(value); return Number.isInteger(n) && n > 0 ? Math.min(n, max) : fallback; }
async function fetchJson(url, timeout = 25000) {
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), timeout);
    try {
        const response = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'GlobalActivityMonitor/5.0' } });
        if (!response.ok) {
            const error = new Error(`HTTP ${response.status}`);
            error.status = response.status;
            throw error;
        }
        return await response.json(); // deadline covers the response body too
    } finally { clearTimeout(timer); }
}
async function fetchGdeltRequest(url, maxAttempts = 3) {
    let lastError;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
            const data = await fetchJson(url);
            return { data, attempts: attempt, responseHash: createHash('sha256').update(JSON.stringify(data)).digest('hex') };
        } catch (error) {
            lastError = error;
            if (error.status !== 429 || attempt === maxAttempts) break;
            const delay = Math.min(30000, 6000 * 2 ** (attempt - 1));
            await new Promise(resolve => setTimeout(resolve, delay));
        }
    }
    throw lastError;
}
async function fetchGdelt() {
    const events = [], sources = [], providerResponses = [];
    // Query DOC 2.0 only by default: geo-only mentions cannot establish situations in evidence-v1,
    // and skipping GEO cuts GDELT rate-limit pressure in half.
    const includeGeo = process.env.ENABLE_GDELT_GEO === '1';
    const requests = THEME_GROUPS.flatMap(theme => includeGeo ? [{ theme, kind: 'doc' }, { theme, kind: 'geo' }] : [{ theme, kind: 'doc' }]);
    for (let i = 0; i < requests.length; i++) {
        const { theme, kind } = requests[i];
        try {
            const requestUrl = kind === 'geo' ? buildGeoQuery(theme.geoQuery) : buildDocQuery(theme.docQuery);
            const response = await fetchGdeltRequest(requestUrl);
            const data = response.data;
            if (kind === 'geo' ? !Array.isArray(data.features) : !Array.isArray(data.articles)) throw new Error('Unexpected response schema');
            const parsed = kind === 'geo' ? parseGeoResponse(data, theme) : parseDocResponse(data, theme);
            events.push(...parsed); sources.push({ id: `${kind}:${theme.id}`, status: 'ok', count: parsed.length, attempts: response.attempts });
            providerResponses.push({ id: `${kind}:${theme.id}`, url: requestUrl, status: 'ok', count: parsed.length, attempts: response.attempts, responseHash: response.responseHash });
        } catch (error) {
            const status = error.status === 429 ? 'rate-limited' : error.name === 'AbortError' ? 'timeout' : 'failed';
            sources.push({ id: `${kind}:${theme.id}`, status, error: error.message });
            providerResponses.push({ id: `${kind}:${theme.id}`, url: kind === 'geo' ? buildGeoQuery(theme.geoQuery) : buildDocQuery(theme.docQuery), status, error: error.message });
        }
        if (i < requests.length - 1) await new Promise(resolve => setTimeout(resolve, 5500));
    }
    return { events, sources, providerResponses };
}
function createApp({ fetchGdeltImpl = fetchGdelt, fetchNewsImpl = fetchAllNews, fetchCrisisImpl = fetchCrisisFeeds, triageImpl = triageRawItems, now = () => new Date().toISOString() } = {}) {
    const app = express();
    app.disable('x-powered-by');
    app.use((req, res, next) => {
        if (req.path === '/api/health' || req.path === '/favicon.ico' || authenticated(req)) return next();
        res.set('WWW-Authenticate', 'Basic realm="Monitor"').status(401).send('Authentication required');
    });
    app.use(express.json({ limit: '32kb' }));
    // Explicit public allowlist: no .env, database, or source files.
    app.get('/', (_, res) => res.sendFile(path.join(__dirname, 'index.html')));
    app.get('/favicon.ico', (_, res) => res.status(204).end());
    app.use('/assets', express.static(path.join(__dirname, 'public'), { dotfiles: 'deny', index: false }));
    const reviewAccess = (req, res, next) => {
        if (!localRequest(req) && !PASSWORD) return res.status(403).json({ error: 'Review access requires localhost or authentication' });
        if (req.method !== 'GET') {
            const origin = req.headers.origin;
            if (origin && origin !== `${req.protocol}://${req.get('host')}`) return res.status(403).json({ error: 'Cross-origin review writes are disabled' });
            if (!req.is('application/json') || req.get('X-Review-Request') !== '1') return res.status(403).json({ error: 'Review request header required' });
        }
        next();
    };
    let latest = db.getState('latest', { situations: [], health: { status: 'bootstrap', sources: [] }, recordedAt: null });
    let news = [], newsHealth = { status: 'bootstrap' }, newsFetchedAt = null, fetchingNews = null, discovering = null;
    let wss = null, lastTriage = { enabled: !!llmConfig().apiKey, model: llmConfig().model };
    function envelope() {
        const timestamp = now();
        const stale = !latest.recordedAt || Date.parse(timestamp) - Date.parse(latest.recordedAt) > STALE_MS || latest.health.status === 'failed';
        const activities = latest.situations.map(s => ({
            ...s,
            evidenceState: stale || (!s.explanation?.reasons?.includes('authoritative-agency-feed') && (!s.newestEvidenceAt || Date.parse(timestamp) - Date.parse(s.newestEvidenceAt) > WINDOW_MS)) ? 'developing' : s.evidenceState,
            stale,
        })).map(s => ({ ...s, status: s.evidenceState === 'confirmed' ? s.status : 'developing' }));
        return {
            activities, count: activities.length, pipelineVersion: VERSION, classifier: lastTriage.enabled ? `hybrid:${lastTriage.model}` : 'rules',
            source: !latest.recordedAt ? 'bootstrap' : stale ? 'stale' : latest.health.status === 'ok' ? 'live' : latest.health.status,
            lastFetch: latest.recordedAt, health: { ...latest.health, stale, news: newsHealth, triage: lastTriage }
        };
    }
    function broadcast(data) { if (wss) for (const c of wss.clients) if (c.readyState === 1) c.send(JSON.stringify(data)); }
    function filteredNews() { return rankNews(news, latest.situations, now()).slice(0, 100); }
    async function refreshNews() {
        if (fetchingNews) return fetchingNews;
        fetchingNews = (async () => {
            try {
                const result = await fetchNewsImpl();
                const status = result.health.failed === 0 ? 'ok' : result.health.success ? 'partial' : 'failed';
                newsHealth = { status, ...result.health };
                if (status !== 'failed') { news = result.items; newsFetchedAt = now(); }
                broadcast({ type: 'news_update', items: filteredNews(), replace: true, health: newsHealth, lastFetch: newsFetchedAt });
            } catch (error) { newsHealth = { status: 'failed', error: error.message }; }
        })().finally(() => { fetchingNews = null; });
        return fetchingNews;
    }
    async function runDiscovery() {
        if (discovering) return discovering;
        discovering = (async () => {
            try {
                if (!newsFetchedAt || Date.parse(now()) - Date.parse(newsFetchedAt) >= 5 * 60000) await refreshNews();
                const [gdelt, crisis] = await Promise.all([
                    fetchGdeltImpl(),
                    fetchCrisisImpl().catch(err => ({ events: [], sources: [{ id: 'crisis', status: 'failed', error: err.message }] })),
                ]);
                const timestamp = now();
                const sources = [...(crisis.sources || []), ...gdelt.sources, { id: 'rss', status: newsHealth.status === 'ok' ? 'ok' : newsHealth.status, ...newsHealth }];
                const failed = sources.filter(s => !['ok'].includes(s.status)).length;
                const status = sources.every(s => ['failed', 'rate-limited', 'timeout'].includes(s.status)) ? 'failed' : failed ? 'partial' : 'ok';
                if (status === 'failed') {
                    const alerts = advanceAlerts([], db.getState('alertState', {}), { successful: false, now: timestamp });
                    db.setState('alertState', alerts.state);
                    db.storeCycle({ articles: [], situations: [], pipelineVersion: VERSION }, { status, sources }, alerts.state, [], timestamp, gdelt.providerResponses || []);
                    latest = { ...latest, health: { status, sources } }; db.setState('latest', latest);
                    broadcast({ type: 'activities_update', ...envelope() }); return envelope();
                }
                const raw = [...(crisis.events || []), ...gdelt.events, ...news];
                // Optional batched LLM structured triage (cached permanently in SQLite; fail-open to rules).
                lastTriage = await triageImpl(raw, { db, normalizeArticle, now });
                // Optional precise geocoding on relevant news articles with a specific city/region candidate.
                if (geocodingEnabled()) for (const item of raw) {
                    if (item._authoritative || item._geocoded) continue;
                    const article = normalizeArticle(item, timestamp);
                    if (classify(article).relevance !== 'relevant') continue;
                    if (!article.location || (article.location.specificity || 1) <= 1) continue;
                    const coords = await geocodePlace(article.location.name, article.location.countryName || article.location.name, article.location.country);
                    if (coords) Object.assign(item, { lat: coords.lat, lng: coords.lng, _geocoded: true });
                }
                const result = runPipeline(raw, {
                    previous: db.getState('identities', latest.situations),
                    now: timestamp,
                    history: db.getRecentMomentum(6),
                    baseline: db.getBaselineDistribution(14),
                });
                const alerts = advanceAlerts(result.situations,db.getState('alertState',{}),{ successful:status === 'ok', now:timestamp });
                const health = { status,sources };
                db.storeCycle(result,health,alerts.state,alerts.alerts,timestamp,gdelt.providerResponses || []);
                latest = { situations:result.situations, health, recordedAt:timestamp };
                broadcast({ type:'activities_update',...envelope() });
                if (alerts.alerts.length) broadcast({ type:'escalation',escalations:alerts.alerts });
                return envelope();
            } catch (error) {
                latest = { ...latest, health: { ...latest.health, status: 'failed', error: error.message } };
                db.setState('latest', latest);
                db.setState('alertState', advanceAlerts([], db.getState('alertState', {}), { successful: false }).state);
                broadcast({ type: 'activities_update', ...envelope() });
                console.error('[discovery]', error.message); return envelope();
            }
        })().finally(() => { discovering = null; });
        return discovering;
    }
    app.get('/api/activities', (_, res) => res.json(envelope()));
    app.get('/api/news', (_, res) => res.json({ news: filteredNews(), health: newsHealth, lastFetch: newsFetchedAt }));
    app.get('/api/health', (_, res) => res.json({ status: envelope().source, pipelineVersion: VERSION, uptime: process.uptime(), lastFetch: latest.recordedAt }));
    app.get('/api/stats', (_, res) => res.json(db.getStats()));
    app.get('/api/trends', (_, res) => res.json({ pipelineVersion: VERSION, trends: latest.situations.map(s => ({ id: s.id, name: s.name, points: db.getTrend(s.id, 1) })) }));
    app.get('/api/trends/:id', (req, res) => res.json({ id: req.params.id, pipelineVersion: VERSION, trend: db.getTrend(req.params.id, positive(req.query.days, 7, 30)) }));
    app.get('/api/escalations', (req, res) => res.json({ escalations: db.getAlerts(positive(req.query.limit, 50, 200)) }));
    app.get('/api/review/stats', reviewAccess, (_, res) => res.json(db.reviewStats()));
    app.get('/api/review', reviewAccess, (req, res) => res.json({ items: db.reviewQueue(positive(req.query.limit, 25, 100), Math.max(0, Number(req.query.offset) || 0), req.query.reviewed === 'true') }));
    app.get('/api/review/export', reviewAccess, (_, res) => res.json({ pipelineVersion: VERSION, items: db.exportLabels() }));
    app.post('/api/review/:id', reviewAccess, (req, res, next) => { try { res.json(db.saveLabel(req.params.id, req.body.label, req.body.revision)); } catch (error) { next(error); } });
    app.use((error, req, res, next) => { res.status(error.status || 500).json({ error: error.status ? error.message : 'Internal error' }); });
    return {
        app, runDiscovery, refreshNews, envelope, attachWebSocket(server) {
            wss = new WebSocketServer({ noServer: true });
            server.on('upgrade', (req, socket, head) => {
                const origin = req.headers.origin;
                if (req.url !== '/ws' || !authenticated(req) || (origin && origin !== `http://${req.headers.host}` && origin !== `https://${req.headers.host}`)) { socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
                wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
            });
            wss.on('connection', ws => ws.send(JSON.stringify({ type: 'init', ...envelope(), news: filteredNews() })));
        }, close() { if (wss) { for (const c of wss.clients) c.terminate(); wss.close(); } }
    };
}
async function start() {
    db.init();
    const controller = createApp(), server = http.createServer(controller.app);
    controller.attachWebSocket(server);
    server.listen(PORT, HOST, () => console.log(`Monitor ${VERSION}: http://${HOST}:${PORT}`));
    const timers = [setInterval(controller.runDiscovery, 10 * 60000), setInterval(controller.refreshNews, 5 * 60000), setInterval(() => db.cleanup(30), 24 * 60 * 60000)];
    await controller.refreshNews();
    controller.runDiscovery();
    const stop = () => { timers.forEach(clearInterval); controller.close(); server.close(() => { db.close(); process.exit(0); }); setTimeout(() => process.exit(0), 5000).unref(); };
    process.once('SIGINT', stop); process.once('SIGTERM', stop);
}
if (require.main === module) start().catch(error => { console.error(error); db.close(); process.exitCode = 1; });
module.exports = { createApp, fetchJson, fetchGdelt };
