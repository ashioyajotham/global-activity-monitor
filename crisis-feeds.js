'use strict';

/**
 * crisis-feeds.js — Authoritative Structured Crisis Feeds (Zero-Noise Baseline)
 *
 * Fetches pre-geocoded, pre-classified official crisis data from:
 *   1. USGS Earthquakes (M5.5+ or PAGER yellow/orange/red or tsunami alert)
 *   2. GDACS (Global Disaster Alert and Coordination System — Orange/Red alerts)
 *   3. ReliefWeb JSON API (UN OCHA active/alert disasters & humanitarian crises)
 *
 * All feeds are free, require no API key, and fail open independently.
 */

const { extractCountries, findNearest, lookupCountry } = require('./countries-data');

const USGS_URL = 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_day.geojson';
const GDACS_URL = 'https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?alertlevel=Orange;Red&limit=20';
const EONET_URL = 'https://eonet.gsfc.nasa.gov/api/v3/events?status=open&days=7&limit=20';
function reliefWebUrl() {
    const appname = process.env.RELIEFWEB_APPNAME || '';
    if (!appname) return null;
    return `https://api.reliefweb.int/v2/disasters?appname=${encodeURIComponent(appname)}&limit=20&preset=latest&fields[include][]=name&fields[include][]=status&fields[include][]=glide&fields[include][]=url&fields[include][]=date&fields[include][]=primary_country&fields[include][]=primary_type`;
}

const GDACS_TYPE_LABELS = {
    EQ: 'Earthquake',
    TC: 'Tropical Cyclone',
    FL: 'Flood',
    VO: 'Volcano',
    DR: 'Drought',
    WF: 'Wildfire',
};

async function fetchJsonWithTimeout(url, timeoutMs = 15000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
        const res = await fetch(url, {
            signal: ctrl.signal,
            headers: {
                'User-Agent': 'GlobalActivityMonitor/5.2 (+https://github.com/ashioyajotham/global-activity-monitor)',
                'Accept': 'application/json',
            },
        });
        if (!res.ok) {
            const err = new Error(`HTTP ${res.status}`);
            err.status = res.status;
            throw err;
        }
        return await res.json();
    } finally {
        clearTimeout(timer);
    }
}

function parseUsgs(geojson) {
    if (!Array.isArray(geojson?.features)) return [];
    const items = [];
    for (const f of geojson.features) {
        const p = f.properties || {};
        const coords = f.geometry?.coordinates;
        if (!Array.isArray(coords) || coords.length < 2) continue;
        const [lng, lat] = coords;
        const mag = Number(p.mag);
        const alert = String(p.alert || '').toLowerCase();
        const tsunami = Number(p.tsunami) === 1;
        // Filter out routine small tremors: keep M5.5+, or M5.0+ with PAGER alert or tsunami flag
        if (!Number.isFinite(mag)) continue;
        if (mag < 5.5 && !(mag >= 5.0 && (alert || tsunami))) continue;

        const score = (mag >= 7.0 || alert === 'red' || alert === 'orange' || tsunami) ? 8
            : (mag >= 6.0 || alert === 'yellow') ? 5 : 2;
        const place = String(p.place || 'Unknown region').trim();
        const nearest = findNearest(lat, lng);
        const matchedCountries = extractCountries(place);
        const country = matchedCountries[0] || nearest;
        const publishedAt = Number.isFinite(p.time) ? new Date(p.time).toISOString() : null;
        const details = [
            `Magnitude ${mag.toFixed(1)} earthquake`,
            Number.isFinite(coords[2]) ? `depth ${Math.round(coords[2])} km` : null,
            alert ? `PAGER ${alert.toUpperCase()}` : null,
            tsunami ? 'tsunami advisory' : null,
        ].filter(Boolean).join(' · ');

        items.push({
            title: `M${mag.toFixed(1)} Earthquake — ${place}`,
            snippet: details,
            url: p.url || `https://earthquake.usgs.gov/earthquakes/eventpage/${f.id}`,
            source: 'USGS',
            language: 'English',
            pubDate: publishedAt,
            lat,
            lng,
            _geocoded: true,
            _authoritative: true,
            _provider: 'usgs',
            _structured: {
                category: 'Disaster',
                score,
                locationName: place,
                countryCode: country?.code || null,
                countryName: country?.name || null,
                precision: 'verified-sensor',
                evidence: details,
                actors: ['USGS'],
            },
        });
    }
    return items;
}

