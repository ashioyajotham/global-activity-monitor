'use strict';

/**
 * feeds.js — Diversified Adaptive OSINT Feed Fetcher
 *
 * - Polls 29 live-verified English sources across Global Wires, Investigative/Independent,
 *   Horn of Africa & East Africa, Pan-Africa, Middle East, Asia-Pacific, Europe, Americas,
 *   and real-time public OSINT channels (e.g. Clash Report via public t.me/s/ preview).
 * - Supports optional `EXTRA_RSS_FEEDS` env var (`Name|URL|Region|Kind,...`).
 * - Sends `If-None-Match` (ETag) and `If-Modified-Since` headers, reusing cached items on HTTP 304.
 * - Adapts per-feed polling intervals (`3m` fast wires up to `30m` slow investigative feeds)
 *   with bounded concurrency (8) and exponential backoff on errors.
 */

const RSSParser = require('rss-parser');

const parser = new RSSParser({
    customFields: {
        item: [['source', 'gnewsSource']],
    },
});

const MIN_INTERVAL_MS = 3 * 60 * 1000;
const DEFAULT_INTERVAL_MS = 5 * 60 * 1000;
const MAX_INTERVAL_MS = 30 * 60 * 1000;
const MAX_BACKOFF_MS = 40 * 60 * 1000;
const CACHE_RETENTION_MS = 72 * 3600 * 1000;
const MAX_ITEMS_PER_FEED = 40;
const FETCH_CONCURRENCY = 8;

const FEEDS = [
    // Global wires & major broadcasters
    { name: 'BBC World', url: 'https://feeds.bbci.co.uk/news/world/rss.xml', region: 'Global', kind: 'wire' },
    { name: 'Al Jazeera', url: 'https://www.aljazeera.com/xml/rss/all.xml', region: 'Global', kind: 'wire' },
    { name: 'The Guardian World', url: 'https://www.theguardian.com/world/rss', region: 'Global', kind: 'wire' },
    { name: 'NPR World', url: 'https://feeds.npr.org/1004/rss.xml', region: 'Global', kind: 'wire' },
    { name: 'DW News', url: 'https://rss.dw.com/rdf/rss-en-all', region: 'Global', kind: 'wire' },
    { name: 'France 24', url: 'https://www.france24.com/en/rss', region: 'Global', kind: 'wire' },

    // Investigative & counter-narrative independent outlets
    { name: 'The Intercept', url: 'https://theintercept.com/feed/?rss', region: 'Investigative', kind: 'investigative' },
    { name: 'Declassified UK', url: 'https://declassifieduk.org/feed/', region: 'Investigative', kind: 'investigative' },
    { name: 'The Grayzone', url: 'https://thegrayzone.com/feed/', region: 'Investigative', kind: 'investigative' },
    { name: 'Mint Press', url: 'https://www.mintpressnews.com/feed/', region: 'Investigative', kind: 'investigative' },

    // Horn of Africa & East Africa (Somalia, Somaliland, SWS/Baidoa, Northern Kenya)
    { name: 'Somali Guardian', url: 'https://somaliguardian.com/feed/', region: 'Horn of Africa', kind: 'regional' },
    { name: 'Garowe Online', url: 'https://www.garoweonline.com/en/rss', region: 'Horn of Africa', kind: 'regional' },
    { name: 'Eastleigh Voice', url: 'https://eastleighvoice.co.ke/feed/', region: 'Horn of Africa', kind: 'regional' },
    { name: 'Hiiraan Online', url: 'https://news.google.com/rss/search?q=site:hiiraan.com&hl=en-US&gl=US&ceid=US:en', region: 'Horn of Africa', kind: 'regional', googleNews: true },
    { name: 'Horn Local Wire', url: 'https://news.google.com/rss/search?q=site:dawan.africa+OR+site:baidoaonline.com+OR+site:somalilandchronicle.com+OR+site:hornobserver.com&hl=en-KE&gl=KE&ceid=KE:en', region: 'Horn of Africa', kind: 'regional', googleNews: true },

    // Pan-Africa
    { name: 'Africanews', url: 'https://www.africanews.com/feed/rss', region: 'Africa', kind: 'regional' },
    { name: 'AllAfrica', url: 'https://allafrica.com/tools/headlines/rdf/latest/headlines.rdf', region: 'Africa', kind: 'regional' },

    // Middle East
    { name: 'Middle East Eye', url: 'https://www.middleeasteye.net/rss', region: 'Middle East', kind: 'regional' },

    // Asia-Pacific
    { name: 'CGTN', url: 'https://www.cgtn.com/subscribe/rss/section/world.xml', region: 'Asia-Pacific', kind: 'regional' },
    { name: 'CNA', url: 'https://www.channelnewsasia.com/api/v1/rss-outbound-feed?_format=xml', region: 'Asia-Pacific', kind: 'regional' },
    { name: 'SCMP World', url: 'https://www.scmp.com/rss/5/feed', region: 'Asia-Pacific', kind: 'regional' },
    { name: 'The Hindu World', url: 'https://www.thehindu.com/news/international/feeder/default.rss', region: 'Asia-Pacific', kind: 'regional' },
    { name: 'Japan Times', url: 'https://www.japantimes.co.jp/feed/', region: 'Asia-Pacific', kind: 'regional' },

    // Europe & Eurasia
    { name: 'Euronews', url: 'https://www.euronews.com/rss?level=theme&name=news', region: 'Europe', kind: 'regional' },
    { name: 'Kyiv Independent', url: 'https://kyivindependent.com/feed/rss/', region: 'Europe', kind: 'regional' },
    { name: 'RT World', url: 'https://www.rt.com/rss/news/', region: 'Europe', kind: 'regional' },

    // Americas
    { name: 'BBC Latin America', url: 'https://feeds.bbci.co.uk/news/world/latin_america/rss.xml', region: 'Americas', kind: 'wire' },

    // OSINT channels & defense monitors
    { name: 'Clash Report', url: 'https://t.me/s/clashreport', region: 'OSINT', kind: 'osint', format: 'telegram' },
    { name: 'Bellingcat', url: 'https://www.bellingcat.com/feed/', region: 'OSINT', kind: 'investigative' },
    { name: 'The War Zone', url: 'https://www.twz.com/feed', region: 'OSINT', kind: 'regional' },
];

