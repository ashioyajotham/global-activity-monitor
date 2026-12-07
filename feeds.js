'use strict';

/**
 * feeds.js — Conditional HTTP RSS Fetcher with Adaptive Publish-Cadence Polling
 *
 * - Sends `If-None-Match` (ETag) and `If-Modified-Since` headers, reusing cached items on HTTP 304.
 * - Adapts per-feed polling intervals (`3 min` fast wires up to `30 min` slow investigative feeds)
 *   from observed median inter-article publication cadence, with exponential backoff on errors.
 */

const RSSParser = require('rss-parser');

const parser = new RSSParser();

const MIN_INTERVAL_MS = 3 * 60 * 1000;
const DEFAULT_INTERVAL_MS = 5 * 60 * 1000;
const MAX_INTERVAL_MS = 30 * 60 * 1000;
const MAX_BACKOFF_MS = 40 * 60 * 1000;
const CACHE_RETENTION_MS = 72 * 3600 * 1000;

const FEEDS = [
    // Major wire services / broadcasters
    { name: 'BBC World', url: 'https://feeds.bbci.co.uk/news/world/rss.xml' },
    { name: 'Al Jazeera', url: 'https://www.aljazeera.com/xml/rss/all.xml' },
    { name: 'The Guardian World', url: 'https://www.theguardian.com/world/rss' },
    { name: 'NPR World', url: 'https://feeds.npr.org/1004/rss.xml' },
    { name: 'DW News', url: 'https://rss.dw.com/rdf/rss-en-all' },

    // Independent / investigative
    { name: 'The Intercept', url: 'https://theintercept.com/feed/?rss' },
    { name: 'Declassified UK', url: 'https://declassifieduk.org/feed/' },
    { name: 'The Grayzone', url: 'https://thegrayzone.com/feed/' },
    { name: 'Mint Press', url: 'https://www.mintpressnews.com/feed/' },

    // Regional / non-Western
    { name: 'CGTN', url: 'https://www.cgtn.com/subscribe/rss/section/world.xml' },
    { name: 'Middle East Eye', url: 'https://www.middleeasteye.net/rss' },
    { name: 'RT World', url: 'https://www.rt.com/rss/news/' },
];

function computeAdaptiveIntervalMs(items) {
    const times = items
        .map(it => Date.parse(it.pubDate || ''))
        .filter(Number.isFinite)
        .sort((a, b) => b - a);
    if (times.length < 4) return DEFAULT_INTERVAL_MS;
    const gaps = [];
    for (let i = 0; i < Math.min(10, times.length - 1); i++) {
        const g = times[i] - times[i + 1];
        if (g > 0) gaps.push(g);
    }
    if (!gaps.length) return DEFAULT_INTERVAL_MS;
    gaps.sort((a, b) => a - b);
    const medianGap = gaps[Math.floor(gaps.length / 2)];
    // Poll at ~40% of median publish interval, clamped cleanly to [3m, 30m]
    return Math.round(Math.max(MIN_INTERVAL_MS, Math.min(MAX_INTERVAL_MS, medianGap * 0.4)));
}

function parseXmlItems(parsed, feedName) {
    const { validDate } = require('./pipeline');
    return (parsed.items || []).map(item => {
        const title = cleanText(item.title || '', 260);
        const categories = (Array.isArray(item.categories) ? item.categories : [])
            .map(c => typeof c === 'string' ? c : (c && typeof c._ === 'string' ? c._ : ''))
            .map(c => cleanText(c, 80))
            .filter(Boolean);
        return {
            title,
            link: item.link || '',
            source: feedName,
            pubDate: validDate(item.isoDate || item.pubDate),
            language: 'English',
            snippet: cleanSnippet(item.contentSnippet || item.content || ''),
            categories,
        };
    });
}

async function fetchSingleFeed(feed, prev = {}, fetchImpl = fetch, nowMs = Date.now()) {
    // 1. Cadence skip: reuse cached items when feed's adaptive nextPollAt hasn't arrived yet
    if (prev.nextPollAt && nowMs < prev.nextPollAt && Array.isArray(prev.cachedItems) && prev.cachedItems.length) {
        return {
            status: 'cached-cadence',
            items: prev.cachedItems,
            state: prev,
        };
    }

    const headers = {
        'User-Agent': 'GlobalActivityMonitor/5.4 (Adaptive RSS Reader)',
        'Accept': 'application/rss+xml, application/xml, text/xml, */*',
    };
    if (prev.etag) headers['If-None-Match'] = prev.etag;
    if (prev.lastModified) headers['If-Modified-Since'] = prev.lastModified;

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
        const res = await fetchImpl(feed.url, { signal: ctrl.signal, headers });
        if (res.status === 304 && Array.isArray(prev.cachedItems)) {
            const intervalMs = prev.intervalMs || DEFAULT_INTERVAL_MS;
            return {
                status: 'not-modified',
                items: prev.cachedItems,
                state: {
                    ...prev,
                    consecutiveErrors: 0,
                    lastCheckedAt: nowMs,
                    nextPollAt: nowMs + intervalMs,
                },
            };
        }
        if (!res.ok) throw new Error(`Status code ${res.status}`);
        // Strip leading UTF-8 BOM / stray whitespace before <?xml so Middle East Eye never fails XML parse
        const rawXml = (await res.text()).replace(/^[\uFEFF\s]+/, '');
        const parsed = await parser.parseString(rawXml);
        const items = parseXmlItems(parsed, feed.name);
        const intervalMs = computeAdaptiveIntervalMs(items);
        const cachedItems = items
            .filter(it => !it.pubDate || (nowMs - Date.parse(it.pubDate)) <= CACHE_RETENTION_MS)
            .slice(0, 45);

        return {
            status: 'ok',
            items,
            state: {
                etag: res.headers?.get?.('etag') || null,
                lastModified: res.headers?.get?.('last-modified') || null,
                intervalMs,
                consecutiveErrors: 0,
                lastCheckedAt: nowMs,
                nextPollAt: nowMs + intervalMs,
                cachedItems,
            },
        };
    } finally {
        clearTimeout(timer);
    }
}