function parseGdacs(geojson, nowMs = Date.now()) {
    if (!Array.isArray(geojson?.features)) return [];
    const items = [];
    const maxAgeMs = 72 * 3600 * 1000;
    for (const f of geojson.features) {
        const p = f.properties || {};
        const coords = f.geometry?.coordinates;
        if (!Array.isArray(coords) || coords.length < 2) continue;
        const [lng, lat] = coords;
        const level = String(p.alertlevel || '').toLowerCase();
        if (level !== 'red' && level !== 'orange') continue;

        const updatedAt = p.datemodified || p.todate || p.fromdate || null;
        const parsedTime = updatedAt ? Date.parse(updatedAt) : NaN;
        if (Number.isFinite(parsedTime) && nowMs - parsedTime > maxAgeMs) continue;

        const typeLabel = GDACS_TYPE_LABELS[p.eventtype] || p.eventtype || 'Disaster';
        const countryText = String(p.country || '').trim();
        const country = lookupCountry(countryText) || extractCountries(countryText || p.name || '')[0] || findNearest(lat, lng);
        const score = level === 'red' ? 8 : 5;
        const title = p.name || `${level.toUpperCase()} ${typeLabel} alert in ${countryText || country?.name || 'region'}`;
        const snippet = p.description || `${level.toUpperCase()} GDACS ${typeLabel} alert${p.severitydata?.severitytext ? ' — ' + p.severitydata.severitytext : ''}`;
        const url = p.url?.report || `https://www.gdacs.org/report.aspx?eventid=${p.eventid}&eventtype=${p.eventtype}`;

        items.push({
            title,
            snippet,
            url,
            source: 'GDACS',
            language: 'English',
            pubDate: Number.isFinite(parsedTime) ? new Date(parsedTime).toISOString() : new Date(nowMs).toISOString(),
            lat,
            lng,
            _geocoded: true,
            _authoritative: true,
            _provider: 'gdacs',
            _structured: {
                category: 'Disaster',
                score,
                locationName: countryText || country?.name || 'Unknown',
                countryCode: country?.code || null,
                countryName: country?.name || null,
                precision: 'verified-agency',
                evidence: snippet,
                actors: ['GDACS'],
            },
        });
    }
    return items;
}

function parseReliefWeb(payload, nowMs = Date.now()) {
    if (!Array.isArray(payload?.data)) return [];
    const items = [];
    const maxAgeMs = 7 * 24 * 3600 * 1000;
    for (const row of payload.data) {
        const f = row.fields || {};
        const status = String(f.status || '').toLowerCase();
        if (status !== 'alert' && status !== 'ongoing') continue;

        const changedAt = f.date?.changed || f.date?.event || f.date?.created || null;
        const parsedTime = changedAt ? Date.parse(changedAt) : NaN;
        if (Number.isFinite(parsedTime) && nowMs - parsedTime > maxAgeMs) continue;

        const pc = f.primary_country || {};
        const country = lookupCountry(pc.name || '') || extractCountries(f.name || '')[0] || null;
        const lat = Number.isFinite(pc.location?.lat) ? pc.location.lat : country?.lat ?? null;
        const lng = Number.isFinite(pc.location?.lon) ? pc.location.lon : country?.lng ?? null;
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

        const typeName = f.primary_type?.name || 'Emergency';
        const isHumanitarian = /complex|epidemic|famine|food|refugee|drought/i.test(typeName);
        const category = isHumanitarian ? 'Humanitarian Crisis' : 'Disaster';
        const score = status === 'alert' ? 8 : 5;
        const snippet = `UN OCHA ReliefWeb ${status.toUpperCase()}: ${typeName}${f.glide ? ` (${f.glide})` : ''}`;

        items.push({
            title: f.name || `${typeName} — ${pc.name || 'Region'}`,
            snippet,
            url: f.url || `https://reliefweb.int/disaster/${row.id}`,
            source: 'ReliefWeb (UN OCHA)',
            language: 'English',
            pubDate: Number.isFinite(parsedTime) ? new Date(parsedTime).toISOString() : new Date(nowMs).toISOString(),
            lat,
            lng,
            _geocoded: true,
            _authoritative: true,
            _provider: 'reliefweb',
            _structured: {
                category,
                score,
                locationName: pc.name || country?.name || 'Unknown',
                countryCode: country?.code || null,
                countryName: country?.name || pc.name || null,
                precision: 'verified-agency',
                evidence: snippet,
                actors: ['UN OCHA'],
            },
        });
    }
    return items;
}