function parseExtraFeeds(raw = process.env.EXTRA_RSS_FEEDS || '') {
    if (!raw || typeof raw !== 'string') return [];
    const out = [];
    for (const entry of raw.split(',')) {
        const parts = entry.split('|').map(s => s.trim()).filter(Boolean);
        if (parts.length < 2) continue;
        const [name, url, region = 'Custom', kindRaw = 'regional'] = parts;
        try {
            const parsed = new URL(url);
            if (!['http:', 'https:'].includes(parsed.protocol)) continue;
        } catch { continue; }
        const kind = ['wire', 'regional', 'investigative', 'osint'].includes(kindRaw) ? kindRaw : 'regional';
        const format = /\/\/t\.me\/s\//i.test(url) ? 'telegram' : 'rss';
        const googleNews = /\/\/news\.google\.com\/rss/i.test(url);
        out.push({ name: name.slice(0, 48), url, region: region.slice(0, 24), kind, ...(format === 'telegram' ? { format } : {}), ...(googleNews ? { googleNews } : {}) });
    }
    return out;
}

function getActiveFeeds(extraRaw) {
    const extras = parseExtraFeeds(extraRaw);
    if (!extras.length) return FEEDS;
    const seen = new Set(FEEDS.map(f => f.url));
    return [...FEEDS, ...extras.filter(f => !seen.has(f.url))];
}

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

function decodeHtmlEntities(str) {
    return String(str || '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&#x27;|&apos;/g, "'")
        .replace(/&nbsp;/g, ' ')
        .replace(/&#(\d+);/g, (_, n) => {
            const code = Number(n);
            return Number.isFinite(code) && code >= 32 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
        });
}

