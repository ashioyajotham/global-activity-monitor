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

function parseCountryList(raw) {
    return [...new Set(String(raw || '').split(',').map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean))];
}

function formatCountrySummary(countries, fallback = 'Unknown') {
    if (!countries.length) return fallback;
    if (countries.length === 1) return countries[0];
    if (countries.length === 2) return `${countries[0]} & ${countries[1]}`;
    return `${countries[0]} & ${countries.length - 1} countries`;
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
        const elevatedPager = alert === 'yellow' || alert === 'orange' || alert === 'red';
        const tsunami = Number(p.tsunami) === 1;
        // Drop routine offshore tremors: keep M6.0+, or M5.0+ with elevated PAGER alert or tsunami flag
        if (!Number.isFinite(mag)) continue;
        if (mag < 6.0 && !(mag >= 5.0 && (elevatedPager || tsunami))) continue;

        const pagerBonus = { yellow: 1.0, orange: 2.0, red: 3.0 }[alert] || 0;
        const score = Number(Math.min(10, Math.max(1, 2.0 + (mag - 5.0) * 2.2 + pagerBonus + (tsunami ? 1.5 : 0))).toFixed(1));
        const place = String(p.place || 'Unknown region').trim();
        const nearest = findNearest(lat, lng);
        const matchedCountries = extractCountries(place);
        const country = matchedCountries[0] || nearest;
        const publishedAt = Number.isFinite(p.time) ? new Date(p.time).toISOString() : null;
        const depthKm = Number.isFinite(coords[2]) ? Math.round(coords[2]) : null;
        const highlights = [
            `Magnitude ${mag.toFixed(1)}`,
            depthKm !== null ? `Depth ${depthKm} km` : null,
            alert ? `PAGER ${alert.toUpperCase()}` : null,
            tsunami ? 'Tsunami Advisory' : null,
        ].filter(Boolean);
        const details = `${highlights.join(' · ')} recorded near ${place}.`;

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
                highlights,
                actors: country?.name ? [country.name, 'USGS'] : ['USGS'],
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
        // Slow-burn continental droughts (DR) span months across 10-30 countries;
        // only surface them at RED alert so acute sudden-onset disasters aren't drowned out.
        if (p.eventtype === 'DR' && level !== 'red') continue;

        const updatedAt = p.datemodified || p.todate || p.fromdate || null;
        const parsedTime = updatedAt ? Date.parse(updatedAt) : NaN;
        if (Number.isFinite(parsedTime) && nowMs - parsedTime > maxAgeMs) continue;

        const typeLabel = GDACS_TYPE_LABELS[p.eventtype] || p.eventtype || 'Disaster';
        const countryList = parseCountryList(p.country);
        const primaryCountryText = countryList[0] || '';
        const country = lookupCountry(primaryCountryText) || extractCountries(primaryCountryText || p.name || '')[0] || findNearest(lat, lng);
        const shortLocation = formatCountrySummary(countryList, country?.name || 'Unknown region');
        const rawAlertScore = Number(p.alertscore);
        const score = Number.isFinite(rawAlertScore) && rawAlertScore > 0
            ? Number(Math.min(9.5, Math.max(4.5, 3.0 + rawAlertScore * 2.2)).toFixed(1))
            : (level === 'red' ? 8.2 : 5.4);
        const eventName = String(p.eventname || '').trim();
        const title = eventName
            ? `${typeLabel} ${eventName} — ${shortLocation}`
            : `${level.toUpperCase()} ${typeLabel} Alert — ${shortLocation}`;
        const severityText = String(p.severitydata?.severitytext || '').replace(/\s+/g, ' ').trim();
        const started = p.fromdate ? String(p.fromdate).slice(0, 10) : null;
        const summaryParts = [
            `${level.toUpperCase()} GDACS ${typeLabel.toLowerCase()} alert affecting ${shortLocation}`,
            severityText || null,
            started ? `active since ${started}` : null,
        ].filter(Boolean);
        const snippet = summaryParts.join(' · ') + '.';
        const highlights = [
            `GDACS ${level.toUpperCase()}`,
            typeLabel,
            countryList.length > 2 ? `${countryList.length} countries` : null,
            severityText ? severityText.slice(0, 60) : null,
        ].filter(Boolean);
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
                locationName: shortLocation,
                countryCode: country?.code || null,
                countryName: country?.name || null,
                precision: 'verified-agency',
                evidence: snippet,
                highlights,
                affectedCountries: countryList,
                actors: countryList.length ? countryList.slice(0, 5) : ['GDACS'],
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
        if (!geom || !Array.isArray(geom.coordinates)) continue;
        let lng = NaN, lat = NaN;
        if (geom.type === 'Point') {
            [lng, lat] = geom.coordinates;
        } else if (geom.type === 'Polygon' && Array.isArray(geom.coordinates[0]) && geom.coordinates[0].length) {
            const ring = geom.coordinates[0];
            lng = ring.reduce((sum, pt) => sum + Number(pt[0] || 0), 0) / ring.length;
            lat = ring.reduce((sum, pt) => sum + Number(pt[1] || 0), 0) / ring.length;
        }
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
        const parsedTime = geom.date ? Date.parse(geom.date) : NaN;
        if (!Number.isFinite(parsedTime) || nowMs - parsedTime > maxAgeMs) continue;

        const catTitle = ev.categories?.[0]?.title || 'Natural Event';
        const country = extractCountries(ev.title || '')[0] || findNearest(lat, lng, 800);
        const isSevere = /volcano|storm|flood|cyclone|hurricane|typhoon/i.test(catTitle);
        const magVal = Number(geom.magnitudeValue);
        const magUnit = String(geom.magnitudeUnit || '').trim();
        let score = isSevere ? 5.5 : 4.2;
        if (Number.isFinite(magVal) && /kts?|knots?/i.test(magUnit)) {
            score = magVal >= 115 ? 8.2 : magVal >= 90 ? 7.2 : magVal >= 64 ? 6.2 : 5.5;
        }
        const eventTitle = String(ev.title || `Active ${catTitle}`).trim();
        const magLabel = Number.isFinite(magVal) && magUnit ? `${magVal} ${magUnit}` : null;
        const highlights = [catTitle, magLabel, 'NASA Satellite'].filter(Boolean);
        const sourceUrl = ev.sources?.[0]?.url || ev.link || `https://eonet.gsfc.nasa.gov/api/v3/events/${ev.id}`;
        const snippet = `${eventTitle} — active ${catTitle.toLowerCase()}${magLabel ? ` (${magLabel})` : ''} tracked in ${country?.name || 'region'} via NASA EONET telemetry.`;

        items.push({
            title: eventTitle,
            snippet,
            url: sourceUrl,
            source: 'NASA EONET',
            language: 'English',
            pubDate: new Date(parsedTime).toISOString(),
            lat,
            lng,
            _geocoded: true,
            _authoritative: true,
            _provider: 'nasa-eonet',
            _structured: {
                category: 'Disaster',
                score,
                locationName: country?.name || 'Open Sea',
                countryCode: country?.code || 'OC',
                countryName: country?.name || 'Open Sea',
                precision: 'verified-sensor',
                evidence: snippet,
                highlights,
                actors: country?.isOcean ? ['NASA EONET'] : [country?.name, 'NASA EONET'].filter(Boolean),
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