function parseEonet(payload, nowMs = Date.now()) {
    if (!Array.isArray(payload?.events)) return [];
    const items = [];
    const maxAgeMs = 72 * 3600 * 1000;
    const majorCategories = new Set(['wildfires', 'severeStorms', 'volcanoes', 'floods', 'landslides', 'earthquakes']);
    for (const ev of payload.events) {
        const cats = (ev.categories || []).map(c => c.id);
        if (!cats.some(id => majorCategories.has(id))) continue;
        const geom = Array.isArray(ev.geometry) ? ev.geometry.at(-1) : null;
        if (!geom || geom.type !== 'Point' || !Array.isArray(geom.coordinates)) continue;
        const [lng, lat] = geom.coordinates;
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
        const parsedTime = geom.date ? Date.parse(geom.date) : NaN;
        if (Number.isFinite(parsedTime) && nowMs - parsedTime > maxAgeMs) continue;

        const catTitle = ev.categories?.[0]?.title || 'Natural Event';
        const country = extractCountries(ev.title || '')[0] || findNearest(lat, lng);
        const isSevere = /volcano|storm|flood|cyclone|hurricane|typhoon/i.test(catTitle);
        const score = isSevere ? 5 : 2;
        const sourceUrl = ev.sources?.[0]?.url || ev.link || `https://eonet.gsfc.nasa.gov/api/v3/events/${ev.id}`;
        const snippet = `NASA EONET active ${catTitle.toLowerCase()} tracked via satellite/agency telemetry.`;

        items.push({
            title: ev.title || `Active ${catTitle}`,
            snippet,
            url: sourceUrl,
            source: 'NASA EONET',
            language: 'English',
            pubDate: Number.isFinite(parsedTime) ? new Date(parsedTime).toISOString() : new Date(nowMs).toISOString(),
            lat,
            lng,
            _geocoded: true,
            _authoritative: true,
            _provider: 'nasa-eonet',
            _structured: {
                category: 'Disaster',
                score,
                locationName: country?.name || 'Unknown',
                countryCode: country?.code || null,
                countryName: country?.name || null,
                precision: 'verified-sensor',
                evidence: snippet,
                actors: ['NASA EONET'],
            },
        });
    }
    return items;
}

async function fetchCrisisFeeds({ fetchImpl = fetchJsonWithTimeout, now = () => Date.now() } = {}) {
    const feeds = [
        { id: 'crisis:usgs', url: USGS_URL, parse: d => parseUsgs(d) },
        { id: 'crisis:gdacs', url: GDACS_URL, parse: d => parseGdacs(d, now()) },
        { id: 'crisis:eonet', url: EONET_URL, parse: d => parseEonet(d, now()) },
    ];
    const rwUrl = reliefWebUrl();
    if (rwUrl) feeds.push({ id: 'crisis:reliefweb', url: rwUrl, parse: d => parseReliefWeb(d, now()) });
    const events = [];
    const sources = [];

    const results = await Promise.allSettled(feeds.map(async feed => {
        const data = await fetchImpl(feed.url);
        const parsed = feed.parse(data);
        return { id: feed.id, parsed };
    }));

    results.forEach((res, idx) => {
        const feed = feeds[idx];
        if (res.status === 'fulfilled') {
            events.push(...res.value.parsed);
            sources.push({ id: feed.id, status: 'ok', count: res.value.parsed.length });
        } else {
            const err = res.reason;
            const status = err?.name === 'AbortError' ? 'timeout' : 'failed';
            sources.push({ id: feed.id, status, error: err?.message || 'fetch failed' });
        }
    });

    return { events, sources };
}

module.exports = {
    USGS_URL,
    GDACS_URL,
    EONET_URL,
    parseUsgs,
    parseGdacs,
    parseEonet,
    parseReliefWeb,
    fetchCrisisFeeds,
};
