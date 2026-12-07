'use strict';

/**
 * geocoding.js — Optional Google Geocoding API integration (fail-open, SQLite-cached)
 */

const db = require('./db');

const GEOCODE_URL = 'https://maps.googleapis.com/maps/api/geocode/json';

function getApiKey() { return process.env.GOOGLE_MAPS_API_KEY || ''; }
function getDailyBudget() { return Math.max(1, parseInt(process.env.GEOCODE_DAILY_BUDGET || '2500', 10) || 2500); }

const _memCache = new Map();
const _inFlight = new Map();

let _callsToday = 0;
let _budgetDay = new Date().toISOString().slice(0, 10);

function _checkBudgetReset() {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== _budgetDay) {
        _budgetDay = today;
        _callsToday = 0;
    }
    const saved = db.getState('geocodeBudget', null);
    if (saved?.day === today) _callsToday = Math.max(_callsToday, saved.calls);
}

function normalizeQuery(placeName, countryName) {
    return `${placeName}, ${countryName}`.toLowerCase().trim();
}

async function geocodePlace(placeName, countryName, countryCode) {
    const apiKey = getApiKey();
    if (!apiKey || !placeName || !countryName) return null;

    const query = normalizeQuery(placeName, countryName);
    if (_memCache.has(query)) return _memCache.get(query);
    if (_inFlight.has(query)) return _inFlight.get(query);

    const cached = db.getCachedGeocode(query);
    if (cached !== undefined) {
        const value = cached.found ? { lat: cached.lat, lng: cached.lng, formattedAddress: cached.formattedAddress } : null;
        _memCache.set(query, value);
        return value;
    }

    _checkBudgetReset();
    const dailyBudget = getDailyBudget();
    if (_callsToday >= dailyBudget) {
        console.warn(`[geocoding] Daily budget (${dailyBudget}) exhausted — falling back for "${query}"`);
        return null;
    }

    const promise = _fetchGeocode(query, countryCode, apiKey).finally(() => _inFlight.delete(query));
    _inFlight.set(query, promise);
    return promise;
}

async function _fetchGeocode(query, countryCode, apiKey) {
    _callsToday++;
    db.setState('geocodeBudget', { day: _budgetDay, calls: _callsToday });
    const url = `${GEOCODE_URL}?address=${encodeURIComponent(query)}&key=${encodeURIComponent(apiKey)}${countryCode && countryCode.length === 2 ? '&components=country:' + encodeURIComponent(countryCode) : ''}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);

    try {
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();

        if (data.status === 'OVER_QUERY_LIMIT' || data.status === 'REQUEST_DENIED') {
            console.error(`[geocoding] API error for "${query}": ${data.status} — ${data.error_message || ''}`);
            return null;
        }

        if (data.status === 'ZERO_RESULTS') {
            db.setCachedGeocode(query, null);
            _memCache.set(query, null);
            return null;
        }

        if (data.status !== 'OK' || !data.results?.length) return null;
        const top = data.results[0];
        const foundCountry = top.address_components?.find(c => c.types?.includes('country'))?.short_name;
        if (top.partial_match || (countryCode && countryCode.length === 2 && foundCountry && foundCountry !== countryCode)) {
            // Cache negative match so we don't re-bill the same ambiguous place on every 10-min cycle
            db.setCachedGeocode(query, null);
            _memCache.set(query, null);
            return null;
        }

        const result = {
            lat: top.geometry.location.lat,
            lng: top.geometry.location.lng,
            formattedAddress: top.formatted_address,
        };
        db.setCachedGeocode(query, result);
        _memCache.set(query, result);
        return result;
    } catch (e) {
        console.error(`[geocoding] Lookup failed for "${query}": ${e.cause?.code || e.message}`);
        return null;
    } finally { clearTimeout(timer); }
}

function isEnabled() { return !!getApiKey(); }

function getStatus() {
    _checkBudgetReset();
    return {
        enabled: isEnabled(),
        callsToday: _callsToday,
        dailyBudget: getDailyBudget(),
        memCacheSize: _memCache.size,
    };
}

module.exports = { geocodePlace, isEnabled, getStatus };
