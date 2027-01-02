'use strict';

/**
 * scripts/build-static.js — Dual-Mode GitHub Pages & Snapshot Builder
 *
 * Builds `dist/` for https://ashioyajotham.github.io/global-activity-monitor/
 *   - Injects `window.MONITOR_API_URL` when MONITOR_API_URL is set (Option B live backend)
 *   - Generates `dist/data/{activities,news,escalations,health}.json` static snapshots so the
 *     site ALWAYS works out-of-the-box and seamlessly falls back if the live API is sleeping.
 *   - Pass `--dry-run` for deterministic offline CI/test verification.
 */

const fs = require('node:fs');
const path = require('node:path');
const db = require('../db');
const { fetchAllNews } = require('../feeds');
const { fetchCrisisFeeds } = require('../crisis-feeds');
const { fetchGdelt, summarizeProviders } = require('../server');
const { triageRawItems, triageKey, getConfig: llmConfig } = require('../llm-triage');
const { embedArticles } = require('../embeddings');
const { geocodePlace, isEnabled: geocodingEnabled } = require('../geocoding');
const { runPipeline, advanceAlerts, rankNews, classify, normalizeArticle, deduplicate, VERSION } = require('../pipeline');
const { dispatchOfflineAlerts, renderAlertsAtomXml, describeConfiguredChannels, getNotifierConfig } = require('../notifier');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const dryRun = process.argv.includes('--dry-run');

function copyDirIfExists(src, dest) {
    if (!fs.existsSync(src)) return;
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
        const s = path.join(src, entry.name);
        const d = path.join(dest, entry.name);
        if (entry.isDirectory()) copyDirIfExists(s, d);
        else fs.copyFileSync(s, d);
    }
}

async function collectData(timestamp) {
    if (dryRun) {
        const items = [
            { title: 'Nigeria: At least 80 killed in attacks in Plateau State', snippet: 'Scores were killed in attacks on communities in the Barkin Ladi area.', link: 'https://dw.com/p1', source: 'DW News', pubDate: timestamp, language: 'English' },
            { title: 'Dozens killed in attacks in Nigerian plateau, local group says', snippet: 'Violence has spread across at least 11 villages in Plateau State.', link: 'https://bbc.co.uk/p2', source: 'BBC World', pubDate: timestamp, language: 'English' },
        ];
        return {
            newsResult: {
                items,
                health: {
                    status: 'ok', success: 2, failed: 0, errors: [],
                    feedDetails: [
                        { name: 'BBC World', region: 'Global', kind: 'wire', status: 'ok', count: 1, intervalMin: 5 },
                        { name: 'DW News', region: 'Global', kind: 'wire', status: 'ok', count: 1, intervalMin: 5 },
                    ],
                },
            },
            crisisResult: { events: [], sources: [{ id: 'crisis:usgs', status: 'ok', count: 0 }] },
            gdeltResult: { events: [], sources: [{ id: 'doc:armed-conflict', status: 'ok', count: 0 }], providerResponses: [] },
        };
    }

    const feedState = db.getState('feedCadence', {});
    const [newsSettled, crisisSettled, gdeltSettled] = await Promise.allSettled([
        fetchAllNews({ feedState }),
        fetchCrisisFeeds(),
        fetchGdelt(),
    ]);
    if (newsSettled.status === 'fulfilled' && newsSettled.value.feedState) {
        db.setState('feedCadence', newsSettled.value.feedState);
    }

    const newsResult = newsSettled.status === 'fulfilled'
        ? { items: newsSettled.value.items, health: { status: newsSettled.value.health.failed === 0 ? 'ok' : newsSettled.value.health.success ? 'partial' : 'failed', ...newsSettled.value.health } }
        : { items: [], health: { status: 'failed', success: 0, failed: 1, error: newsSettled.reason?.message || 'failed' } };

    const crisisResult = crisisSettled.status === 'fulfilled'
        ? crisisSettled.value
        : { events: [], sources: [{ id: 'crisis:all', status: 'failed', error: crisisSettled.reason?.message || 'failed' }] };

    const gdeltResult = gdeltSettled.status === 'fulfilled'
        ? gdeltSettled.value
        : { events: [], sources: [{ id: 'doc:all', status: 'failed', error: gdeltSettled.reason?.message || 'failed' }], providerResponses: [] };

    return { newsResult, crisisResult, gdeltResult };
}