function buildGnewsSourceDomains(rawXml) {
    const map = new Map();
    for (const m of String(rawXml || '').matchAll(/<source\s+[^>]*url=["'](https?:\/\/[^"']+)["'][^>]*>([^<]+)<\/source>/gi)) {
        try {
            const domain = new URL(m[1]).hostname.toLowerCase().replace(/^www\./, '');
            const label = decodeHtmlEntities(m[2]).trim().toLowerCase();
            if (label && domain) map.set(label, domain);
        } catch {}
    }
    return map;
}

function extractGnewsSource(item, domainMap = null) {
    const raw = item?.gnewsSource;
    if (!raw) return { name: '', domain: '' };
    const name = (typeof raw === 'string' ? raw : (raw._ || '')).trim();
    const url = typeof raw === 'object' ? (raw.$?.url || '') : '';
    let domain = '';
    if (url) {
        try { domain = new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch {}
    }
    if (!domain && name && domainMap) domain = domainMap.get(name.toLowerCase()) || '';
    return { name, domain };
}

function stripTrailingPublisher(title, publisherName) {
    if (!title || !publisherName) return title;
    const escaped = publisherName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return title.replace(new RegExp(`\\s+[-–—|]\\s+${escaped}$`, 'i'), '').trim();
}

const MEDIA_ICON_LEAD_RE = /^(?:[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0F▶►•·]+\s*)+/u;
const MEDIA_RUBRIC_COLON_RE = /^(?:WATCH\s+LIVE|LIVE\s+VIDEO|IN\s+VIDEO|IN\s+PICTURES|WATCH|VIDEO|PHOTOS?|LISTEN|AUDIO|CLIPS?)\s*[:\-–—|]\s*(?=.{14})/i;
const MEDIA_RUBRIC_BARE_WATCH_RE = /^(?:WATCH\s+LIVE|LIVE\s+VIDEO|WATCH|VIDEO)\s+(?=(?:["'‘“]|[A-Z]))/i;
const MEDIA_URL_RE = /\/(?:videos?|watch|av|gallery|clips?)\//i;

function stripMediaDecorators(rawTitle, url = '') {
    let t = cleanText(rawTitle || '', 260);
    let isMediaStub = MEDIA_URL_RE.test(String(url || ''));
    const hadLeadingIcon = MEDIA_ICON_LEAD_RE.test(t);
    if (hadLeadingIcon) {
        if (/^[🎥📹🎬📺📸📷▶►]/u.test(t)) isMediaStub = true;
        t = t.replace(MEDIA_ICON_LEAD_RE, '').trim();
    }
    if (MEDIA_RUBRIC_COLON_RE.test(t)) {
        isMediaStub = true;
        t = t.replace(MEDIA_RUBRIC_COLON_RE, '').trim();
    } else if (hadLeadingIcon && MEDIA_RUBRIC_BARE_WATCH_RE.test(t)) {
        isMediaStub = true;
        t = t.replace(MEDIA_RUBRIC_BARE_WATCH_RE, '').trim();
    }
    // Strip any second icon after rubric ("WATCH: 🎥 ...")
    if (MEDIA_ICON_LEAD_RE.test(t)) t = t.replace(MEDIA_ICON_LEAD_RE, '').trim();
    // Unwrap whole-title direct quote captions on media/video clips while preserving inline attributed quotes
    if (isMediaStub) {
        const quoted = t.match(/^(?:["“‘'])(.{15,})(?:["”’'])$/);
        if (quoted && !/["“”]/.test(quoted[1])) {
            t = quoted[1].trim();
        }
    }
    return { title: t, isMediaStub };
}

function parseXmlItems(parsed, feed, rawXml = '') {
    const { validDate } = require('./pipeline');
    const feedObj = typeof feed === 'string' ? { name: feed } : (feed || { name: 'RSS' });
    const isGoogleNews = Boolean(feedObj.googleNews) || /\/\/news\.google\.com\/rss/i.test(feedObj.url || '');
    const domainMap = isGoogleNews ? buildGnewsSourceDomains(rawXml) : null;
    return (parsed.items || []).slice(0, MAX_ITEMS_PER_FEED).map(item => {
        const gnews = isGoogleNews ? extractGnewsSource(item, domainMap) : { name: '', domain: '' };
        const sourceName = gnews.name || feedObj.name;
        const rawTitle = cleanText(item.title || '', 260);
        const dePub = isGoogleNews && gnews.name ? stripTrailingPublisher(rawTitle, gnews.name) : rawTitle;
        const { title, isMediaStub } = stripMediaDecorators(dePub, item.link || '');
        const categories = (Array.isArray(item.categories) ? item.categories : [])
            .map(c => typeof c === 'string' ? c : (c && typeof c._ === 'string' ? c._ : ''))
            .map(c => cleanText(c, 80))
            .filter(Boolean);
        return {
            title,
            link: item.link || '',
            source: sourceName,
            pubDate: validDate(item.isoDate || item.pubDate),
            language: 'English',
            snippet: isGoogleNews ? '' : cleanSnippet(item.contentSnippet || item.content || ''),
            categories,
            _sourceKind: feedObj.kind || 'regional',
            _sourceRegion: feedObj.region || 'Global',
            ...(isMediaStub ? { _isMediaStub: true } : {}),
            ...(gnews.domain ? { _sourceDomain: gnews.domain } : {}),
        };
    });
}

function parseTelegramHtml(html, feed) {
    const { validDate } = require('./pipeline');
    const feedObj = typeof feed === 'string' ? { name: feed } : (feed || { name: 'OSINT Channel' });
    const items = [];
    const blockRe = /data-post="([^"]+)"[\s\S]*?<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>[\s\S]*?<time datetime="([^"]+)"/g;
    for (const m of String(html || '').matchAll(blockRe)) {
        const postId = m[1];
        const rawBody = decodeHtmlEntities(
            m[2].replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ')
        )
            .replace(/https?:\/\/\S+/g, ' ')
            .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ')
            .replace(/\r/g, '')
            .trim();
        const lines = rawBody.split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
        const fullText = lines.join(' ').replace(/^(?:BREAKING|URGENT|ALERT|UPDATE|JUST IN)\s*[:\-–—]\s*/i, '').trim();
        // Drop short video/media caption stubs (e.g. "Trump:" or "Watch:")
        if (fullText.length < 32) continue;

        let title = lines[0].replace(/^(?:BREAKING|URGENT|ALERT|UPDATE|JUST IN)\s*[:\-–—]\s*/i, '').trim();
        let snippet = lines.slice(1).join(' ').trim();
        if (title.length < 28 && snippet) {
            title = cleanText(`${title} ${snippet}`, 220);
            snippet = '';
        } else if (title.length > 220) {
            const cut = title.slice(0, 220).lastIndexOf(' ');
            const splitAt = cut > 140 ? cut : 220;
            snippet = `${title.slice(splitAt).trim()} ${snippet}`.trim();
            title = title.slice(0, splitAt).trim();
        }

        const slug = postId.split('/')[0].toLowerCase();
        const dec = stripMediaDecorators(title, `https://t.me/${postId}`);
        items.push({
            title: cleanText(dec.title, 240),
            link: `https://t.me/${postId}`,
            source: feedObj.name,
            pubDate: validDate(m[3]),
            language: 'English',
            snippet: cleanText(snippet, 420),
            categories: ['osint'],
            _sourceKind: feedObj.kind || 'osint',
            _sourceRegion: feedObj.region || 'OSINT',
            ...(dec.isMediaStub ? { _isMediaStub: true } : {}),
            _sourceDomain: `t.me/${slug}`,
        });
    }
    return items.slice(-MAX_ITEMS_PER_FEED).reverse();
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

    const isTelegram = feed.format === 'telegram' || /\/\/t\.me\/s\//i.test(feed.url || '');
    const headers = {
        'User-Agent': 'GlobalActivityMonitor/5.5 (Adaptive OSINT Reader)',
        'Accept': isTelegram
            ? 'text/html,application/xhtml+xml,*/*'
            : 'application/rss+xml, application/xml, text/xml, */*',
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
        const rawBody = (await res.text()).replace(/^[\uFEFF\s]+/, '');
        const items = isTelegram
            ? parseTelegramHtml(rawBody, feed)
            : parseXmlItems(await parser.parseString(rawBody), feed, rawBody);
        const intervalMs = computeAdaptiveIntervalMs(items);
        const cachedItems = items
            .filter(it => !it.pubDate || (nowMs - Date.parse(it.pubDate)) <= CACHE_RETENTION_MS)
            .slice(0, MAX_ITEMS_PER_FEED);

        return {
            status: 'ok',
            items: cachedItems,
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

async function fetchAllNews({ feedState = {}, fetchImpl = fetch, now = () => Date.now(), feeds = null } = {}) {
    const nowMs = now();
    const activeFeeds = Array.isArray(feeds) ? feeds : getActiveFeeds();
    const allItems = [];
    const nextFeedState = { ...feedState };
    const feedDetails = [];
    const results = { success: 0, failed: 0, notModified: 0, skippedCadence: 0, errors: [], feedDetails };

    for (let i = 0; i < activeFeeds.length; i += FETCH_CONCURRENCY) {
        const batch = activeFeeds.slice(i, i + FETCH_CONCURRENCY);
        const settled = await Promise.allSettled(batch.map(async feed => {
            const prev = feedState[feed.url] || {};
            try {
                const out = await fetchSingleFeed(feed, prev, fetchImpl, nowMs);
                nextFeedState[feed.url] = out.state;
                results.success++;
                if (out.status === 'not-modified') results.notModified++;
                if (out.status === 'cached-cadence') results.skippedCadence++;
                feedDetails.push({
                    name: feed.name,
                    region: feed.region || 'Global',
                    kind: feed.kind || 'regional',
                    status: out.status === 'ok' ? 'ok' : out.status,
                    count: out.items.length,
                    intervalMin: Math.round((out.state.intervalMs || DEFAULT_INTERVAL_MS) / 60000),
                });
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
                results.failed++;
                const code = err.cause?.code || err.code;
                const reason = code === 'ENOTFOUND' ? 'DNS failed'
                    : err.message?.includes('Status code') ? err.message
                    : err.name === 'AbortError' || err.message?.includes('timeout') ? 'timeout'
                    : (code ? `${err.message} (${code})` : err.message?.slice(0, 60) || 'unknown error');
                results.errors.push(`${feed.name}: ${reason}`);
                const cachedFresh = Array.isArray(prev.cachedItems) && prev.lastCheckedAt && (nowMs - prev.lastCheckedAt) <= 2 * 3600000
                    ? prev.cachedItems : [];
                feedDetails.push({
                    name: feed.name,
                    region: feed.region || 'Global',
                    kind: feed.kind || 'regional',
                    status: cachedFresh.length ? 'cached-fallback' : 'failed',
                    count: cachedFresh.length,
                    error: reason,
                });
                return cachedFresh;
            }
        }));
        for (const r of settled) {
            if (r.status === 'fulfilled') allItems.push(...r.value);
        }
    }

    if (results.errors.length > 0) {
        console.log(`[feeds] ${results.success}/${activeFeeds.length} feeds OK (${results.notModified} 304, ${results.skippedCadence} cadence-cached), ${results.failed} failed:`);
        results.errors.forEach(e => console.log(`  ⚠ ${e}`));
    } else {
        console.log(`[feeds] All ${activeFeeds.length} feeds OK (${results.notModified} 304, ${results.skippedCadence} cadence-cached)`);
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
        .replace(/\bThe post\b[^.!?]{0,240}\bappeared first on\b[^.!?]{0,80}[.!?]?/gi, '')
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
    parseExtraFeeds,
    getActiveFeeds,
    stripMediaDecorators,
    parseXmlItems,
    parseTelegramHtml,
    computeAdaptiveIntervalMs,
    fetchSingleFeed,
    fetchAllNews,
};
