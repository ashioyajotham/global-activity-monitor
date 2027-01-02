'use strict';
const fs = require('node:fs');
const path = require('node:path');

try {
    for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const match = trimmed.match(/^([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$/);
        if (!match || process.env[match[1]] !== undefined) continue;
        let val = match[2].trim();
        if (/^(['"]).*\1$/.test(val)) val = val.slice(1, -1);
        else val = val.replace(/\s+#.*$/, '').trim();
        process.env[match[1]] = val;
    }
} catch (error) { if (error.code !== 'ENOENT') throw error; }

const express = require('express');
const { WebSocketServer } = require('ws');
const http = require('node:http');
const { timingSafeEqual, createHash } = require('node:crypto');
const { fetchAllNews } = require('./feeds');
const { fetchCrisisFeeds } = require('./crisis-feeds');
const { triageRawItems, getConfig: llmConfig } = require('./llm-triage');
const { embedArticles } = require('./embeddings');
const { THEME_GROUPS, buildGeoQuery, buildDocQuery, parseGeoResponse, parseDocResponse } = require('./discovery');
const { NEWS_RIVER_WINDOW_MS, advanceAlerts, VERSION, WINDOW_MS, classify, normalizeArticle } = require('./pipeline');
const { createRunner } = require('./scan-worker');
const { monitorEventLoopDelay } = require('node:perf_hooks');
const db = require('./db');
const { geocodePlace, isEnabled: geocodingEnabled } = require('./geocoding');
const { createAdsbClient, parsePointsParam } = require('./adsb');
const { dispatchOfflineAlerts, renderAlertsAtomXml, describeConfiguredChannels, getNotifierConfig } = require('./notifier');

const PASSWORD = process.env.AUTH_PASSWORD || '';
const USER = process.env.AUTH_USER || 'monitor';
const PORT = Number(process.env.PORT || 4000);
const HOST = process.env.HOST || '127.0.0.1';
const STALE_MS = 20 * 60000;

function getAllowedOrigins() {
    return (process.env.CORS_ORIGINS || '')
        .split(',')
        .map(s => s.trim().replace(/\/+$/, ''))
        .filter(Boolean);
}

function same(a, b) {
    const x = Buffer.from(a), y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
}

function authenticated(req) {
    if (!PASSWORD) return true;
    const header = req.headers.authorization || '';
    if (!/^Basic\s+/i.test(header)) return false;
    try {
        const raw = Buffer.from(header.replace(/^Basic\s+/i, ''), 'base64').toString();
        const colon = raw.indexOf(':');
        if (colon === -1) return false;
        return same(raw.slice(0, colon), USER) && same(raw.slice(colon + 1), PASSWORD);
    } catch { return false; }
}

function positive(value, fallback, max) {
    const n = Number(value);
    return Number.isInteger(n) && n > 0 ? Math.min(n, max) : fallback;
}

function describeFetchError(error) {
    const causeCode = error?.cause?.code;
    const causeMsg = error?.cause?.message;
    if (causeCode) return `${error.message} (${causeCode})`;
    if (causeMsg && causeMsg !== error.message) return `${error.message} (${causeMsg})`;
    return error?.message || 'fetch failed';
}

function isHardNetworkFailure(error) {
    const code = error?.cause?.code || error?.code || '';
    return ['ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'SELF_SIGNED_CERT_IN_CHAIN', 'CERT_HAS_EXPIRED'].includes(code);
}

async function fetchJson(url, timeout = 25000) {
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), timeout);
    try {
        const response = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'GlobalActivityMonitor/5.3' } });
        if (!response.ok) {
            const error = new Error(`HTTP ${response.status}`);
            error.status = response.status;
            throw error;
        }
        return await response.json();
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
    const includeGeo = process.env.ENABLE_GDELT_GEO === '1';
    const requests = THEME_GROUPS.flatMap(theme => includeGeo ? [{ theme, kind: 'doc' }, { theme, kind: 'geo' }] : [{ theme, kind: 'doc' }]);
    let abortRemaining = false;
    let abortReason = '';

    for (let i = 0; i < requests.length; i++) {
        const { theme, kind } = requests[i];
        const requestUrl = kind === 'geo' ? buildGeoQuery(theme.geoQuery) : buildDocQuery(theme.docQuery);
        if (abortRemaining) {
            sources.push({ id: `${kind}:${theme.id}`, status: 'failed', error: abortReason });
            providerResponses.push({ id: `${kind}:${theme.id}`, url: requestUrl, status: 'failed', error: abortReason });
            continue;
        }
        try {
            const response = await fetchGdeltRequest(requestUrl);
            const data = response.data;
            if (kind === 'geo' ? !Array.isArray(data.features) : !Array.isArray(data.articles)) throw new Error('Unexpected response schema');
            const parsed = kind === 'geo' ? parseGeoResponse(data, theme) : parseDocResponse(data, theme);
            events.push(...parsed);
            sources.push({ id: `${kind}:${theme.id}`, status: 'ok', count: parsed.length, attempts: response.attempts });
            providerResponses.push({ id: `${kind}:${theme.id}`, url: requestUrl, status: 'ok', count: parsed.length, attempts: response.attempts, responseHash: response.responseHash });
        } catch (error) {
            const errDesc = describeFetchError(error);
            const status = error.status === 429 ? 'rate-limited' : error.name === 'AbortError' ? 'timeout' : 'failed';
            sources.push({ id: `${kind}:${theme.id}`, status, error: errDesc });
            providerResponses.push({ id: `${kind}:${theme.id}`, url: requestUrl, status, error: errDesc });
            if (isHardNetworkFailure(error)) {
                abortRemaining = true;
                abortReason = errDesc;
                continue;
            }
        }
        if (i < requests.length - 1) await new Promise(resolve => setTimeout(resolve, 5500));
    }
    return { events, sources, providerResponses };
}

function summarizeProviders(sources) {
    const byFamily = { rss: { ok: 0, total: 0 }, crisis: { ok: 0, total: 0 }, gdelt: { ok: 0, total: 0 } };
    for (const s of sources || []) {
        const fam = s.id === 'rss' ? 'rss' : s.id?.startsWith('crisis:') ? 'crisis' : 'gdelt';
        if (fam === 'rss' && Number.isFinite(s.success) && Number.isFinite(s.failed)) {
            byFamily.rss.ok += s.success;
            byFamily.rss.total += s.success + s.failed;
        } else {
            byFamily[fam].total++;
            if (s.status === 'ok') byFamily[fam].ok++;
        }
    }
    return byFamily;
}

function createApp({ fetchGdeltImpl = fetchGdelt, fetchNewsImpl = fetchAllNews, fetchCrisisImpl = fetchCrisisFeeds, triageImpl = triageRawItems, embedImpl = embedArticles, adsbImpl = null, notifyImpl = dispatchOfflineAlerts, now = () => new Date().toISOString() } = {}) {
    const app = express();
    app.disable('x-powered-by');
    const adsbClient = adsbImpl || createAdsbClient({ now: () => Date.parse(now()) || Date.now() });

    // Configurable CORS for Option B hosted backend (e.g. CORS_ORIGINS=https://ashioyajotham.github.io)
    app.use((req, res, next) => {
        const origin = (req.headers.origin || '').replace(/\/+$/, '');
        const allowed = getAllowedOrigins();
        if (origin && (allowed.includes('*') || allowed.includes(origin))) {
            res.set('Access-Control-Allow-Origin', origin);
            res.set('Vary', 'Origin');
            res.set('Access-Control-Allow-Methods', 'GET, OPTIONS');
            res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
            if (req.method === 'OPTIONS') return res.status(204).end();
        }
        next();
    });

    app.use((req, res, next) => {
        if (req.path === '/api/health' || req.path === '/favicon.ico' || authenticated(req)) return next();
        res.set('WWW-Authenticate', 'Basic realm="Monitor"').status(401).send('Authentication required');
    });
    app.use(express.json({ limit: '32kb' }));

    // Explicit public allowlist: no .env, database, or backend source files.
    app.get('/', (_, res) => res.sendFile(path.join(__dirname, 'index.html')));
    for (const file of ['LICENSE', 'NOTICE']) {
        app.get('/' + file, (_, res) => res.type('text/plain').sendFile(path.join(__dirname, file)));
    }
    app.get('/favicon.ico', (_, res) => res.type('image/x-icon').sendFile(path.join(__dirname, 'public', 'favicon.ico')));
    app.get('/favicon.svg', (_, res) => res.type('image/svg+xml').sendFile(path.join(__dirname, 'public', 'favicon.svg')));
    app.get('/favicon-32x32.png', (_, res) => res.type('image/png').sendFile(path.join(__dirname, 'public', 'favicon-32x32.png')));
    app.get('/apple-touch-icon.png', (_, res) => res.type('image/png').sendFile(path.join(__dirname, 'public', 'apple-touch-icon.png')));
    app.use('/assets', express.static(path.join(__dirname, 'public'), { dotfiles: 'deny', index: false }));

    const cacheSince = db.getState('cacheSince') || now();
    db.setState('cacheSince', cacheSince);
    let latest = db.getState('latest', { situations: [], health: { status: 'bootstrap', sources: [] }, recordedAt: null });
    let news = [], newsHealth = { status: 'bootstrap' }, newsFetchedAt = null, fetchingNews = null, discovering = null;
    let wss = null;

    function scanStatus(timestamp) {
        const stale = !latest.recordedAt || Date.parse(timestamp) - Date.parse(latest.recordedAt) > STALE_MS || latest.health.status === 'failed';
        const source = !latest.recordedAt ? 'bootstrap' : stale ? 'stale' : latest.health.status === 'ok' ? 'live' : latest.health.status;
        return { stale, source };
    }

    function envelope() {
        const timestamp = now();
        const { stale, source } = scanStatus(timestamp);
        const activities = latest.situations.map(s => ({
            ...s,
            evidenceState: stale || (!s.explanation?.reasons?.includes('authoritative-agency-feed') && (!s.newestEvidenceAt || Date.parse(timestamp) - Date.parse(s.newestEvidenceAt) > WINDOW_MS)) ? 'developing' : s.evidenceState,
            stale,
        })).map(s => ({ ...s, status: s.evidenceState === 'confirmed' ? s.status : 'developing' }));

        const providers = summarizeProviders(latest.health?.sources);
        const lastTriage = latest.health?.triage || { enabled: false };
        const effectiveNewsHealth = newsHealth.feedDetails ? newsHealth : (latest.health?.news || newsHealth);
        return {
            activities,
            count: activities.length,
            pipelineVersion: VERSION,
            classifier: lastTriage.enabled ? `hybrid:${lastTriage.model}` : 'rules',
            source,
            lastFetch: latest.recordedAt,
            health: { ...latest.health, cacheSince, stale, providers, news: effectiveNewsHealth, triage: lastTriage, offlineAlerts: describeConfiguredChannels() },
        };
    }

    function broadcast(data) {
        if (wss) for (const c of wss.clients) if (c.readyState === 1) c.send(JSON.stringify(data));
    }

    const runner = createRunner();
    const lag = monitorEventLoopDelay({ resolution: 20 });
    lag.enable();
    let ranked = [], revision = 0, scanMs = null;

    function filteredNews() {
        const timestamp = Date.parse(now());
        return ranked.filter(item => timestamp - Date.parse(item.pubDate) <= NEWS_RIVER_WINDOW_MS);
    }

    async function publishNews() {
        const ticket = ++revision;
        const items = news, situations = latest.situations, timestamp = now();
        const cfg = llmConfig();
        const hits = new Map();
        try {
            if (cfg.apiKey) {
                const keys = await runner.run('keys', items, timestamp);
                if (ticket !== revision) return;
                for (const key of keys) {
                    const hit = db.getCachedTriage(key, cfg.model);
                    if (hit) hits.set(key, hit);
                }
            }
            const result = await runner.run('rank', items, situations, timestamp, hits);
            if (ticket !== revision) return;
            ranked = result;
            broadcast({ type: 'news_update', items: filteredNews(), replace: true, health: newsHealth, lastFetch: newsFetchedAt });
        } catch (error) {
            console.error('[news ranking]', describeFetchError(error));
        }
    }

    async function refreshNews() {
        if (fetchingNews) return fetchingNews;
        fetchingNews = (async () => {
            try {
                const feedState = db.getState('feedCadence', {});
                const result = await fetchNewsImpl({ feedState, now: () => Date.parse(now()) });
                if (result.feedState) db.setState('feedCadence', result.feedState);
                const status = result.health.failed === 0 ? 'ok' : result.health.success ? 'partial' : 'failed';
                newsHealth = { status, ...result.health };
                if (status !== 'failed') { news = result.items; newsFetchedAt = now(); }
                await publishNews();
            } catch (error) { newsHealth = { status: 'failed', error: describeFetchError(error) }; }
        })().finally(() => { fetchingNews = null; });
        return fetchingNews;
    }

    async function runDiscovery() {
        if (discovering) return discovering;
        const started = performance.now();
        discovering = (async () => {
            try {
                if (!newsFetchedAt || Date.parse(now()) - Date.parse(newsFetchedAt) >= 5 * 60000) await refreshNews();
                const gdeltPromise = fetchGdeltImpl();
                const crisisPromise = fetchCrisisImpl().catch(err => ({ events: [], sources: [{ id: 'crisis:all', status: 'failed', error: describeFetchError(err) }] }));
                const crisis = await crisisPromise;

                // Fast-boot path on empty/ephemeral cold starts (e.g. Render Free wake-up):
                // Publish deterministic RSS + Crisis Agencies in ~2s so clients get LIVE · WS immediately
                // instead of sitting in `bootstrap` for 3-5 minutes while GDELT + cold-boot Gemini finish.
                if (!latest.recordedAt && (news.length || (crisis.events || []).length)) {
                    const fastTs = now();
                    const fastRaw = [...(crisis.events || []), ...news];
                    const fastResult = await runner.run('preliminary', fastRaw, fastTs);
                    if (fastResult.situations.length) {
                        const fastSources = [
                            ...(crisis.sources || []),
                            { id: 'rss', status: newsHealth.status === 'ok' ? 'ok' : newsHealth.status, ...newsHealth },
                        ];
                        latest = { situations: fastResult.situations, health: { preliminary: true, status: 'ok', sources: fastSources, audit: fastResult.audit }, recordedAt: fastTs };
                        broadcast({ type: 'activities_update', ...envelope() });
                        await publishNews();
                    }
                }

                const gdelt = await gdeltPromise;
                const timestamp = now();
                const sources = [
                    ...(crisis.sources || []),
                    ...gdelt.sources,
                    { id: 'rss', status: newsHealth.status === 'ok' ? 'ok' : newsHealth.status, ...newsHealth },
                ];
                const allFailed = sources.every(s => ['failed', 'rate-limited', 'timeout'].includes(s.status));
                const rssHealthy = newsHealth.status === 'ok' || (Number(newsHealth.success) > 0 && Number(newsHealth.success) >= Number(newsHealth.failed || 0));
                const crisisHealthy = !(crisis.sources || []).length || (crisis.sources || []).some(s => s.status === 'ok');
                const coreHealthy = !allFailed && rssHealthy && crisisHealthy;
                const anyDegraded = sources.some(s => s.status !== 'ok');
                const status = allFailed ? 'failed' : (coreHealthy && !anyDegraded) ? 'ok' : coreHealthy ? 'live' : 'partial';

                if (status === 'failed') {
                    const alerts = advanceAlerts([], db.getState('alertState', {}), { successful: false, now: timestamp });
                    db.setState('alertState', alerts.state);
                    db.storeCycle({ articles: [], situations: [], pipelineVersion: VERSION }, { status, sources }, alerts.state, [], timestamp, gdelt.providerResponses || []);
                    latest = { ...latest, health: { status, sources } };
                    db.setState('latest', latest);
                    broadcast({ type: 'activities_update', ...envelope() });
                    return envelope();
                }

                const raw = [...(crisis.events || []), ...gdelt.events, ...news];
                const triage = await triageImpl(raw, { db, normalizeArticle, now });

                if (geocodingEnabled()) {
                    let processed = 0;
                    for (const item of raw) {
                        if (++processed % 16 === 0) await new Promise(resolve => setImmediate(resolve));
                        if (item._authoritative || item._geocoded) continue;
                        const article = normalizeArticle(item, timestamp);
                        if (classify(article).relevance !== 'relevant') continue;
                        if (!article.location || (article.location.specificity || 1) <= 1) continue;
                        const coords = await geocodePlace(article.location.name, article.location.countryName || article.location.name, article.location.country);
                        if (coords) Object.assign(item, { lat: coords.lat, lng: coords.lng, _geocoded: true });
                    }
                }

                // Pre-classify & embed relevant articles (cached permanently in SQLite; fail-open to IDF similarity)
                const preArticles = await runner.run('prepare', raw, timestamp);
                const embedStats = await embedImpl(preArticles, { db, now });
                const result = await runner.run('finish', preArticles, {
                    previous: db.getState('identities', latest.situations),
                    now: timestamp,
                    history: db.getRecentMomentum(3, timestamp),
                    countryBaselines: db.getCountryBaselines(timestamp, 30),
                });

                const alerts = advanceAlerts(result.situations, db.getState('alertState', {}), { successful: coreHealthy, now: timestamp });
                const health = { status: status === 'live' ? 'ok' : status, sources, audit: result.audit, triage: { ...triage, embeddings: embedStats } };
                db.storeCycle(result, health, alerts.state, alerts.alerts, timestamp, gdelt.providerResponses || []);
                latest = { situations: result.situations, health, recordedAt: timestamp };

                broadcast({ type: 'activities_update', ...envelope() });
                await publishNews();
                if (alerts.alerts.length) {
                    broadcast({ type: 'escalation', escalations: alerts.alerts });
                    notifyImpl(alerts.alerts, { db, now: timestamp }).catch(err =>
                        console.error('[notifier]', describeFetchError(err))
                    );
                }
                return envelope();
            } catch (error) {
                latest = { ...latest, health: { ...latest.health, status: 'failed', error: describeFetchError(error) } };
                db.setState('latest', latest);
                db.setState('alertState', advanceAlerts([], db.getState('alertState', {}), { successful: false }).state);
                broadcast({ type: 'activities_update', ...envelope() });
                console.error('[discovery]', describeFetchError(error));
                return envelope();
            }
        })().finally(() => { scanMs = Math.round(performance.now() - started); discovering = null; });
        return discovering;
    }

    app.get('/api/activities', (_, res) => res.json(envelope()));
    app.get('/api/news', (_, res) => res.json({ news: filteredNews(), health: newsHealth, lastFetch: newsFetchedAt }));
    app.get('/api/health', (_, res) => res.json({
        status: scanStatus(now()).source,
        pipelineVersion: VERSION,
        cacheSince, preliminary: !!latest.health.preliminary, audit: latest.health.audit, triage: latest.health.triage,
        uptime: process.uptime(),
        performance: { scanMs, workerMs: runner.timings, rssMiB: Math.round(process.memoryUsage.rss() / 1048576),
            loopP99Ms: Math.round(lag.percentile(99) / 1e6), loopMaxMs: Math.round(lag.max / 1e6) },
        lastFetch: latest.recordedAt,
        providers: summarizeProviders(latest.health?.sources),
        feedDetails: newsHealth.feedDetails || [],
        offlineAlerts: describeConfiguredChannels(),
    }));
    app.get('/api/stats', (_, res) => res.json(db.getStats()));
    app.get('/api/trends', (_, res) => res.json({ pipelineVersion: VERSION, trends: latest.situations.map(s => ({ id: s.id, name: s.name, points: db.getTrend(s.id, 1, now()) })) }));
    app.get('/api/trends/:id', (req, res) => res.json({ id: req.params.id, pipelineVersion: VERSION, trend: db.getTrend(req.params.id, positive(req.query.days, 7, 30), now()) }));
    app.get('/api/escalations', (req, res) => res.json({ escalations: db.getAlerts(positive(req.query.limit, 50, 200)) }));
    app.get('/api/alerts.xml', (req, res) => {
        const cfg = getNotifierConfig();
        const xml = renderAlertsAtomXml(db.getAlerts(positive(req.query.limit, 50, 100)), {
            publicUrl: cfg.publicUrl,
            updatedAt: latest.recordedAt || now(),
        });
        res.type('application/atom+xml; charset=utf-8').send(xml);
    });
    app.get('/api/adsb/mil', async (req, res, next) => {
        const points = parsePointsParam(req.query);
        if (!points) return res.status(400).json({ error: 'Valid points=lat,lng;... or lat & lng query parameters are required' });
        try {
            const payload = await adsbClient.queryTheaterAircraft({
                points,
                radiusKm: req.query.radiusKm,
                force: req.query.force === '1',
            });
            res.json(payload);
        } catch (err) { next(err); }
    });
    app.use((error, req, res, next) => { res.status(error.status || 500).json({ error: error.status ? error.message : 'Internal error' }); });

    return {
        app,
        runDiscovery,
        refreshNews,
        envelope,
        attachWebSocket(server) {
            wss = new WebSocketServer({ noServer: true });
            server.on('upgrade', (req, socket, head) => {
                const origin = (req.headers.origin || '').replace(/\/+$/, '');
                const allowed = getAllowedOrigins();
                const sameHost = origin === `http://${req.headers.host}` || origin === `https://${req.headers.host}`;
                const corsAllowed = allowed.includes('*') || allowed.includes(origin);
                if (req.url !== '/ws' || !authenticated(req) || (origin && !sameHost && !corsAllowed)) {
                    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
                    return;
                }
                wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
            });
            wss.on('connection', ws => ws.send(JSON.stringify({ type: 'init', ...envelope(), news: filteredNews() })));
        },
        close() {
            lag.disable();
            runner.close();
            if (wss) {
                for (const c of wss.clients) c.terminate();
                wss.close();
            }
        },
    };
}

async function start() {
    db.init();
    const controller = createApp(), server = http.createServer(controller.app);
    controller.attachWebSocket(server);
    server.listen(PORT, HOST, () => console.log(`Monitor ${VERSION}: http://${HOST}:${PORT}`));
    const safeCleanup = () => { try { db.cleanup(30); } catch (e) { console.error('[cleanup]', e.message); } };
    const timers = [
        setInterval(controller.runDiscovery, 10 * 60000),
        setInterval(controller.refreshNews, 3 * 60000),
        setInterval(safeCleanup, 24 * 60 * 60000),
    ];
    await controller.refreshNews();
    controller.runDiscovery();
    const stop = () => {
        timers.forEach(clearInterval);
        controller.close();
        server.close(() => { db.close(); process.exit(0); });
        setTimeout(() => process.exit(0), 5000).unref();
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
}

if (require.main === module) start().catch(error => { console.error(error); db.close(); process.exitCode = 1; });

module.exports = { createApp, fetchJson, fetchGdelt, summarizeProviders };