async function main() {
    const timestamp = new Date().toISOString();
    const dbPath = dryRun ? ':memory:' : (process.env.DB_PATH || path.join(ROOT, '.cache', 'monitor-pages.db'));
    if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    db.init(dbPath);

    try {
        const { newsResult, crisisResult, gdeltResult } = await collectData(timestamp);
        const sources = [
            ...(crisisResult.sources || []),
            ...(gdeltResult.sources || []),
            { id: 'rss', ...newsResult.health },
        ];
        const providers = summarizeProviders(sources);
        const raw = [...(crisisResult.events || []), ...(gdeltResult.events || []), ...(newsResult.items || [])];

        const triageStats = dryRun
            ? { enabled: false, model: llmConfig().model }
            : await triageRawItems(raw, { db, normalizeArticle, now: () => timestamp });

        if (!dryRun && geocodingEnabled()) {
            for (const item of raw) {
                if (item._authoritative || item._geocoded) continue;
                const article = normalizeArticle(item, timestamp);
                if (classify(article).relevance !== 'relevant') continue;
                if (!article.location || (article.location.specificity || 1) <= 1) continue;
                const coords = await geocodePlace(article.location.name, article.location.countryName || article.location.name, article.location.country);
                if (coords) Object.assign(item, { lat: coords.lat, lng: coords.lng, _geocoded: true });
            }
        }

        const embeddingsById = new Map();
        if (!dryRun) {
            const preArticles = deduplicate(raw, timestamp);
            preArticles.forEach(a => { a.classification = classify(a); });
            triageStats.embeddings = await embedArticles(preArticles, { db, now: () => timestamp });
            for (const a of preArticles) if (a.embedding) embeddingsById.set(a.id, a.embedding);
        }

        const previous = db.getState('identities', []);
        const result = runPipeline(raw, {
            previous,
            now: timestamp,
            history: db.getRecentMomentum(3, timestamp),
            countryBaselines: db.getCountryBaselines(timestamp, 30),
            embeddingsById,
        });
        const coreHealthy = newsResult.health.status !== 'failed';
        const alerts = advanceAlerts(result.situations, db.getState('alertState', {}), { successful: coreHealthy, now: timestamp });
        const health = { status: coreHealthy ? 'ok' : 'partial', sources, audit: result.audit, triage: triageStats, offlineAlerts: describeConfiguredChannels() };
        db.storeCycle(result, health, alerts.state, alerts.alerts, timestamp, gdeltResult.providerResponses || []);
        if (!dryRun && alerts.alerts.length) {
            try {
                const notifyRes = await dispatchOfflineAlerts(alerts.alerts, { db, now: timestamp });
                if (notifyRes.sent > 0) {
                    console.log(`[build-static] Dispatched ${notifyRes.sent} offline alert(s) via ${notifyRes.channels.join(', ')}`);
                }
            } catch (err) {
                console.error('[build-static] Offline notify error:', err?.message || err);
            }
        }
        if (!dryRun) db.cleanup(30, timestamp);

        const cfg = llmConfig();
        const triageLookup = cfg.apiKey ? ((_, article) => db.getCachedTriage(triageKey(article), cfg.model)) : null;
        const rankedNews = rankNews(newsResult.items || [], result.situations, timestamp, { triageLookup }).slice(0, 100);
        const escalations = db.getAlerts(50);

        fs.rmSync(DIST, { recursive: true, force: true });
        fs.mkdirSync(path.join(DIST, 'data'), { recursive: true });
        copyDirIfExists(path.join(ROOT, 'public'), path.join(DIST, 'assets'));

        for (const file of ['LICENSE', 'NOTICE']) {
            fs.copyFileSync(path.join(ROOT, file), path.join(DIST, file));
        }
        for (const icon of ['favicon.ico', 'favicon-32x32.png', 'apple-touch-icon.png', 'favicon.svg']) {
            const srcIcon = path.join(ROOT, 'public', icon);
            if (fs.existsSync(srcIcon)) fs.copyFileSync(srcIcon, path.join(DIST, icon));
        }

        const apiUrl = (process.env.MONITOR_API_URL || '').trim().replace(/\/+$/, '');
        const rawHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
        const configScript = `<script>window.MONITOR_API_URL=${JSON.stringify(apiUrl)};</script>`;
        const builtHtml = rawHtml.replace('</head>', `    ${configScript}\n</head>`);
        fs.writeFileSync(path.join(DIST, 'index.html'), builtHtml);
        fs.writeFileSync(path.join(DIST, '.nojekyll'), '');

        const activitiesPayload = {
            activities: result.situations,
            count: result.situations.length,
            pipelineVersion: VERSION,
            classifier: triageStats.enabled ? `hybrid:${triageStats.model}` : 'rules',
            source: 'snapshot',
            lastFetch: timestamp,
            health: { ...health, stale: false, providers, news: newsResult.health, triage: triageStats },
        };

        fs.writeFileSync(path.join(DIST, 'data', 'activities.json'), JSON.stringify(activitiesPayload));
        fs.writeFileSync(path.join(DIST, 'data', 'news.json'), JSON.stringify({ news: rankedNews, health: newsResult.health, lastFetch: timestamp }));
        fs.writeFileSync(path.join(DIST, 'data', 'escalations.json'), JSON.stringify({ escalations }));
        fs.writeFileSync(path.join(DIST, 'data', 'health.json'), JSON.stringify({ status: 'snapshot', pipelineVersion: VERSION, lastFetch: timestamp, providers, feedDetails: newsResult.health.feedDetails || [], offlineAlerts: describeConfiguredChannels(), audit: result.audit, triage: triageStats }));
        const notifyCfg = getNotifierConfig();
        fs.writeFileSync(path.join(DIST, 'alerts.xml'), renderAlertsAtomXml(escalations, { publicUrl: notifyCfg.publicUrl, updatedAt: timestamp }));

        console.log(`[build-static] Built dist/ (${result.situations.length} situations, ${rankedNews.length} news items, MONITOR_API_URL=${apiUrl || '<snapshot-mode>'})`);
    } finally {
        db.close();
    }
}

main().catch(err => {
    console.error('[build-static]', err);
    process.exitCode = 1;
});
