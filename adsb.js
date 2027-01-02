'use strict';

/**
 * adsb.js — Keyless Live Military ADS-B Telemetry Proxy & Role Classifier
 *
 * Queries open readsb/tar1090 v2 military feeds (primary: opendata.adsb.fi,
 * failover: api.adsb.lol) through a single shared 45-second global cache so
 * browser clients never trigger CORS errors or exceed community rate limits.
 *
 * Honest OSINT caveat: combat strike sorties typically fly with ADS-B
 * transponders off; this feed surfaces operational enablers (tankers, ISR,
 * AWACS, UAVs, strategic/tactical airlift, maritime patrol, rotorcraft).
 */

const PROVIDERS = [
    { name: 'adsb.fi', url: 'https://opendata.adsb.fi/api/v2/mil' },
    { name: 'adsb.lol', url: 'https://api.adsb.lol/v2/mil' },
];

const DEFAULT_CACHE_TTL_MS = 45 * 1000;
const DEFAULT_STALE_MAX_MS = 5 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 8000;
const DEFAULT_RADIUS_KM = 550;
const MIN_RADIUS_KM = 150;
const MAX_RADIUS_KM = 900;
const MAX_ANCHORS = 10;
const MAX_RETURNED = 40;

const ROLE_PRIORITY = {
    'ISR / AWACS': 1,
    'UAV / Drone': 2,
    'Tanker': 3,
    'Combat / Strike': 4,
    'Strategic Airlift': 5,
    'Tactical Airlift': 6,
    'Helicopter': 7,
    'Gov / Support': 8,
    'Military': 9,
};

