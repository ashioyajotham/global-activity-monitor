'use strict';
const { extractCountries, findNearest } = require('./countries-data');
const THEME_GROUPS = [
    {
        id: 'armed-conflict',
        label: 'Armed Conflict & Military',
        geoQuery: 'killed OR airstrike OR shelling OR bombing OR missile strike OR troops deployed',
        docQuery: 'killed OR airstrike OR shelling OR bombing OR missile strike OR troops deployed',
    },
    {
        id: 'humanitarian-disaster',
        label: 'Humanitarian & Disasters',
        geoQuery: 'humanitarian crisis OR famine OR refugee OR mass evacuation OR earthquake OR flooding',
        docQuery: 'humanitarian crisis OR famine OR refugee OR mass evacuation OR earthquake OR flooding',
    },
    {
        id: 'civil-unrest',
        label: 'Civil Unrest & Coups',
        geoQuery: 'protest OR riot OR uprising OR coup OR martial law OR state of emergency',
        docQuery: 'protest OR riot OR uprising OR coup OR martial law OR state of emergency',
    },
    {
        id: 'security-diplomacy',
        label: 'Security & Diplomacy',
        geoQuery: 'sanctions OR ceasefire OR peace talks OR nuclear weapon OR terrorist attack',
        docQuery: 'sanctions OR ceasefire OR peace talks OR nuclear weapon OR terrorist attack',
    },
];

// ═══════════════════════════════════════════════════════
// GDELT ENDPOINT BUILDERS
// ═══════════════════════════════════════════════════════

function formatGdeltQuery(query) {
    return '(' + query.split(' OR ').map(term => term.includes(' ') ? '"' + term + '"' : term).join(' OR ') + ')';
}

function buildGeoQuery(query) {
    // GEO 2.0 API: mode=PointData returns GeoJSON point features
    return `https://api.gdeltproject.org/api/v2/geo/geo?query=${encodeURIComponent(formatGdeltQuery(query))}&mode=PointData&format=GeoJSON`;
}

function buildDocQuery(query, maxRecords = 75) {
    // DOC 2.0 API: mode=artlist returns article list as JSON; filter to English upstream
    return `https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(formatGdeltQuery(query) + ' sourcelang:english')}&mode=artlist&timespan=24h&maxrecords=${maxRecords}&format=json&sort=datedesc`;
}

// ═══════════════════════════════════════════════════════
// PARSERS — tag events with retrieval provenance only
// ═══════════════════════════════════════════════════════

function parseGeoResponse(geojson, themeGroup) {
    if (!geojson?.features) return [];
    return geojson.features
        .filter(f => f.geometry?.coordinates)
        .filter(f => {
            const [lng, lat] = f.geometry.coordinates;
            return !(lat === 0 && lng === 0) && !(Math.abs(lat) < 0.01 && Math.abs(lng) < 0.01);
        })
        .map(f => {
            const [lng, lat] = f.geometry.coordinates;
            const props = f.properties || {};
            let url = props.url || '', name = props.name || '';
            if (!url && props.html) { const m = props.html.match(/href="([^"]+)"/); if (m) url = m[1]; }
            if (!name && props.html) name = props.html.replace(/<[^>]+>/g, '').trim();
            return {
                lat, lng, name, url,
                source: 'gdelt-geo',
                tone: props.tone ?? 0,
                _isGdelt: true,
                _themeId: themeGroup.id,
            };
        });
}

function parseDocResponse(data, themeGroup) {
    if (!data?.articles) return [];
    return data.articles.map(art => {
        const countries = extractCountries(art.title || '');
        const primary = countries[0] || null;
        return {
            title: art.title || '', url: art.url || '', source: art.domain || 'unknown',
            sourceCountry: art.sourcecountry || '', language: art.language || '',
            lat: primary?.lat ?? null, lng: primary?.lng ?? null,
            countryName: primary?.name || null, allCountries: countries.map(c => c.name),
            tone: 0, observedAt: parseSeenDate(art.seendate), _isGdelt: false, _isDoc: true,
            _themeId: themeGroup.id,
        };
    });
}


function parseSeenDate(value) {
    if (!value) return null;
    const m = String(value).match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
    return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z` : null;
}
const { runPipeline } = require('./pipeline');
function discoverSituations(events, options) { return runPipeline(events, options).situations; }
module.exports = { THEME_GROUPS, buildGeoQuery, buildDocQuery, parseGeoResponse, parseDocResponse,
    extractCountries, findNearest, discoverSituations };