async function fetchAllNews({ feedState = {}, fetchImpl = fetch, now = () => Date.now() } = {}) {
    const nowMs = now();
    const allItems = [];
    const nextFeedState = { ...feedState };
    const results = { success: 0, failed: 0, notModified: 0, skippedCadence: 0, errors: [] };

    const feedPromises = FEEDS.map(async feed => {
        const prev = feedState[feed.url] || {};
        try {
            const out = await fetchSingleFeed(feed, prev, fetchImpl, nowMs);
            nextFeedState[feed.url] = out.state;
            results.success++;
            if (out.status === 'not-modified') results.notModified++;
            if (out.status === 'cached-cadence') results.skippedCadence++;
            return out.items;
        } catch (err) {
            const consecutiveErrors = (prev.consecutiveErrors || 0) + 1;
            const backoffMs = Math.min(MAX_BACKOFF_MS, DEFAULT_INTERVAL_MS * 2 ** (consecutiveErrors - 1));
            nextFeedState[feed.url] = {
                ...prev,
                consecutiveErrors,
                lastCheckedAt: nowMs,
                nextPollAt: nowMs + backoffMs,
            };
            // Gracefully serve recent (<2h) cached items during transient feed hiccups while recording the error
            results.failed++;
            const code = err.cause?.code || err.code;
            const reason = code === 'ENOTFOUND' ? 'DNS failed'
                : err.message?.includes('Status code') ? err.message
                : err.name === 'AbortError' || err.message?.includes('timeout') ? 'timeout'
                : (code ? `${err.message} (${code})` : err.message?.slice(0, 60) || 'unknown error');
            results.errors.push(`${feed.name}: ${reason}`);
            if (Array.isArray(prev.cachedItems) && prev.lastCheckedAt && (nowMs - prev.lastCheckedAt) <= 2 * 3600000) {
                return prev.cachedItems;
            }
            return [];
        }
    });

    const settled = await Promise.allSettled(feedPromises);
    for (const r of settled) {
        if (r.status === 'fulfilled') allItems.push(...r.value);
    }

    if (results.errors.length > 0) {
        console.log(`[feeds] ${results.success}/${FEEDS.length} feeds OK (${results.notModified} 304, ${results.skippedCadence} cadence-cached), ${results.failed} failed:`);
        results.errors.forEach(e => console.log(`  ⚠ ${e}`));
    } else {
        console.log(`[feeds] All ${FEEDS.length} feeds OK (${results.notModified} 304, ${results.skippedCadence} cadence-cached)`);
    }

    allItems.sort((a, b) => Date.parse(b.pubDate || 0) - Date.parse(a.pubDate || 0));
    allItems.forEach(item => { item.timeAgo = item.pubDate ? timeAgo(new Date(item.pubDate), nowMs) : 'date unknown'; });

    return { items: allItems, health: results, feedState: nextFeedState };
}

function cleanText(text, maxLen = 300) {
    const cleaned = String(text || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    if (cleaned.length <= maxLen) return cleaned;
    const cut = cleaned.lastIndexOf(' ', maxLen);
    return (cut > maxLen - 40 ? cleaned.slice(0, cut) : cleaned.slice(0, maxLen)).trim() + '…';
}

function cleanSnippet(text) {
    const stripped = String(text || '')
        .replace(/<[^>]*>/g, ' ')
        .replace(/\bRead Full Article at\s+\S+/gi, '')
        .replace(/\bContinue reading\b.*$/i, '')
        .replace(/^[A-Z][a-z]+\s+[A-Z][a-z]+\s+on\s+(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),\s+\d{1,2}\/\d{1,2}\/\d{4}\s+-\s+\d{1,2}:\d{2}\s+/i, '')
        .replace(/\s+/g, ' ')
        .trim();
    return cleanText(stripped, 650);
}

function timeAgo(date, nowMs = Date.now()) {
    const s = Math.floor((nowMs - date.getTime()) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
    return `${Math.floor(s / 86400)}d ago`;
}

module.exports = {
    FEEDS,
    MIN_INTERVAL_MS,
    DEFAULT_INTERVAL_MS,
    MAX_INTERVAL_MS,
    computeAdaptiveIntervalMs,
    fetchSingleFeed,
    fetchAllNews,
};