function haversineKm(lat1, lng1, lat2, lng2) {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLng = (lng2 - lng1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) ** 2 +
        Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function classifyAircraftRole(ac) {
    const t = String(ac?.t || ac?.icaoType || '').trim().toUpperCase();
    const desc = String(ac?.desc || '').trim();
    const cat = String(ac?.category || '').trim().toUpperCase();

    if (
        cat === 'B6' ||
        /^(?:Q4|RQ4|MQ9|MQ1|MQ4[A-Z]?|HRON|HERM|TB2|AKNC|PRED|REAP|GHWK|UAV|DRON)$/.test(t) ||
        /\b(?:unmanned|uav|uas|drone|global\s+hawk|reaper|predator|heron|hermes|bayraktar|triton)\b/i.test(desc)
    ) {
        return 'UAV / Drone';
    }

    if (
        /^(?:K35[A-Z0-9]?|KC10|KC46|KDC1|KC30|KC39|IL78|VC10|MRTT)$/.test(t) ||
        /\b(?:stratotanker|tanker|mrtt|extender|pegasus|voyager|refuel)/i.test(desc)
    ) {
        return 'Tanker';
    }

    if (
        /^(?:R135|E3[A-Z0-9]{0,2}|E2[A-Z]?|E6[A-Z]?|E8[A-Z]?|E737|E767|P8[A-Z]?|P3[A-Z]?|EP3|U2|A50|IL20|IL22|S100|RC26|RC12|MC12|EO5|C135)$/.test(t) ||
        /\b(?:awacs|sentry|hawkeye|poseidon|rivet\s+joint|reconnaissance|surveillance|maritime\s+patrol|early\s+warning|sigint|elint|sentinel|wedgetail|orion|dragon\s+lady|global\s+eye)\b/i.test(desc)
    ) {
        return 'ISR / AWACS';
    }

    if (
        /^(?:F1[4568][A-Z]?|FA18|F22|F35|EUFI|RFAL|GRPN|TOR|MIR2|MIRA|SU2[457]|SU3[045]|SU57|MG29|MG31|MG21|A10|B1|B2|B52|TU95|TU16|TU22|HAWK|M346|T38|L39|L159|KFIR|JF17|J10|J11|J16|J20|AV8B|HAR|AT27|A29|T6|PC21)$/.test(t) ||
        /\b(?:fighter|bomber|strike\s+eagle|viper|falcon|hornet|raptor|lightning\s+ii|typhoon|eurofighter|rafale|gripen|tornado|flanker|fulcrum|frogfoot|warthog|stratofortress|lancer|spirit)\b/i.test(desc)
    ) {
        return 'Combat / Strike';
    }

    if (
        /^(?:C17|C5M?|A400|IL76|A124|AN12|AN22|Y20)$/.test(t) ||
        /\b(?:globemaster|galaxy|atlas|candid|ruslan|strategic\s+airlift)\b/i.test(desc)
    ) {
        return 'Strategic Airlift';
    }

    if (
        /^(?:C130|C30J|C295|CN35|C27J|C160|C2|C212|AN26|AN32|DHC6|DHC5|SH36)$/.test(t) ||
        /\b(?:hercules|spartan|transall|c-?295|cn-?235|tactical\s+transport)\b/i.test(desc)
    ) {
        return 'Tactical Airlift';
    }

    if (
        cat === 'A7' ||
        /^(?:H60|UH60|MH60|SH60|S70|H47|CH47|AH64|H53|CH53|MH53|NH90|EC25|EC72|AS32|AS33|MI8|MI17|MI24|MI28|MI35|KA52|H145|H135|AW13|A139|A109|A149|AW10|EH10|B412|B212|UH1|V22|MV22|CV22|PUMA|LYNX|GAZL)$/.test(t) ||
        /\b(?:helicopter|black\s+hawk|chinook|apache|osprey|seahawk|super\s+stallion|puma|cougar|merlin|wildcat|mi-?\d+)\b/i.test(desc)
    ) {
        return 'Helicopter';
    }

    if (
        /^(?:VC25|C32|C40|C37|C21|C12|E4B?|B742|B73[78]|B752|B76[234]|B77W|A31[89]|A32[01]|A33[023]|A34[035]|GLF[456]|GLEX|GL5T|GL7T|CL60|CL35|CRJ[279]|F2TH|F900|FA7X|FA8X|LJ\d{2}|BE20|BE30|B350|PC12|C56X|C680|C550|E135|E145)$/.test(t) ||
        /\b(?:government|air\s+force\s+one|vip|executive|business\s+jet|regional\s+jet)\b/i.test(desc)
    ) {
        return 'Gov / Support';
    }

    return 'Military';
}

function normalizeAircraft(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const lat = Number(raw.lat);
    const lng = Number(raw.lon ?? raw.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;

    const hex = String(raw.hex || '').trim().toLowerCase();
    if (!hex) return null;
    const flight = String(raw.flight || '').trim();
    const reg = String(raw.r || '').trim() || null;
    const icaoType = String(raw.t || '').trim().toUpperCase() || null;
    const desc = String(raw.desc || '').trim() || null;
    const operator = String(raw.ownOp || '').trim() || null;
    const onGround = raw.alt_baro === 'ground';
    const rawAlt = onGround ? 0 : Number(raw.alt_baro ?? raw.alt_geom);
    const altFt = Number.isFinite(rawAlt) ? Math.round(rawAlt) : null;
    const rawGs = Number(raw.gs);
    const speedKt = Number.isFinite(rawGs) ? Math.round(rawGs) : null;
    const rawTrack = Number(raw.track ?? raw.true_heading);
    const track = Number.isFinite(rawTrack) ? ((Math.round(rawTrack) % 360) + 360) % 360 : null;
    const squawk = String(raw.squawk || '').trim() || null;
    const rawSeen = Number(raw.seen);
    const seenSec = Number.isFinite(rawSeen) ? Number(rawSeen.toFixed(1)) : null;

    return {
        hex,
        callsign: flight || reg || hex.toUpperCase(),
        reg,
        icaoType,
        desc,
        operator,
        role: classifyAircraftRole(raw),
        lat: Number(lat.toFixed(4)),
        lng: Number(lng.toFixed(4)),
        altFt,
        onGround,
        speedKt,
        track,
        squawk,
        seenSec,
    };
}

function parsePointsParam(query = {}) {
    const anchors = [];
    const pushPoint = (latRaw, lngRaw) => {
        const lat = Number(latRaw);
        const lng = Number(lngRaw);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return false;
        anchors.push({ lat, lng });
        return true;
    };

    if (typeof query.points === 'string' && query.points.trim()) {
        const parts = query.points.split(';').map(s => s.trim()).filter(Boolean).slice(0, MAX_ANCHORS);
        for (const part of parts) {
            const [la, lo] = part.split(',');
            if (!pushPoint(la, lo)) return null;
        }
    } else if (query.lat != null && query.lng != null) {
        if (!pushPoint(query.lat, query.lng)) return null;
    }

    return anchors.length ? anchors : null;
}

function clampRadiusKm(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n)) return DEFAULT_RADIUS_KM;
    return Math.max(MIN_RADIUS_KM, Math.min(MAX_RADIUS_KM, Math.round(n)));
}

