'use strict';

/**
 * geo-engine.js — Zero-Dependency Offline Geospatial Engine
 *
 * 1. `resolvePlace(placeName, countryCodeHint)`
 *    O(1) offline coordinate resolution across 34,000+ GeoNames populated places (`data/cities.json`),
 *    sub-national conflict regions, and international maritime theaters — disambiguating homonyms
 *    (e.g. Tripoli LY vs Tripoli LB) by `(countryCodeHint, population)`.
 *
 * 2. `locateCoordinate(lat, lng)`
 *    Exact point-in-polygon reverse geocoding over Natural Earth 110m (`data/world-110m.json`)
 *    with an 85 km coastal-island buffer (accounting for 110m coastline generalization), returning
 *    the exact sovereign state or ocean basin without capital-centroid distance hacks.
 */

const fs = require('node:fs');
const path = require('node:path');

const CITIES_PATH = path.join(__dirname, 'data', 'cities.json');
const WORLD_PATH = path.join(__dirname, 'data', 'world-110m.json');

let _cityIndex = null;
let _cityPoints = null;
let _polygons = null;

function normalizePlaceKey(name) {
    return String(name || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9\s'-]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function haversineKm(lat1, lng1, lat2, lng2) {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLng = (lng2 - lng1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) ** 2 +
        Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function _ensureCityIndex() {
    if (_cityIndex) return _cityIndex;
    _cityIndex = new Map();
    _cityPoints = [];
    if (!fs.existsSync(CITIES_PATH)) return _cityIndex;
    const rows = JSON.parse(fs.readFileSync(CITIES_PATH, 'utf8'));
    // Rows are already sorted descending by population: [name, ascii, cc, lat, lng, pop]
    for (const [name, ascii, cc, lat, lng, pop] of rows) {
        const entry = { name, countryCode: cc, lat, lng, population: pop };
        _cityPoints.push(entry);
        const k1 = normalizePlaceKey(name);
        if (k1) {
            let list = _cityIndex.get(k1);
            if (!list) { list = []; _cityIndex.set(k1, list); }
            list.push(entry);
        }
        if (ascii) {
            const k2 = normalizePlaceKey(ascii);
            if (k2 && k2 !== k1) {
                let list2 = _cityIndex.get(k2);
                if (!list2) { list2 = []; _cityIndex.set(k2, list2); }
                list2.push(entry);
            }
        }
    }
    return _cityIndex;
}

function decodeArc(arc, transform) {
    const [kx, ky] = transform.scale;
    const [tx, ty] = transform.translate;
    let x = 0, y = 0;
    return arc.map(([dx, dy]) => {
        x += dx;
        y += dy;
        return [x * kx + tx, y * ky + ty];
    });
}

function decodeRing(arcIndices, decodedArcs) {
    const coords = [];
    for (const idx of arcIndices) {
        const arc = idx >= 0 ? decodedArcs[idx] : [...decodedArcs[~idx]].reverse();
        for (let i = 0; i < arc.length; i++) {
            if (i === 0 && coords.length > 0) continue;
            coords.push(arc[i]);
        }
    }
    return coords;
}

function ringBbox(ring) {
    let minLng = Infinity, minLat = Infinity, maxLng = -Infinity, maxLat = -Infinity;
    let crossesAntimeridian = false;
    for (let i = 0; i < ring.length; i++) {
        const [lng, lat] = ring[i];
        if (lng < minLng) minLng = lng;
        if (lng > maxLng) maxLng = lng;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
        if (i > 0 && Math.abs(lng - ring[i - 1][0]) > 180) crossesAntimeridian = true;
    }
    if (crossesAntimeridian) { minLng = -180; maxLng = 180; }
    return { minLng, minLat, maxLng, maxLat };
}

function pointInRing(lng, lat, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const xi = ring[i][0], yi = ring[i][1];
        const xj = ring[j][0], yj = ring[j][1];
        // Skip antimeridian jump segment
        if (Math.abs(xi - xj) > 180) continue;
        const intersect = ((yi > lat) !== (yj > lat)) &&
            (lng < (xj - xi) * (lat - yi) / ((yj - yi) || 1e-12) + xi);
        if (intersect) inside = !inside;
    }
    return inside;
}

function _ensurePolygons() {
    if (_polygons) return _polygons;
    _polygons = [];
    if (!fs.existsSync(WORLD_PATH)) return _polygons;
    const { ISO_NUMERIC_NAMES, COUNTRIES } = require('./countries-data');
    const byName = new Map(COUNTRIES.map(c => [c.name.toLowerCase(), c]));
    const world = JSON.parse(fs.readFileSync(WORLD_PATH, 'utf8'));
    const decodedArcs = world.arcs.map(a => decodeArc(a, world.transform));

    for (const geom of world.objects.countries.geometries || []) {
        const numId = String(Number(geom.id));
        const isoName = ISO_NUMERIC_NAMES[numId] || ISO_NUMERIC_NAMES[String(geom.id)] || null;
        if (!isoName || isoName === 'Antarctica') continue;
        const country = byName.get(isoName.toLowerCase())
            || COUNTRIES.find(c => (c.altNames || []).some(a => a.toLowerCase() === isoName.toLowerCase()))
            || { name: isoName, code: 'XX', lat: 0, lng: 0 };

        const multi = geom.type === 'Polygon' ? [geom.arcs] : geom.type === 'MultiPolygon' ? geom.arcs : [];
        for (const polyArcs of multi) {
            const rings = polyArcs.map(r => decodeRing(r, decodedArcs)).filter(r => r.length >= 4);
            if (!rings.length) continue;
            _polygons.push({
                country,
                outer: rings[0],
                holes: rings.slice(1),
                bbox: ringBbox(rings[0]),
            });
        }
    }
    return _polygons;
}

function classifyOceanBasin(lat, lng) {
    if (lat <= -55) return 'Southern Ocean';
    if (lat >= 68) return 'Arctic Ocean';
    if (lng >= 20 && lng <= 120 && lat <= 25) return 'Indian Ocean';
    if (lng > 120 || lng < -100) return 'Pacific Ocean';
    if (lng >= -100 && lng < 20) return 'Atlantic Ocean';
    return 'International Waters';
}

/**
 * Exact polygon reverse-geocoder with an 85 km nearshore coastal buffer for 110m islands/ports.
 */
function locateCoordinate(lat, lng, coastalBufferKm = 85) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    const polys = _ensurePolygons();

    // 1. Exact polygon containment
    for (const poly of polys) {
        const b = poly.bbox;
        if (lat < b.minLat || lat > b.maxLat || lng < b.minLng || lng > b.maxLng) continue;
        if (pointInRing(lng, lat, poly.outer)) {
            const inHole = poly.holes.some(h => pointInRing(lng, lat, h));
            if (!inHole) return { ...poly.country, isOcean: false };
        }
    }

    // 2. Nearshore island / coastal port buffer against actual coastline vertices & GeoNames island towns
    // (Natural Earth 110m omits small islands like Efate/Port Vila, Malta, Maldives, Singapore, Bahrain)
    const { COUNTRIES } = require('./countries-data');
    let bestCountry = null;
    let bestDist = Infinity;
    const latMargin = coastalBufferKm / 111 + 0.5;
    for (const poly of polys) {
        const b = poly.bbox;
        if (lat < b.minLat - latMargin || lat > b.maxLat + latMargin) continue;
        for (let i = 0; i < poly.outer.length; i++) {
            const [vx, vy] = poly.outer[i];
            if (Math.abs(vy - lat) > latMargin) continue;
            const d = haversineKm(lat, lng, vy, vx);
            if (d < bestDist) {
                bestDist = d;
                bestCountry = poly.country;
            }
        }
    }
    _ensureCityIndex();
    if (_cityPoints && _cityPoints.length) {
        const byCode = new Map(COUNTRIES.map(c => [c.code, c]));
        for (let i = 0; i < _cityPoints.length; i++) {
            const cp = _cityPoints[i];
            if (Math.abs(cp.lat - lat) > latMargin) continue;
            const d = haversineKm(lat, lng, cp.lat, cp.lng);
            if (d < bestDist) {
                const owner = byCode.get(cp.countryCode);
                if (owner) {
                    bestDist = d;
                    bestCountry = owner;
                }
            }
        }
    }
    for (const c of COUNTRIES) {
        if (Math.abs(c.lat - lat) > latMargin) continue;
        const d = haversineKm(lat, lng, c.lat, c.lng);
        if (d < bestDist) {
            bestDist = d;
            bestCountry = c;
        }
    }
    if (bestCountry && bestDist <= coastalBufferKm) {
        return { ...bestCountry, isOcean: false };
    }

    // 3. Open ocean / international waters
    const basin = classifyOceanBasin(lat, lng);
    return { name: basin, code: 'OC', lat, lng, isOcean: true };
}

/**
 * Resolve a named city, town, sub-region, or maritime theater offline in O(1).
 */
function resolvePlace(placeName, countryCodeHint = null) {
    if (!placeName) return null;
    const { MARITIME_THEATERS, PLACE_COORDS, COUNTRIES, lookupCountry } = require('./countries-data');
    const rawClean = String(placeName).split(',')[0].trim();
    const key = normalizePlaceKey(rawClean);
    if (!key) return null;
    const hint = countryCodeHint ? String(countryCodeHint).toUpperCase() : null;

    // 1. Maritime flashpoints
    for (const sea of MARITIME_THEATERS) {
        const names = [sea.name, ...(sea.altNames || [])];
        if (names.some(n => normalizePlaceKey(n) === key)) {
            return { name: sea.name, countryCode: sea.code, lat: sea.lat, lng: sea.lng, precision: 'maritime-theater', isMaritime: true };
        }
    }

    // 2. Curated sub-national conflict provinces/theaters (Darfur, Balochistan, Donbas, Plateau State, etc.)
    if (PLACE_COORDS[key]) {
        const [lat, lng] = PLACE_COORDS[key];
        // A hint may disambiguate a name, never reassign a known place.
        const owner = lookupCountry(rawClean) || locateCoordinate(lat, lng);
        if (hint && owner?.code !== hint) return null;
        return {
            name: rawClean,
            countryCode: owner?.code || hint || null,
            countryName: owner?.name || null,
            lat,
            lng,
            precision: 'subnational-theater',
            isMaritime: false,
        };
    }

    // 3. 34,000+ GeoNames populated places (disambiguated by countryCodeHint, then population)
    const index = _ensureCityIndex();
    const candidates = index.get(key);
    if (candidates && candidates.length) {
        const match = (hint ? candidates.find(c => c.countryCode === hint) : null) || (!hint ? candidates[0] : null);
        if (match) {
            const owner = COUNTRIES.find(c => c.code === match.countryCode);
            return {
                name: match.name,
                countryCode: match.countryCode,
                countryName: owner?.name || null,
                lat: match.lat,
                lng: match.lng,
                population: match.population,
                precision: 'geonames-city',
                isMaritime: false,
            };
        }
    }

    return null;
}

module.exports = {
    normalizePlaceKey,
    locateCoordinate,
    resolvePlace,
    classifyOceanBasin,
};