function createAdsbClient({
    fetchImpl = fetch,
    now = () => Date.now(),
    cacheTtlMs = DEFAULT_CACHE_TTL_MS,
    staleMaxMs = DEFAULT_STALE_MAX_MS,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    providers = PROVIDERS,
} = {}) {
    let cache = null; // { fetchedAtMs, fetchedAt, provider, aircraft }
    let inFlight = null;

    async function fetchFromUpstream() {
        const headers = {
            'User-Agent': 'global-activity-monitor/2.0 (OSINT watch floor)',
            Accept: 'application/json',
        };
        const errors = [];
        for (const p of providers) {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), timeoutMs);
            try {
                const res = await fetchImpl(p.url, { headers, signal: ctrl.signal });
                if (!res.ok) {
                    errors.push(`${p.name}: HTTP ${res.status}`);
                    continue;
                }
                const json = await res.json();
                const list = Array.isArray(json?.ac) ? json.ac : null;
                if (!list) {
                    errors.push(`${p.name}: invalid payload`);
                    continue;
                }
                const aircraft = list.map(normalizeAircraft).filter(Boolean);
                const fetchedAtMs = now();
                cache = {
                    fetchedAtMs,
                    fetchedAt: new Date(fetchedAtMs).toISOString(),
                    provider: p.name,
                    aircraft,
                };
                return { ...cache, cached: false, stale: false };
            } catch (err) {
                errors.push(`${p.name}: ${err?.name === 'AbortError' ? 'timeout' : (err?.message || 'fetch failed')}`);
            } finally {
                clearTimeout(timer);
            }
        }
        const err = new Error(errors.join('; ') || 'ADS-B upstream unavailable');
        err.upstreamErrors = errors;
        throw err;
    }

    async function getGlobalSnapshot({ force = false } = {}) {
        const currentMs = now();
        if (!force && cache && (currentMs - cache.fetchedAtMs) < cacheTtlMs) {
            return { ...cache, cached: true, stale: false };
        }
        if (inFlight) return inFlight;

        inFlight = (async () => {
            try {
                return await fetchFromUpstream();
            } catch (err) {
                if (cache && (now() - cache.fetchedAtMs) <= staleMaxMs) {
                    return { ...cache, cached: true, stale: true, warning: err.message };
                }
                throw err;
            } finally {
                inFlight = null;
            }
        })();
        return inFlight;
    }

    async function queryTheaterAircraft({ points, radiusKm = DEFAULT_RADIUS_KM, force = false } = {}) {
        const anchors = Array.isArray(points) ? points.filter(p => Number.isFinite(p?.lat) && Number.isFinite(p?.lng)).slice(0, MAX_ANCHORS) : [];
        if (!anchors.length) {
            const err = new Error('At least one valid coordinate anchor is required');
            err.status = 400;
            throw err;
        }
        const radius = clampRadiusKm(radiusKm);

        let snap;
        try {
            snap = await getGlobalSnapshot({ force });
        } catch (err) {
            return {
                available: false,
                provider: null,
                fetchedAt: new Date(now()).toISOString(),
                cached: false,
                stale: false,
                radiusKm: radius,
                globalMilCount: 0,
                matchedCount: 0,
                byRole: {},
                aircraft: [],
                error: err.message,
            };
        }

        const matched = [];
        for (const ac of snap.aircraft) {
            let minDist = Infinity;
            for (const pt of anchors) {
                const d = haversineKm(ac.lat, ac.lng, pt.lat, pt.lng);
                if (d < minDist) minDist = d;
            }
            if (minDist <= radius) {
                matched.push({ ...ac, distanceKm: Math.round(minDist) });
            }
        }

        matched.sort((a, b) =>
            (ROLE_PRIORITY[a.role] || 99) - (ROLE_PRIORITY[b.role] || 99) ||
            a.distanceKm - b.distanceKm ||
            a.hex.localeCompare(b.hex)
        );

        const byRole = {};
        for (const ac of matched) byRole[ac.role] = (byRole[ac.role] || 0) + 1;

        return {
            available: true,
            provider: snap.provider,
            fetchedAt: snap.fetchedAt,
            cached: snap.cached,
            stale: snap.stale,
            ...(snap.warning ? { warning: snap.warning } : {}),
            radiusKm: radius,
            globalMilCount: snap.aircraft.length,
            matchedCount: matched.length,
            byRole,
            aircraft: matched.slice(0, MAX_RETURNED),
        };
    }

    return { getGlobalSnapshot, queryTheaterAircraft, resetCache() { cache = null; } };
}

module.exports = {
    PROVIDERS,
    ROLE_PRIORITY,
    DEFAULT_RADIUS_KM,
    classifyAircraftRole,
    normalizeAircraft,
    parsePointsParam,
    clampRadiusKm,
    createAdsbClient,
};
