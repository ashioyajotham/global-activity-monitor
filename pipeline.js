'use strict';

const { createHash } = require('node:crypto');
const { attachStorylines, updateTitle, focus } = require('./storylines');
const { extractCountries, extractActors, lookupCountry, countryLexemes, COUNTRIES, isCivilianNationalityMention } = require('./countries-data');
const { resolvePlace } = require('./geo-engine');
const { cosineSimilarity, buildIdfTable, idfCosineSimilarity, clusterTokens, GENERIC_EVENT_STEMS } = require('./embeddings');

const { humanitarianEvidence, policyMeasure, grounded } = require('./event-evidence');
const { extractRecord, contextOnly, retrospectiveCue } = require('./event-record');
const VERSION = 'evidence-v2';
const WINDOW_MS = 24 * 60 * 60 * 1000;
const NEWS_RIVER_WINDOW_MS = 48 * 60 * 60 * 1000;
const ALERT_FRESHNESS_MS = 4 * 60 * 60 * 1000;
const SENSOR_ALERT_FRESHNESS_MS = 6 * 60 * 60 * 1000;
const MEDIA_ICON_RE = /^(?:[🎥📹🎬📺📸📷▶►]\uFE0F?\s*)+/u;
const MEDIA_LEAD_RE = /^(?:(?:[🎥📹🎬📺📸📷▶►]\uFE0F?\s*)+)?(?:(?:WATCH\s+LIVE|LIVE\s+VIDEO|IN\s+VIDEO|IN\s+PICTURES|WATCH|VIDEO|PHOTOS?|LISTEN|AUDIO|CLIPS?)\s*[:\-–—|]\s*)/iu;
const MEDIA_URL_RE = /\/(?:videos?|watch|av|gallery|clips?)\//i;

const hash = value => createHash('sha256').update(value).digest('hex').slice(0, 24);
const clean = value => String(value || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const tokens = text => clean(text).toLowerCase().match(/[a-z0-9]+/g) || [];

function canonicalUrl(value) {
    try {
        const url = new URL(value);
        if (!['https:', 'http:'].includes(url.protocol)) return '';
        url.hash = '';
        for (const key of [...url.searchParams.keys()]) {
            if (/^(utm_|fbclid$|gclid$)/i.test(key)) url.searchParams.delete(key);
        }
        url.searchParams.sort();
        return url.href;
    } catch { return ''; }
}

function validDate(value) {
    if (!value) return null;
    const time = Date.parse(value);
    return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

const STOP_WORDS = new Set([
    'the','a','an','in','on','of','to','and','for','with','at','as','by','is','are','was','were','be','been',
    'after','says','said','say','from','over','into','amid','that','this','its','it','has','have','had','will',
    'new','news','report','reports','video','videos','watch','live','updates','latest','today','now','their','his','her',
    'they','who','what','why','how','more','than','about','under','between','against','before','during','through',
    'people','official','officials','local','group','ministry','state','country','region','area',
]);

function titleTerms(text, excluded) {
    return new Set(tokens(text).filter(w => w.length > 2 && !STOP_WORDS.has(w) && !excluded?.has(w)));
}

function termSimilarity(x, y) {
    if (!x.size || !y.size) return 0;
    let overlap = 0;
    for (const word of x) if (y.has(word)) overlap++;
    return overlap / Math.sqrt(x.size * y.size);
}

function similarity(a, b, exclude = []) {
    const excluded = exclude.length ? new Set(exclude.map(w => w.toLowerCase())) : null;
    return termSimilarity(titleTerms(a, excluded), titleTerms(b, excluded));
}

function haversineKm(lat1, lng1, lat2, lng2) {
    if (![lat1, lng1, lat2, lng2].every(Number.isFinite)) return Infinity;
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLng = (lng2 - lng1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function publisherGroup(host) {
    const aliases = {
        'bbc.co.uk': 'bbc', 'bbc.com': 'bbc',
        'apnews.com': 'associatedpress', 'ap.org': 'associatedpress',
        'theguardian.com': 'guardian', 'guardian.co.uk': 'guardian',
    };
    for (const [domain, group] of Object.entries(aliases)) {
        if (host === domain || host.endsWith('.' + domain)) return group;
    }
    const parts = host.split('.');
    const suffix = parts.slice(-2).join('.');
    const compound = new Set([
        'co.uk','org.uk','ac.uk','gov.uk','com.au','co.za','co.ke','co.in','co.il','co.jp','co.nz','co.kr',
        'com.br','com.cn','com.ua','com.tr','com.pk','com.ng','com.eg','com.sa','com.mx','com.ar','com.sg',
    ]);
    return parts.slice(compound.has(suffix) ? -3 : -2).join('.');
}

// Strip secondary diplomatic/medical destination clauses before locating where an incident occurred
const SECONDARY_VENUE_CLAUSES = /\b(?:(?:sought|seeking|receiv(?:ed|ing)|transferred\s+for|flown\s+for)\s+(?:medical\s+)?treatment\s+in|(?:during|at|ahead\s+of|following)\s+(?:talks?|summit|meeting|conference|negotiations?|court|trial|hearing)\s+in)\s+[A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){0,2}/gi;

const NUM_CORE = '(?:\\d{1,6}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozens?|scores?|hundreds?|thousands?)';
const NUM = `(?:(?:at\\s+least|more\\s+than|over|up\\s+to|nearly|about|around|some)\\s+)?${NUM_CORE}`;
const VICTIM_NOUNS = '(?:people|palestinians?|israelis?|ukrainians?|russians?|civilians?|soldiers?|troops?|schoolchildren|children|child|women|woman|men|man|hostages?|foreigners?|miners?|villagers?|residents?|migrants?|protesters?|journalists?|medics?|paramedics?|aid\\s+workers?|fighters?|militants?|rebels?|servicemen|sailors?|pilots?)';

const SLUG_ISO_STOP = new Set([
    'in','at','by','to','of','no','is','as','be','do','it','so','me','my','am','id','or','an','up','on','we','he',
]);
const SOVEREIGN_SLUG_MAP = new Map();
for (const c of COUNTRIES) {
    const code = c.code.toLowerCase();
    SOVEREIGN_SLUG_MAP.set(code, code);
    const single = c.name.toLowerCase();
    if (/^[a-z]+$/.test(single) && single.length >= 3) SOVEREIGN_SLUG_MAP.set(single, code);
    for (const alias of [...(c.abbrevs || []), ...(c.altNames || [])]) {
        const cleanAlias = alias.toLowerCase().replace(/\./g, '');
        if (/^[a-z]+$/.test(cleanAlias) && cleanAlias.length >= 2) SOVEREIGN_SLUG_MAP.set(cleanAlias, code);
    }
}

/**
 * Canonicalizes bilateral/multilateral country tokens inside an incidentKey slug
 * so reversed orders ("us-iran-strikes" vs "iran-us-strikes") produce identical keys.
 */
function canonicalizeIncidentKey(rawKey) {
    if (typeof rawKey !== 'string' || !rawKey.trim()) return null;
    const slug = rawKey.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
    if (!slug) return null;
    const parts = slug.split('-').filter(Boolean);
    const resolveCountryToken = (tok, allowStop) => {
        if (!SOVEREIGN_SLUG_MAP.has(tok)) return null;
        if (tok.length === 2 && SLUG_ISO_STOP.has(tok) && !allowStop) return null;
        return SOVEREIGN_SLUG_MAP.get(tok);
    };
    const out = [];
    for (let i = 0; i < parts.length; ) {
        const firstCode = resolveCountryToken(parts[i], i === 0);
        if (!firstCode) { out.push(parts[i++]); continue; }
        const runCodes = [firstCode];
        let j = i + 1;
        while (j < parts.length) {
            const nextCode = resolveCountryToken(parts[j], false);
            if (!nextCode) break;
            runCodes.push(nextCode);
            j++;
        }
        if (runCodes.length >= 2) out.push(...[...new Set(runCodes)].sort());
        else out.push(parts[i]);
        i = j;
    }
    return out.join('-').slice(0, 64);
}

const COORD_SEP_RE = /^(?:\s*[-/]\s*|\s*,\s*|\s+(?:and|or)\s+|,\s+(?:and|or)\s+)$/i;
const HYPHEN_PARTICIPLE_RE = /^-(?:led|backed|allied|aligned|made|built|linked|owned|flagged|trained|supplied|funded|brokered|mediated|run|based|style|bound)\b/i;
const ATTRIBUTIVE_HEAD_RE = /^(?:'s|’s)?\s+(?:(?:joint|military|air|naval|ground|special|armed|diplomatic|intelligence|nuclear|ballistic|cruise|drone|missile|retaliatory|defensive|offensive)\s+){0,2}(?:embass(?:y|ies)|consulates?|missions?|troops?|forces?|soldiers?|servicemen|personnel|military|army|navy|air\s+force|marines?|guards?|strikes?|air\s?strikes?|attacks?|assaults?|raids?|bombings?|shelling|offensives?|operations?|campaigns?|positions?|bases?|airbases?|outposts?|installations?|facilities?|interests?|assets?|targets?|intelligence|officials?|diplomats?|envoys?|ambassadors?|staff|citizens?|nationals?|warships?|ships?|vessels?|tankers?|carriers?|submarines?|aircraft|warplanes?|jets?|fighters?|bombers?|helicopters?|drones?|missiles?|rockets?|weapons?|munitions?|sanctions?|tariffs?|embargoes?|blockades?)\b/i;

function isAttributiveModifier(text, mentions, idx) {
    const cur = mentions[idx];
    if (cur.isDemonym) return true;
    // Named cities/regions (e.g. "in Gaza raid", "Beirut bombing") denote venues, never foreign actor modifiers.
    if ((cur.specificity || 1) >= 2) return false;
    if (HYPHEN_PARTICIPLE_RE.test(text.slice(cur.endIndex))) return true;
    let end = cur.endIndex;
    for (let j = idx + 1; j < mentions.length; j++) {
        const gap = text.slice(end, mentions[j].firstIndex);
        if (!COORD_SEP_RE.test(gap)) break;
        end = mentions[j].endIndex;
    }
    return ATTRIBUTIVE_HEAD_RE.test(text.slice(end));
}

function extractEventFrame(title, snippet, countries) {
    const rawText = `${title}. ${snippet}`;
    const theaterText = rawText.replace(SECONDARY_VENUE_CLAUSES, ' ');
    const cleanTitleText = title.replace(SECONDARY_VENUE_CLAUSES, ' ');

    const actionMatch = theaterText.match(/\b(air\s?strikes?|drone\s+strikes?|missile\s+strikes?|car\s+bomb|suicide\s+bomb|shelling|bombardment|bombing|bombed|armed\s+clashes?|clashes?|fighting|raids?|strikes?|struck|attacks?|attacked|invades?|invaded|downed|shot\s+down|friendly\s+fire|killed|casualties|evacuat\w*|flood(?:s|ing)?|earthquake|tsunami|wildfire|cyclone|famine|protests?|riots?|coup|sanctions?)\b/i);
    const impactMatch = theaterText.match(new RegExp(`\\b(${NUM})\\s+(?:${VICTIM_NOUNS}\\s+)?(?:killed|dead|deaths?|injured|wounded|missing|displaced|evacuated)\\b`, 'i'))
        || theaterText.match(new RegExp(`\\b(?:kill|kills|killed|leave|leaves|left)\\s+(${NUM})(?:\\s+${VICTIM_NOUNS})?(?:\\s+(?:dead|killed|wounded|injured))?\\b`, 'i'))
        || theaterText.match(/\b(mass casualties|mass displacement|widespread devastation|mass evacuation|state of emergency|humanitarian catastrophe)\b/i);

    // Resolve each source independently. A roundup's second event must not
    // supply a target, country or city upgrade for the first.
    const lead = focus(cleanTitleText);
    const detail = snippet.replace(SECONDARY_VENUE_CLAUSES, ' ')
        .split(/(?:[.!?]\s+(?=[A-Z])|\bmeanwhile\b|,?\s+while\s+)/i, 1)[0];
    const titleCountries = extractCountries(lead, { mentions: true });
    const detailCountries = extractCountries(detail, { mentions: true });
    const targetRe = /\b(?:attacks?|air\s?strikes?|strikes?|struck|invades?|invaded|bomb(?:s|ed|ing)?|shells?|shelling|raids?|hit|hits|downed|targets?|targeted|targeting)\s+(?:on|in|near|across|against|over|off)?\s*(?:the\s+|northern\s+|southern\s+|eastern\s+|western\s+|central\s+)?$/i;
    const prepRe = /\b(?:in|near|around|across|off|over|at)\s+(?:the\s+)?(?:(?:north|south|east|west)ern\s+|central\s+)?$/i;
    function locate(text, mentions, headline) {
        const places = mentions.filter((c, idx) => !isAttributiveModifier(text, mentions, idx));
        const before = c => text.slice(0, c.firstIndex);
        const target = places.find(c => targetRe.test(before(c)));
        if (target) return { place: target, reason: 'action target' };
        const venue = places.find(c => prepRe.test(before(c)));
        if (venue) return { place: venue, reason: 'explicit venue' };
        const local = places.filter(c => c.specificity >= 2);
        if (local.length === 1) return { place: local[0], reason: 'named place' };
        if (headline && places.length && places.every(c => c.code === places[0].code) &&
            !/\b(?:embassy|consulate)\b/i.test(text) &&
            !/^\s+(?:attacks?|strikes?|bombs?|invades?|shells?|hits?|kills?|targets?)\b/i.test(text.slice(places[0].endIndex))) {
            return { place: places[0], reason: 'headline country' };
        }
        return null;
    }
    const primary = locate(lead, titleCountries, true);
    const secondary = locate(detail, detailCountries, false);
    const refinesPrimary = primary && secondary && primary.place.code === secondary.place.code &&
        secondary.place.specificity > primary.place.specificity;
    const decision = refinesPrimary ? secondary : primary || secondary;
    const locationCode = decision?.place.code || null;
    const locationReason = decision ? (decision === primary ? 'Headline' : 'Detail') + ' · ' + decision.reason
        : countries.length ? 'Participants or context only, event location unresolved' : 'No recognized event location';
    let formattedImpact = null;
    if (impactMatch) {
        const rawImp = impactMatch[0].trim();
        const verbFirst = rawImp.match(new RegExp(`^(?:kill|kills|killed|leave|leaves|left)\\s+(${NUM})(?:\\s+(${VICTIM_NOUNS}))?(?:\\s+(dead|killed|wounded|injured))?$`, 'i'));
        if (verbFirst) {
            const countPart = verbFirst[1].trim();
            const stateWord = (verbFirst[3] || 'killed').toLowerCase();
            formattedImpact = `${countPart} ${stateWord}`;
        } else {
            formattedImpact = rawImp;
        }
    }

    const action = actionMatch?.[0]?.toLowerCase() || null;
    const venueCode = primary?.place?.code || locationCode || null;
    return {
        action,
        impact: formattedImpact,
        locationCode,
        place: decision?.place, locationReason, lead, detail,
        participants: [...new Set(
            titleCountries
                .filter(c => !c.isMaritime && !isCivilianNationalityMention(lead, c, { venueCode }))
                .map(c => c.code)
        )],
        evidence: [action, formattedImpact].filter(Boolean),
    };
}

function trimExcerpt(text, start, end) {
    let s = Math.max(0, start), e = Math.min(text.length, end);
    if (s > 0) { const nextSpace = text.indexOf(' ', s); if (nextSpace !== -1 && nextSpace < start + 20) s = nextSpace + 1; }
    if (e < text.length) { const prevSpace = text.lastIndexOf(' ', e); if (prevSpace > end - 20) e = prevSpace; }
    return (s > 0 ? '…' : '') + text.slice(s, e).trim() + (e < text.length ? '…' : '');
}

function stripLeadingTitle(title, snippet) {
    if (!title || !snippet) return snippet || '';
    const words = title.toLowerCase().match(/[a-z0-9]+/g);
    if (!words || words.length < 3) return snippet;
    const pattern = words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^a-z0-9]+');
    return snippet.replace(new RegExp(`^[^a-z0-9]*${pattern}[^a-z0-9]*`, 'i'), '').trim();
}

function headlineCoverage(headline, sentence) {
    const h = new Set(tokens(headline).filter(w => w.length > 2 && !STOP_WORDS.has(w)));
    if (!h.size) return 0;
    const s = new Set(tokens(sentence).filter(w => w.length > 2 && !STOP_WORDS.has(w)));
    const covered = [...h].filter(w => s.has(w)).length;
    return covered / h.size;
}

function normalizeArticle(raw, now = new Date().toISOString()) {
    const rawTitleClean = clean(raw.title || raw.name);
    const hadMediaPrefix = MEDIA_LEAD_RE.test(rawTitleClean) || MEDIA_ICON_RE.test(rawTitleClean);
    const isMediaStub = Boolean(raw._isMediaStub || hadMediaPrefix || MEDIA_URL_RE.test(raw.url || raw.link || ''));
    let title = rawTitleClean
        .replace(MEDIA_ICON_RE, '')
        .replace(/^(?:WATCH\s+LIVE|LIVE\s+VIDEO|IN\s+VIDEO|IN\s+PICTURES|WATCH|VIDEO|PHOTOS?|LISTEN|AUDIO|CLIPS?)\s*[:\-–—|]\s*(?=.{14})/i, '')
        .replace(/^(?:WATCH\s+LIVE|LIVE\s+VIDEO|WATCH|VIDEO)\s+(?=(?:["'‘“]))/i, '')
        .trim();
    if (isMediaStub) {
        const bareQuote = title.match(/^(?:["“‘'])(.{15,})(?:["”’'])$/);
        if (bareQuote && !/["“”]/.test(bareQuote[1])) title = bareQuote[1].trim();
    }
    const snippet = stripLeadingTitle(title, clean(raw.snippet)
        .replace(MEDIA_ICON_RE, '')
        .replace(/^(?:WATCH\s+LIVE|LIVE\s+VIDEO|IN\s+VIDEO|WATCH|VIDEO)\s*[:\-–—|]\s*/i, '')
        .trim());
    const url = canonicalUrl(raw.url || raw.link);
    let publisher = 'unknown';
    if (raw._sourceDomain) publisher = String(raw._sourceDomain).toLowerCase().replace(/^www\./, '');
    else if (url) publisher = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
    const allCountries = extractCountries(`${title} ${snippet}`);
    const frame = extractEventFrame(title, snippet, allCountries);
    const candidate = frame.place;
    const specific = candidate && candidate.specificity > 1;
    const validCoords = Number.isFinite(raw.lat) && Number.isFinite(raw.lng) && Math.abs(raw.lat) <= 90 && Math.abs(raw.lng) <= 180;
    const categories = Array.isArray(raw.categories) ? raw.categories.map(c => clean(c).toLowerCase()).filter(Boolean) : [];
    const authoritative = !!raw._authoritative && !!raw._structured;
    const triage = grounded(raw._triage, { title, snippet }) ? raw._triage : null;

    // Attempt offline GeoNames 34k-city upgrade when headline/snippet names a specific town ("in Pokrovsk", "near Bama")
    // or when a capital/unlisted city matched the local gazetteer without subnational coordinates ("Tehran", "Beirut", "Kyiv").
    let geoNamesUpgrade = null;
    if (candidate && candidate.specificity <= 1) {
        const cleanForPrep = [frame.lead, frame.detail].join(". ");
        const prepRe = /\b(?:in|near|around|at)\s+(?:the\s+(?:town|city|port|village|district|province)\s+of\s+)?([A-Z][A-Za-z'-]+(?:\s+[A-Z][A-Za-z'-]+)?)\b/g;
        for (const m of cleanForPrep.matchAll(prepRe)) {
            const hit = resolvePlace(m[1], candidate.code);
            if (hit && hit.countryCode === candidate.code) { geoNamesUpgrade = hit; break; }
        }
    } else if (candidate && specific && !candidate.hasPlaceCoords && !candidate.isMaritime) {
        const hit = resolvePlace(candidate.matchedTerm, candidate.code);
        if (hit && hit.countryCode === candidate.code) geoNamesUpgrade = hit;
    }

    let location = null;
    let locationSource = 'unresolved';
    if (geoNamesUpgrade) {
        locationSource = 'GeoNames';
        location = {
            country: geoNamesUpgrade.countryCode,
            name: geoNamesUpgrade.name,
            countryName: candidate.name,
            specificity: 3,
            lat: geoNamesUpgrade.lat,
            lng: geoNamesUpgrade.lng,
            precision: geoNamesUpgrade.precision || 'geonames-city',
        };
    } else if (candidate) {
        const useRawGeo = specific && raw._geocoded && validCoords;
        locationSource = useRawGeo ? 'geocoder' : 'local gazetteer';
        const precision = useRawGeo
            ? 'place-candidate'
            : candidate.isMaritime
                ? 'maritime-theater'
                : candidate.hasPlaceCoords
                    ? 'subnational-theater'
                    : 'country-approximate';
        location = {
            country: candidate.code,
            name: specific ? candidate.matchedTerm : candidate.name,
            countryName: candidate.name,
            specificity: candidate.specificity || 1,
            lat: useRawGeo ? raw.lat : candidate.lat,
            lng: useRawGeo ? raw.lng : candidate.lng,
            precision,
        };
    }

    const modelOwner = triage?.locationName && lookupCountry(triage.locationName);
    const actorOnly = !candidate && allCountries.some(c => c.code === triage?.countryCode && c.isDemonym);
    const consistent = !actorOnly && (!modelOwner || modelOwner.code === triage.countryCode) &&
        (!candidate || candidate.code === triage?.countryCode);
    if (authoritative && validCoords) {
        locationSource = 'agency';
        location = {
            country: raw._structured.countryCode || candidate?.code || 'OC',
            name: raw._structured.locationName || candidate?.name || 'Unknown',
            countryName: raw._structured.countryName || candidate?.name || raw._structured.locationName || 'Unknown',
            specificity: 2,
            lat: raw.lat,
            lng: raw.lng,
            precision: raw._structured.precision || 'verified-agency',
        };
    } else if (consistent && triage?.relevant && triage.countryCode && Number.isFinite(triage.lat) && Number.isFinite(triage.lng)) {
        const useGeocoded = raw._geocoded && validCoords;
        locationSource = useGeocoded ? 'geocoder' : 'Gemini place lookup';
        const isSubnational = triage.precision && triage.precision !== 'country-approximate' && triage.precision !== 'unknown';
        location = {
            country: triage.countryCode,
            name: triage.locationName || triage.countryName,
            countryName: triage.countryName,
            specificity: isSubnational || (triage.locationName && triage.locationName.toLowerCase() !== (triage.countryName || '').toLowerCase()) ? 3 : 1,
            lat: useGeocoded ? raw.lat : triage.lat,
            lng: useGeocoded ? raw.lng : triage.lng,
            precision: useGeocoded ? 'place-candidate' : (triage.precision || 'country-approximate'),
        };
    }

    return {
        id: hash(url || `${publisher}:${title.toLowerCase()}`),
        url, title, snippet, publisher,
        source: raw.source || publisher,
        language: raw.language || (raw._isDoc ? 'unknown' : 'English'),
        publishedAt: validDate(raw.publishedAt || raw.pubDate),
        dateSource: raw._dateSource || (raw.publishedAt || raw.pubDate ? 'feed' : null),
        observedAt: validDate(raw.observedAt) || now,
        ingestedAt: now,
        provenance: [authoritative ? (raw._provider || 'agency') : raw._isGdelt ? 'gdelt-geo' : raw._isDoc ? 'gdelt-doc' : 'rss'],
        sourceKind: authoritative ? 'agency' : (raw._sourceKind || (raw._isDoc || raw._isGdelt ? 'web' : 'regional')),
        sourceRegion: raw._sourceRegion || null,
        retrievalThemes: raw._themeId ? [raw._themeId] : [],
        categories,
        geoOnly: !!raw._isGdelt,
        isMediaStub,
        authoritative,
        structured: authoritative ? raw._structured : null,
        triage, locationSource, locationReason: authoritative && validCoords ? 'Agency coordinates'
            : locationSource === 'Gemini place lookup' ? 'Model location' : frame.locationReason,
        participants: frame.participants, route: raw._route || 'local scan',
        embedding: raw.embedding || null,
        countries: allCountries.filter(c => !c.isMaritime).map(c => c.code).sort(),
        actors: extractActors(`${title} ${snippet}`),
        eventFrame: { action: frame.action, impact: frame.impact, locationCode: frame.locationCode, evidence: frame.evidence },
        location,
    };
}

const patterns = {
    sports: /\b(football|soccer|world cup|champions league|premier league|bundesliga|borussia|dortmund|cricket|rugby|tennis|basketball|ice hockey|hockey|olympic|olympics|tournament|goalkeeper|hat.trick|playoffs|taekwondo|gold medal|silver medal|bronze medal|asian games|commonwealth games|world championships?|athletics|boxing|formula 1|f1|grand prix|nba|nfl|nhl|mlb|ufc|golf|marathon|athlete|coach|striker|midfielder|quarterback|matchday|fifa|uefa|fan pressure)\b/i,
    entertainment: /\b(box office|celebrity|album|movie review|film review|horoscope|video game|esports|grammy|oscars?|emmys?|bafta|cinema|netflix|trailer|soundtrack|bestseller|memoir|biography|wild man of cinema|bigfoot|wikipedia)\b/i,
    corporate: /\b(cost-cutting|quarterly earnings|shareholders?|stock price|wall street trading|ticket prices|budget airlines?|mounting debts?|ipo|merger|acquisition|layoffs?|dividend|revenue forecast|upi charges|auto\s?maker|car\s?maker|create and destroy millions of jobs)\b/i,
    nonConflictIncident: /\b(shark|bear|dog|crocodile|alligator|animal|wildlife)\s+attacks?\b|\b(heart|panic|asthma|anxiety)\s+attacks?\b|\b(cyber\s?attacks?|ransomware|ddos|data breach|malware)\b|\b(subway|knife|stabbing|machete)\s+attacks?\b|\b(online abuser|defamation|bus .* veers off road|traffic accident|car (?:accident|crash|drives? off)|drives? off lookout)\b/i,
    metaphorDisaster: /\b(blue|red|political|electoral|media|cultural|economic)\s+(tsunami|earthquake|wildfire|flood)\b|\b(tsunami|flood)\s+of\b/i,
    historical: /\b(anniversary|commemorat\w*|on this day|in (?:19\d\d|20[01]\d)|over a 20[012]\d|history of|historical|decades ago|last month|last year|months ago|years ago|exclusive look .* following|ww2|world war ii)\b/i,
    hypotheticalHeadline: /\b(would be open to|open to attack|backs? joint .* attack|what (?:happens )?if|could .* explode in space)\b/i,
    tensionHeadline: /\b(accuses?|accused|blames?|blamed|warns?|warned|condemns?|condemned|denounces?|summons?|summoned|expels?|expelled|sanctions?|embargo|retaliat\w*|spy agency|espionage|sabotage|(?:blocks?|closes?|shuts?(?:\s+down)?|raids?|storms?|seizes?)\s+(?:[A-Za-z.'-]+\s+){0,3}(?:embass(?:y|ies)|consulates?|diplomatic\s+mission)|(?:severs?|cuts?|suspends?|freezes?)\s+(?:[A-Za-z.'-]+\s+){0,2}diplomatic\s+(?:ties|relations)|recalls?\s+(?:its\s+)?(?:un\s+)?(?:ambassador|envoy)|closes?\s+(?:its\s+)?airspace)\b/i,
    diplomaticHeadline: /\b(strengthen cooperation|boost ties|restore diplomatic ties|diplomatic ties|peace talks|ceasefire talks|sign(?:s|ed)? .* treaty|bilateral talks)\b/i,
    insurgencyContext: /\b(militants?|insurgents?|extremists?|terrorists?|jihadists?|bandits?|gunmen|car bomb|suicide bomb\w*|roadside bomb|ied|hostages?|kidnap\w*|abduct\w*|ambush\w*|mine (?:camp )?attack|attack on .* mine|villages? attacked|attacks? in .* (?:plateau|villages?|communities)|boko haram|al[- ]shabaab|isis|isil|islamic state|bla|baloch liberation)\b/i,
    maritimeInterdictionContext: /\b((?:lpg\s+|oil\s+|cargo\s+)?tanker|merchant\s+(?:ship|vessel)|drug\s+boat|alleged\s+drug\s+boat|smuggling\s+vessel|coast\s+guard|naval\s+interdiction)\b/i,
    opinion: /\b(opinion|editorial|hypothetical|simulation|fictional|novel|commentary|op-ed|tells tucker carlson)\b/i,
    opinionTitle: /^(opinion|editorial|comment|analysis|letters?|review|podcast|what the media|how declassified|inside the secret grand jury)\b/i,
    noisePath: /\/(sport|sports|football|soccer|entertainment|culture|lifestyle|arts|travel|food|film|music|business|autos)\//i,
    opinionPath: /\/(opinion|commentisfree|editorial|op-ed|letters)\//i,
    noiseCategory: /^(sport|sports|football|soccer|entertainment|culture|lifestyle|arts|travel|food|film|music|autos)$/i,
};

const KINETIC_VERBS = '(?:attacks?|attacked|air\\s?strikes?|strikes?|struck|invades?|invaded|bombed|bombing|car\\s+bomb|shell(?:ed|ing)?|drone|missile|raid|clashes?|fighting)';

const RULES = [
    // Tier 1: Lethal / Mass-Casualty Kinetic & Catastrophic Events (continuous scaling around 7.0-9.8)
    ['Armed Conflict', 8, new RegExp(`\\b${KINETIC_VERBS}\\b[^.!?]{0,75}\\b(?<count>${NUM})\\s+(?:${VICTIM_NOUNS}\\s+)?(?<outcome>killed|dead|deaths?|injured|wounded)\\b`, 'i')],
    ['Armed Conflict', 8, new RegExp(`\\b${KINETIC_VERBS}\\b[^.!?]{0,75}\\b(?:kill|kills|killed|leave|leaves|left)\\s+(?<count>${NUM})(?:\\s+${VICTIM_NOUNS})?(?:\\s+(?<outcome>dead|killed|wounded|injured))?\\b`, 'i')],
    ['Armed Conflict', 8, new RegExp(`\\b(?<count>${NUM})\\s+(?:${VICTIM_NOUNS}\\s+)?(?<outcome>killed|dead|deaths?|injured|wounded)\\b[^.!?]{0,75}\\b${KINETIC_VERBS}\\b`, 'i')],
    ['Armed Conflict', 6.8, /\b(?:kills?|killed|eliminates?|eliminated|assassinates?|assassinated)\s+(?:[a-z'-]+\s+){0,4}(?:chief|commander|leader|general|official|soldier|fighter|militant|civilian|child|man|woman|medic|journalist)\b[^.!?]{0,55}\b(?:air\s?strikes?|strikes?|bombing|drone|missile|raid|shelling)\b/i],
    ['Armed Conflict', 6.8, /\b(?:air\s?strikes?|strikes?|bombing|drone|missile|raid|shelling)\b[^.!?]{0,55}\b(?:kills?|killed|eliminates?|eliminated|assassinates?|assassinated)\s+(?:[a-z'-]+\s+){0,4}(?:chief|commander|leader|general|official|soldier|fighter|militant|civilian|child|man|woman|medic|journalist)\b/i],
    ['Humanitarian Crisis', 8, /\b(famine (?:declared|confirmed)|widespread starvation|mass displacement|humanitarian catastrophe)\b/i],
    ['Armed Conflict', 8, /\b(full.scale invasion|sustained (?:airstrikes|shelling|bombardment)|massacre|mass casualties)\b/i],
    ['Disaster', 8, /\b(catastrophic (?:flooding|earthquake|wildfire|cyclone)|widespread devastation)\b/i],

    // Tier 2: Active Kinetic Combat, Insurgency, Maritime/Military Incidents, Disasters, Humanitarian, Coups
    ['Terrorism & Insurgency', 5.5, /\b(car bomb|suicide bomb\w*|roadside bomb|terrorist attack|militant attack|insurgent attack|bandit attack|hostages? (?:taken|held|killed|rescued))\b/i],
    ['Armed Conflict', 5, /\b(air\s?strikes?|shelling|bombardment|armed clashes?|gunbattle|firefight|precision munitions|bomb (?:attack|explodes?|exploded)|gunfire)\b/i],
    ['Armed Conflict', 5, /\b(?:missile|drone|rocket|mortar|artillery|military|militant|rebel|insurgent|terrorist|gunmen|troops?|forces?|idf|rsf|houthis?|hamas|hezbollah)\s+(?:attacks?|strikes?|struck|hit|hits|raids?|assaults?|ambush|bombing)\b/i],
    ['Armed Conflict', 5, /\b(?:attacks?|strikes?|raids?|bombing)\s+(?:on|in|near|hit|target|against)\s+(?:[A-Z][A-Za-z'-]+|(?:lpg\s+|oil\s+)?tanker|ship|vessel|warships?|airbase|military|mine|tower|power\s+(?:plant|grid)|port|airport)\b/i],
    ['Armed Conflict', 5, /\b(?:fir(?:es?|ed)|launch(?:es|ed)?)\s+(?:a\s+|new\s+|retaliatory\s+|joint\s+|military\s+|barrage\s+of\s+)?(?:missiles?|rockets?|drones?|shells?|artillery|campaign|offensive)\s+(?:at|on|into|toward|against)\s+[A-Z][A-Za-z'-]+\b/i],
    ['Armed Conflict', 5, /\b(?:targeted|struck|hit|bombed)\s+in\s+(?:[A-Za-z0-9'.-]+\s+){0,3}(?:air\s?strikes?|strikes?|raids?|bombings?)\b/i],
    ['Military Operations', 5.5, /\b(?:fighter jets?|warplanes?|aircraft|helicopters?|jets?|missiles?|drones?|rockets?)\s+(?:downed|shot down|intercepted)\b|\bair\s+defen[cs]es?\s+(?:intercept\w*|shoot\w*\s+down|down(?:s|ed)?)\b|\bfriendly fire\b/i],
    ['Disaster', 5, /\b(earthquake|tsunami|wildfire|flooding|floods?|cyclone|typhoon|hurricane|mass evacuation|state of emergency)\b/i],
    ['Humanitarian Crisis', 5.5, /\b(?:\d[\d,]*|thousands|tens of thousands|hundreds of thousands)\s+(?:tents?|homes?|shelters?)\s+(?:damaged|destroyed|flooded)\b/i],
    ['Humanitarian Crisis', 5, /\b(refugees?|displace[sd]?|displacement|famine|starvation|humanitarian (?:crisis|emergency)|aid deliveries|relief supplies)\b/i],
    ['Civil Unrest', 5, /\b(violent (?:protests|clashes)|riots?|military coup|coup attempt|martial law)\b/i],

    // Tier 3: Military Posture, Civil Protests, Geopolitical Tension, & Diplomacy (2.0 - 3.0)
    ['Military Operations', 2.5, /\b(troops deployed|military deployment|military operation|missile test|nuclear weapon|uranium enrichment|warships?|(?:navy|naval) (?:expeditionary )?(?:mobile base|vessels?|ships?)\b[^.!?]{0,65}\b(?:operating|deployed|spotted|sighted)|naval defenses?|suspicious package .* barracks)\b/i],
    ['Civil Unrest', 2, /\b(protests?|protesters|demonstrations?|general strike|cracks? down|cracking down|block roads?|delay return to civilian rule)\b/i],
    ['Geopolitical Tension', 2.8, /\b(sanctions?|embargo|summons? .* ambassador|expels? .* diplomat|spy agency|espionage|sabotage|hybrid attacks?)\b/i],
    ['Diplomacy', 2, /\b(ceasefire|peace talks|diplomatic|treaty|(?:appoints?|recalls?|names?) (?:a |new )?ambassadors?|strengthen cooperation|restore .* ties)\b/i],
];

const WORD_NUMBERS = {
    one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    eleven: 11, twelve: 12, dozen: 12, dozens: 24, score: 20, scores: 40,
    hundred: 100, hundreds: 200, thousand: 1000, thousands: 2000,
};

function parseCapturedCount(rawCount) {
    if (!rawCount) return null;
    const digit = String(rawCount).match(/\b(\d{1,6})\b/);
    if (digit) return Number(digit[1]);
    const word = String(rawCount).toLowerCase().match(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozens?|scores?|hundreds?|thousands?)\b/);
    return word ? WORD_NUMBERS[word[1]] || null : null;
}

// Shared by the serving classifier and the offline claim scorer.
function casualtySeverity(count, injuredOnly) {
    const value = injuredOnly ? Math.min(7.2, 5.0 + Math.log10(count + 1) * 0.85)
        : Math.min(9.8, 6.4 + Math.log10(count + 1) * 1.15);
    return Number(value.toFixed(1));
}

function continuousFallbackScore(best) {
    if (best.score === 8 && best.match?.groups) {
        const count = parseCapturedCount(best.match.groups.count);
        const outcome = String(best.match.groups.outcome || 'killed').toLowerCase();
        const isWoundedOnly = outcome === 'injured' || outcome === 'wounded';
        if (count !== null && count > 0) return casualtySeverity(count, isWoundedOnly);
        return 8.0;
    }
    return best.score;
}

function classify(article) {
    const decision = classifyCandidate(article);
    const event = extractRecord(article, decision);
    const result = { ...decision, event };
    if (decision.engine === 'agency') return result;
    // Fresh publication dates do not make the underlying event current.
    const retrospective = retrospectiveCue(article.title);
    if (retrospective && decision.relevance === 'relevant') {
        return { ...result, relevance: 'uncertain', score: null, wireOnly: true,
            event: { ...event, temporality: 'historical', evidence: [...event.evidence.filter(e => e.field !== 'temporality'),
                { field: 'temporality', source: 'title', text: retrospective[0], start: retrospective.index, origin: 'rules' }] },
            reasons: ['retrospective', ...decision.reasons] };
    }
    const blocked = contextOnly(event);
    if (blocked && decision.relevance === 'relevant') {
        return { ...result, relevance: 'uncertain', score: null, category: null,
            reasons: ['event-context-only', ...decision.reasons] };
    }
    // A public review is a current development, even if the contemplated action never happens.
    const review = event.evidence.find(e => e.field === 'development' && e.origin === 'rules');
    if (!blocked && event.development === 'review' && review && !article.geoOnly &&
        (decision.relevance === 'relevant' || decision.reasons.includes('insufficient-event-context')) &&
        !/\b(?:killed|wounded|injured)\b/i.test(article.title)) {
        return { ...result, engine: 'rules', category: 'Geopolitical Tension', score: 2.8, relevance: 'relevant',
            event: { ...event, assertion: 'reported', temporality: 'current', impact: 'unknown',
                evidence: [{ ...review, field: 'category' }, review] },
            evidence: [{ text: article.title, matched: review.text }], reasons: ['military-options-under-review'] };
    }
    if (!blocked && event.development === 'resolution' &&
        (decision.relevance === 'relevant' || decision.reasons.includes('impact-not-established')) &&
        !/\b(?:killed|injured|wounded|renewed|resumed)\b/i.test(article.title)) {
        return { ...result, relevance: 'uncertain', score: null, wireOnly: true,
            event: { ...event, assertion: 'reported', temporality: 'current' },
            reasons: ['resolution-update', ...decision.reasons] };
    }
    return result;
}

function classifyCandidate(article) {
    const title = article.title || '';
    const snippet = article.snippet || '';
    const text = `${title}. ${snippet}`;
    const result = { engine: 'rules', relevance: 'uncertain', category: null, score: null, evidence: [], reasons: [], version: VERSION };

    if (article.authoritative && article.structured) {
        const s = article.structured;
        return {
            ...result,
            relevance: 'relevant',
            engine: 'agency', category: s.category,
            score: s.score,
            evidence: s.evidence ? [{ text: s.evidence, matched: s.category }] : [],
            reasons: ['authoritative-agency-feed'],
        };
    }
    if (patterns.nonConflictIncident.test(text)) {
        return { ...result, relevance: 'irrelevant', reasons: ['non-conflict-incident-or-cyber'] };
    }
    if (patterns.metaphorDisaster.test(text)) {
        return { ...result, relevance: 'irrelevant', reasons: ['metaphorical-disaster-language'] };
    }
    const measure = policyMeasure(title);
    const impact = humanitarianEvidence(title, snippet);
    // Reject unsupported model labels without losing another real event in the headline.
    const unsupportedImpact = article.triage?.category === 'Humanitarian Crisis' &&
        (!impact || patterns.historical.test(title) || patterns.hypotheticalHeadline.test(title));
    const policyConflict = measure && ['Humanitarian Crisis', 'Diplomacy'].includes(article.triage?.category);
    if (article.triage && !unsupportedImpact && !policyConflict) {
        const t = article.triage;
        if (!t.relevant) {
            return { ...result, engine: 'gemini', relevance: 'irrelevant', reasons: [`llm-${t.reason || 'filtered'}`], model: t.model };
        }
        return {
            ...result,
            relevance: 'relevant',
            engine: 'gemini', category: t.category,
            score: t.score,
            evidence: t.evidenceQuote ? [{ text: t.evidenceQuote, matched: t.category }] : [],
            reasons: ['llm-structured-triage', `llm-${t.reason || 'event'}`],
            model: t.model,
        };
    }

    if (article.geoOnly) return { ...result, reasons: ['location-mention-only'] };
    if (!/^(english|en)$/i.test(article.language)) return { ...result, reasons: ['unsupported-language'] };

    const literalEmergency = /\b(killed|injured|evacuat\w*|bomb (?:exploded|explodes)|gunfire|police fired|state of emergency)\b/i.test(title);
    const civicContext = /\b(protest(?:s|ers)? (?:against|over)|boycott (?:over|against)|diplomatic (?:boycott|row|crisis))\b/i.test(text);
    const hasNoiseCategory = (article.categories || []).some(c => patterns.noiseCategory.test(c));
    const hasNoiseUrl = patterns.noisePath.test(article.url || '');

    if (patterns.nonConflictIncident.test(text)) {
        return { ...result, relevance: 'irrelevant', reasons: ['non-conflict-incident-or-cyber'] };
    }
    if ((patterns.sports.test(text) || patterns.entertainment.test(text) || hasNoiseCategory || hasNoiseUrl) && !literalEmergency && !civicContext) {
        return { ...result, relevance: 'irrelevant', reasons: ['routine-sports-or-entertainment'] };
    }
    if (patterns.corporate.test(text) && !literalEmergency) {
        return { ...result, relevance: 'irrelevant', reasons: ['routine-business-or-lifestyle'] };
    }
    if (patterns.historical.test(text) || patterns.hypotheticalHeadline.test(title) || patterns.opinion.test(title) || patterns.opinionTitle.test(title) || patterns.opinionPath.test(article.url || '')) {
        return { ...result, reasons: ['historical-hypothetical-or-opinion'] };
    }

    const negated = /\b(no|not|without|denied|denies|averted|false)\b(?! (?:responsibility|involvement|role|link|connection)\b)[^.!?]{0,55}\b(casualties|killed|attacks?|airstrikes?|bombings?|shelling|invasions?|massacres?|famine|earthquake|emergency)\b/i.test(title)
        || /\breports?\s+no\s+casualties\b/i.test(text);
    if (negated) return { ...result, reasons: ['negated-or-disputed-impact'] };

    if (measure && !/\b(killed|airstrikes?|riots?|protests?|clashes|earthquake)\b/i.test(title)) {
        return { ...result, relevance: 'relevant', category: 'Policy', score: 2,
            evidence: [{ text: title, matched: measure }], reasons: ['government-measure'] };
    }

    // Headline-framed statecraft vs. interstate tension (prevents snippet words like "hybrid attacks" or reaction
    // commentary like "raise concerns" / "deeply concerning" from hijacking diplomatic stories into Armed Conflict,
    // while never demoting actual completed kinetic strikes like "launches retaliatory airstrikes")
    const securityCue = /\b(?:war|conflict|hostilities|strikes?|air\s?strikes?|attacks?|bombings?|shelling|missiles?|drones?|invasion|military|clashes?|escalation|retaliat\w*|sanctions?|nuclear|ceasefire|border|embass(?:y|ies)|diplomat\w*|troops?|warships?)\b/i;
    const diplomaticAppeal = /\b(?:call(?:s|ed|ing)?\s+(?:for\s+(?:restraint|de-escalation|a?\s*ceasefire|truce|calm|peace|an?\s+(?:end|halt)\s+to)|on\s+[^,.;]{1,40}\s+to\s+(?:halt|stop|end|cease|de-escalate|avoid))|urg(?:es?|ed|ing)\s+(?:restraint|de-escalation|ceasefire|calm|[^,.;]{1,40}\s+to\s+(?:halt|stop|end|cease|de-escalate)))\b/i;
    const reactionTension = /\b(?:(?:rais(?:es?|ed|ing)|spark(?:s|ed|ing)?|trigger(?:s|ed|ing)?|fuel(?:s|ed|ing)?|prompt(?:s|ed|ing)?|draw(?:s|n|ing)?|express(?:es|ed|ing)?|voic(?:es?|ed|ing))\s+(?:[a-z]+\s+){0,2}(?:concerns?|fears?|alarm|worries|condemnation|criticism|outcry)|(?:deeply|gravely|seriously)\s+concern(?:ed|ing)|alarmed\s+by|concerned\s+(?:about|over|by))\b/i;
    const hasNonKineticFraming = reactionTension.test(title) || diplomaticAppeal.test(title)
        || /\b(?:condemns?|denounces?|warns?\s+(?:of|against|that)|threatens?\s+to|could|would|might|may|if|review(?:s|ed|ing)?|consider(?:s|ed|ing)?|weigh(?:s|ed|ing)?|mull(?:s|ed|ing)?|discuss(?:es|ed|ing)?|options\s+for)\b/i.test(title);
    const titleHasDirectKinetic = /\b(?:kill|kills|killed|killing|dead|deaths?|wounded|injured|(?:launch(?:es|ed)?|fir(?:es?|ed))\s+(?:a\s+|new\s+|retaliatory\s+|joint\s+|military\s+)?(?:air\s?strikes?|strikes?|missiles?|drones?|rockets?|campaign|offensive))\b/i.test(title)
        || (!hasNonKineticFraming && /\b(?:air\s?strikes?|missile\s+strikes?|drone\s+strikes?|bombing|bombed|shelling|shelled)\b/i.test(title));
    if (!titleHasDirectKinetic) {
        if (patterns.diplomaticHeadline.test(title) || (securityCue.test(title) && diplomaticAppeal.test(title))) {
            const m = title.match(patterns.diplomaticHeadline) || title.match(diplomaticAppeal);
            return {
                ...result,
                relevance: 'relevant',
                category: 'Diplomacy',
                score: 2.0,
                evidence: m ? [{ text: title, matched: m[0] }] : [],
                reasons: ['diplomatic-negotiation-or-cooperation', 'continuous-rubric'],
            };
        }
        if (patterns.tensionHeadline.test(title) || (securityCue.test(title) && reactionTension.test(title))) {
            const m = title.match(patterns.tensionHeadline) || title.match(reactionTension);
            return {
                ...result,
                relevance: 'relevant',
                category: 'Geopolitical Tension',
                score: 2.8,
                evidence: m ? [{ text: title, matched: m[0] }] : [],
                reasons: ['interstate-security-or-diplomatic-tension', 'continuous-rubric'],
            };
        }
    }

    const titleMatches = RULES.map(([category, score, re]) => ({ category, score, match: title.match(re), inTitle: true })).filter(r => r.match);
    // Only allow snippet fallback when the title itself isn't a soft feature; never let snippet-only "attacks" create Armed Conflict without title conflict cues.
    const titleHasCrisisCue = /\b(war|conflict|crisis|emergency|flood\w*|quake|storm|famine|refugee\w*|displaced|strike\w*|attack\w*|bomb\w*|shell\w*|kill\w*|dead|shot|downed|clash\w*|protest\w*|riot\w*|coup|sanction\w*|military|troops?|navy|army|drone\w*|missile\w*)\b/i.test(title);
    const snippetMatches = (!titleMatches.length && titleHasCrisisCue)
        ? RULES.map(([category, score, re]) => ({ category, score, match: text.match(re), inTitle: false })).filter(r => r.match)
        : [];
    const matches = titleMatches.length ? titleMatches : snippetMatches;
    if (!matches.length) return { ...result, reasons: ['insufficient-event-context'] };

    const best = matches.find(m => m.category !== 'Humanitarian Crisis' || impact);
    if (!best) return { ...result, reasons: ['humanitarian-impact-not-established'] };
    if (best.category === 'Disaster' && patterns.metaphorDisaster.test(text)) {
        return { ...result, relevance: 'irrelevant', reasons: ['metaphorical-disaster-language'] };
    }
    if (best.category === 'Armed Conflict' && /\b(gunfire|bomb (?:exploded|explodes))\b/i.test(best.match[0]) &&
        !/\b(military|troops|army|insurgent|militant|terrorist|stadium|barracks|mass casualties|mass evacuation)\b/i.test(text)) {
        return { ...result, reasons: ['violence-without-geopolitical-or-major-crisis-context'] };
    }
    if (best.category === 'Disaster' && best.score === 5 &&
        !/\b(evacuat\w*|flee|fled|state of emergency|killed|deaths?|injured|damages|damaged|destroys|destroyed|scorches|scorched|displaced|emergency shelters|survivors|aid|thousands|millions)\b/i.test(text)) {
        return { ...result, category: 'Disaster', reasons: ['impact-not-established'] };
    }

    if (best.category === 'Humanitarian Crisis') {
        return { ...result, relevance: 'relevant', category: best.category, score: best.score,
            evidence: [{ text: impact, matched: impact }], reasons: ['humanitarian-impact'] };
    }
    const sourceText = best.inTitle ? title : text;
    const at = best.match.index;
    const score = continuousFallbackScore(best);
    // Refine kinetic Armed Conflict into Terrorism & Insurgency or Military Operations when domain cues clearly apply
    let finalCategory = best.category;
    if (finalCategory === 'Armed Conflict') {
        const hasConventionalWar = /\b(air\s?strikes?|warplanes?|fighter jets?|artillery|shelling|missile barrage|idf|russian forces|ukrainian forces|israeli (?:air\s+)?strikes?|houthis?)\b/i.test(text);
        if (patterns.maritimeInterdictionContext.test(text) && !hasConventionalWar) {
            finalCategory = 'Military Operations';
        } else if (patterns.insurgencyContext.test(text) && !hasConventionalWar) {
            finalCategory = 'Terrorism & Insurgency';
        }
    }
    return {
        ...result,
        relevance: 'relevant',
        category: finalCategory,
        score,
        evidence: [{ text: trimExcerpt(sourceText, at - 65, at + best.match[0].length + 100), matched: best.match[0] }],
        reasons: ['explicit-reported-event', 'continuous-rubric'],
    };
}

const WIRE_ATTRIBUTION = /\b(?:Reuters|Associated Press|Agence France[- ]Presse|AFP)\s+(?:reports?|reporting|reported|dispatch|wire)\b|\((?:Reuters|AP|AFP)\)/i;

function deduplicate(raw, now) {
    const map = new Map();
    for (const item of raw) {
        const article = normalizeArticle(item, now);
        if (!article.title) continue;
        const old = map.get(article.id);
        if (!old) { map.set(article.id, article); continue; }
        const preferred = old.geoOnly && !article.geoOnly ? article : old;
        map.set(article.id, {
            ...preferred,
            publishedAt: old.publishedAt || article.publishedAt,
            triage: old.triage || article.triage,
            route: old.triage ? old.route : article.triage ? article.route : preferred.route,
            provenance: [...new Set([...old.provenance, ...article.provenance])],
            retrievalThemes: [...new Set([...old.retrievalThemes, ...article.retrievalThemes])],
        });
    }
    const articles = [...map.values()].sort((a, b) => a.id.localeCompare(b.id));
    const terms = articles.map(a => titleTerms(a.title));
    const updates = articles.map(a => updateTitle(a.title));
    for (let i = 0; i < articles.length; i++) {
        const a = articles[i];
        const duplicate = articles.slice(0, i).find((b, j) =>
            (updates[i].length >= 40 && updates[i] === updates[j]) || termSimilarity(terms[i], terms[j]) >= 0.88);
        a.storyId = duplicate ? duplicate.storyId : a.id;
        const wireMatch = `${a.title} ${a.snippet}`.match(WIRE_ATTRIBUTION);
        if (wireMatch) {
            const w = wireMatch[0].toLowerCase();
            a.origin = w.includes('reuters') ? 'reuters' : w.includes('afp') || w.includes('france') ? 'afp' : 'associatedpress';
            a.wireAgency = w.includes('reuters') ? 'Reuters' : w.includes('afp') || w.includes('france') ? 'AFP' : 'AP';
        } else {
            a.origin = publisherGroup(a.publisher);
            a.wireAgency = null;
        }
    }
    return articles;
}

function fresh(article, now, windowMs = WINDOW_MS) {
    if (!article.publishedAt) return false;
    const age = Date.parse(now) - Date.parse(article.publishedAt);
    return Number.isFinite(age) && age >= -5 * 60000 && age <= windowMs;
}

const KINSHIP_GROUPS = [
    new Set(['Armed Conflict', 'Terrorism & Insurgency', 'Military Operations']),
    new Set(['Geopolitical Tension', 'Diplomacy']),
    new Set(['Disaster', 'Humanitarian Crisis']),
];

function relatedCategories(catA, catB) {
    if (catA === catB) return true;
    return KINSHIP_GROUPS.some(g => g.has(catA) && g.has(catB));
}

function compatible(a, b, idfMap = null) {
    const sameCategory = a.classification.category === b.classification.category;
    const sameKinship = relatedCategories(a.classification.category, b.classification.category);
    if (!sameKinship) return false;

    // A shared model key or embedding cannot make reports from two distinct named cities/sites
    // (e.g. Gaza City vs Rafah, Fordow vs Tehran) corroborate each other.
    const isNamedPlace = p => Boolean(
        p?.name &&
        (p.specificity || 1) > 1 &&
        p.name.toLowerCase() !== (p.countryName || '').toLowerCase() &&
        !['maritime-theater', 'verified-agency', 'verified-sensor'].includes(p.precision)
    );
    if (isNamedPlace(a.location) && isNamedPlace(b.location) && a.location.country === b.location.country &&
        a.location.name.toLowerCase() !== b.location.name.toLowerCase()) return false;

    // Tier 1: Exact canonicalized Gemini structured incidentKey match (including order-independent bilateral country-approximate reports)
    const keyA = canonicalizeIncidentKey(a.triage?.incidentKey), keyB = canonicalizeIncidentKey(b.triage?.incidentKey);
    const sameParticipants = a.participants?.length >= 2 &&
        [...a.participants].sort().join(',') === [...(b.participants || [])].sort().join(',');
    const bothCountryApprox = !isNamedPlace(a.location) && !isNamedPlace(b.location);
    if (keyA && keyB && keyA === keyB && (a.location?.country === b.location?.country || (sameCategory && bothCountryApprox && sameParticipants))) {
        return true;
    }

    // Bilateral unpinned stories (e.g. "France and Germany diplomatic talks")
    if (!a.location && !b.location) {
        if (!sameCategory || !a.countries.length || a.countries.join(',') !== b.countries.join(',')) return false;
        if (a.embedding && b.embedding) return cosineSimilarity(a.embedding, b.embedding) >= 0.78;
        return similarity(a.title, b.title) >= 0.35;
    }
    if (!a.location || !b.location) return false;
    if (a.location.country !== b.location.country) {
        // Bilateral country-approximate symmetry (non-kinetic): prevents "US-Iran ..." (loc US) vs "Iran-US ..." (loc IR)
        // from splitting the exact same diplomatic/policy incident across opposite centroids, while never merging
        // kinetic strikes occurring physically in different countries.
        if (!sameCategory || KINSHIP_GROUPS[0].has(a.classification.category) || !bothCountryApprox || !sameParticipants) return false;
        if (!a.participants.includes(a.location.country) || !b.participants.includes(b.location.country)) return false;
        if (a.embedding && b.embedding) return cosineSimilarity(a.embedding, b.embedding) >= 0.84;
        const countryWords = [...a.participants].flatMap(code => countryLexemes(code).flatMap(w => clusterTokens(w)));
        const excludedBoth = new Set(countryWords);
        const titleSim = idfCosineSimilarity(
            clusterTokens(a.title, excludedBoth),
            clusterTokens(b.title, excludedBoth),
            idfMap,
            new Set(),
            { genericSet: GENERIC_EVENT_STEMS }
        );
        return titleSim >= 0.42;
    }

    // Prevent two attacks on the same country by completely disjoint foreign actors from merging
    // (e.g. "France and UK launch airstrikes on Germany" vs "Belgium launches retaliatory airstrikes on Germany").
    const extA = (a.participants || []).filter(c => c !== a.location.country);
    const extB = (b.participants || []).filter(c => c !== b.location.country);
    if (extA.length && extB.length && !extA.some(c => extB.includes(c))) return false;

    const bothSpecific = (a.location.specificity || 1) > 1 && (b.location.specificity || 1) > 1;
    const distKm = haversineKm(a.location.lat, a.location.lng, b.location.lat, b.location.lng);
    if (bothSpecific && a.location.name !== b.location.name) {
        // Distinct named cities only merge within 180 km; province/subnational theaters span ~420 km; agency sensors 300 km
        const hasProvince = a.location.precision === 'subnational-theater' || b.location.precision === 'subnational-theater';
        const maxRadius = hasProvince ? 420 : (a.authoritative || b.authoritative) ? 300 : 180;
        if (distKm > maxRadius) return false;
    }

    // Exact update repeated under a live-blog banner at different precision.
    // Keep the original title and all source checks intact.
    if (sameCategory && a.classification.category === 'Armed Conflict' &&
        isNamedPlace(a.location) !== isNamedPlace(b.location) &&
        Math.abs(Date.parse(a.publishedAt) - Date.parse(b.publishedAt)) <= 6 * 3600000) {
        const update = updateTitle(a.title);
        if (update.length >= 40 && update === updateTitle(b.title) &&
            extractCountries(update).some(c => c.code === a.location.country)) return true;
    }

    // Tier 2: Semantic 256d embedding cosine similarity
    if (a.embedding && b.embedding) {
        const cos = cosineSimilarity(a.embedding, b.embedding);
        if (sameCategory && cos >= 0.76) return true;
        if (sameKinship && cos >= 0.82) return true;
        if (cos < 0.58) return false;
    }

    if (!sameCategory) return false;

    // Tier 3: Symmetric stemmed IDF-weighted cosine fallback (100% keyless)
    const uA = updateTitle(a.title), uB = updateTitle(b.title);
    const TARGET_ASSET_G = /\b(nuclear|facility|reactor|refinery|pipeline|depot|port|airport|embassy|hospital|school|base|airbase|plant|grid|dam|bridge|mine|tanker|ship|vessel|supreme\s+leader|commander|chief|minister|president)\b/gi;
    const assetsA = new Set([...uA.toLowerCase().matchAll(TARGET_ASSET_G)].map(m => m[1]));
    const assetsB = new Set([...uB.toLowerCase().matchAll(TARGET_ASSET_G)].map(m => m[1]));
    // Two reports explicitly naming disjoint target assets (e.g. "nuclear facility" vs "supreme leader",
    // "school" vs "oil depot") are distinct incidents even inside the same war.
    if (assetsA.size && assetsB.size && ![...assetsA].some(x => assetsB.has(x))) return false;

    const excluded = new Set([
        ...countryLexemes(a.location.country).flatMap(w => clusterTokens(w)),
        ...clusterTokens(`${a.location.name || ''} ${b.location.name || ''}`),
    ]);
    const downweight = new Set(
        [...extA, ...extB].flatMap(c => countryLexemes(c).flatMap(w => clusterTokens(w)))
    );
    const tA = clusterTokens(a.title, excluded);
    const tB = clusterTokens(b.title, excluded);
    const fA = clusterTokens(`${a.title} ${a.snippet || ''}`, excluded);
    const fB = clusterTokens(`${b.title} ${b.snippet || ''}`, excluded);
    const simOpts = { downweightSet: downweight, genericSet: GENERIC_EVENT_STEMS };
    const titleSim = idfCosineSimilarity(tA, tB, idfMap, new Set(), simOpts);
    const fullSim = idfCosineSimilarity(fA, fB, idfMap, new Set(), simOpts);

    if (bothSpecific && a.location.name.toLowerCase() === b.location.name.toLowerCase()) {
        return titleSim >= 0.18 || fullSim >= 0.15;
    }
    const precisionMismatch = isNamedPlace(a.location) !== isNamedPlace(b.location);
    const assetAsymmetry = Boolean(assetsA.size) !== Boolean(assetsB.size);
    const hasSpecificNonGenericOverlap = tA.some(w => tB.includes(w) && !GENERIC_EVENT_STEMS.has(w) && !downweight.has(w));
    if ((!precisionMismatch && !assetAsymmetry) || hasSpecificNonGenericOverlap) {
        if (titleSim >= 0.30 || fullSim >= 0.24) return true;
    }

    // General kinetic launch/announcement wave convergence (only when neither headline names a distinct target/facility)
    const LAUNCH_CUE = /\b(?:launch(?:es|ed|ing)?|reignit(?:es?|ed)|announces?\s+(?:(?:new|fresh|joint|major|military|[A-Za-z]+)\s+){0,3}(?:strikes?|air\s?strikes?|attacks?|offensive|campaign))\b/i;
    if (a.classification.category === 'Armed Conflict' &&
        LAUNCH_CUE.test(uA) && LAUNCH_CUE.test(uB) &&
        !assetsA.size && !assetsB.size) {
        const setA = new Set(tA), setB = new Set(tB);
        const actorOverlap = extA.length && extB.length && extA.some(c => extB.includes(c));
        if (setA.has('strik') && setB.has('strik') && actorOverlap && (titleSim >= 0.14 || fullSim >= 0.14)) {
            return true;
        }
    }
    return false;
}

const CATEGORY_HALF_LIFE_HOURS = {
    'Armed Conflict': 6,
    'Terrorism & Insurgency': 6,
    'Military Operations': 6,
    'Civil Unrest': 8,
    'Geopolitical Tension': 10,
    'Diplomacy': 12,
    'Policy': 12,
    'Humanitarian Crisis': 18,
    'Disaster': 18,
};

function computeSignal({
    score,
    category = null,
    sourceDiversity,
    newestEvidenceAt,
    now,
    corroborated = false,
    authoritative = false,
    history = null,
    countryCode = null,
    countryOrigins6h = 0,
    countryBaselines = null,
}) {
    const base = score || 0;
    const ageHours = newestEvidenceAt ? Math.max(0, (Date.parse(now) - Date.parse(newestEvidenceAt)) / 3600000) : 24;
    const halfLifeHours = CATEGORY_HALF_LIFE_HOURS[category] || 8;
    const recencyFactor = Math.exp(-Math.LN2 * ageHours / halfLifeHours);

    const corroborationFactor = authoritative
        ? 1.5
        : (corroborated || sourceDiversity > 1)
            ? Math.log1p(Math.max(0, sourceDiversity - 1)) * 1.4 + (corroborated ? 0.6 : 0)
            : 0;

    // Recent 3h velocity from SQLite snapshot history
    const diversityDelta = history && ageHours <= 3 ? Math.max(0, sourceDiversity - (history.minDiversity || 0)) : 0;
    const scoreDelta = history && ageHours <= 3 ? Math.max(0, base - (history.minScore || 0)) : 0;
    const velocityBonus = Math.min(2.5, diversityDelta * 0.8 + scoreDelta * 0.35);

    // Laplace-smoothed Poisson country-surge anomaly against trailing 30-day baseline
    let anomalyBonus = 0;
    let isAnomalous = false;
    let surgeRatio = 0;
    const hasBaseline = countryCode && countryCode !== 'OC' && countryBaselines && (Number.isFinite(countryBaselines[countryCode]) || Number.isFinite(countryBaselines._defaultPrior));
    const expected6h = hasBaseline
        ? (Number.isFinite(countryBaselines[countryCode]) ? countryBaselines[countryCode] : countryBaselines._defaultPrior)
        : null;
    if (expected6h !== null && countryOrigins6h > 0) {
        surgeRatio = (countryOrigins6h + 0.5) / (expected6h + 0.8);
        if (surgeRatio > 1.8) {
            anomalyBonus = Math.min(2.0, Math.log2(surgeRatio) * 0.65);
            isAnomalous = corroborated && countryOrigins6h >= 3 && surgeRatio >= 3.0;
        }
    }

    const rawSignal = Number((base * (0.7 + 0.3 * recencyFactor) + corroborationFactor + velocityBonus + anomalyBonus).toFixed(2));
    const momentum = isAnomalous ? 'anomalous' : velocityBonus >= 0.35 ? 'rising' : recencyFactor < 0.25 ? 'cooling' : 'steady';

    return {
        severity: base,
        halfLifeHours,
        recencyFactor: Number(recencyFactor.toFixed(2)),
        corroborationFactor: Number(corroborationFactor.toFixed(2)),
        velocityBonus: Number(velocityBonus.toFixed(2)),
        anomalyBonus: Number(anomalyBonus.toFixed(2)),
        surgeRatio: Number(surgeRatio.toFixed(2)),
        isAnomalous,
        momentum,
        rawSignal,
    };
}

function computeRankScore(score, sourceDiversity, newestEvidenceAt, now, opts = {}) {
    return computeSignal({ score, sourceDiversity, newestEvidenceAt, now, ...opts }).rawSignal;
}

const BOILERPLATE_SENTENCE = /\b(sign up|subscribe|newsletter|click here|read more|read full article|watch live|follow us|continue reading|all rights reserved|listen to our podcast|appeared first on)\b/i;

function splitSentencesSafe(text) {
    // Protect common abbreviations (U.S., U.K., U.N., Dr., Mr., Mrs., Ms., St., Gen., Gov.) from false sentence splits
    const protectedText = String(text || '').replace(/\b(U\.S|U\.K|U\.N|E\.U|Dr|Mr|Mrs|Ms|St|Gen|Col|Gov|Pres|Prof|Jr|Sr)\./g, '$1\u0000');
    return protectedText
        .split(/(?<=[.!?])\s+/)
        .map(s => s.replace(/\u0000/g, '.').trim())
        .filter(Boolean);
}

function novelTokenCount(headline, candidate) {
    const h = titleTerms(headline);
    const c = titleTerms(candidate);
    let added = 0;
    for (const w of c) if (!h.has(w)) added++;
    return added;
}

function curateBrief(group, representative) {
    if (representative.triage?.summary) return representative.triage.summary;
    if (representative.structured?.evidence) return representative.structured.evidence;
    const headline = updateTitle(representative.title || '');
    // Prefer non-media prose articles over video/photo clips when harvesting brief context
    const orderedGroup = [...group].sort((a, b) =>
        Number(!b.isMediaStub) - Number(!a.isMediaStub) ||
        (b.snippet || '').length - (a.snippet || '').length
    );
    const candidates = [];
    for (const a of orderedGroup) {
        const cleaned = stripLeadingTitle(a.title, a.snippet || '')
            .replace(/^(?:[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0F▶►•·]+\s*)+/u, '')
            .replace(/^(?:WATCH\s+LIVE|LIVE\s+VIDEO|WATCH|VIDEO)\s*[:\-–—|]\s*/i, '')
            .trim();
        if (!cleaned) continue;
        for (const rawSent of splitSentencesSafe(cleaned)) {
            const s = rawSent.trim();
            if (s.length < 30 || s.length > 280) continue;
            if (s.endsWith('…') && !/[.!?]…$/.test(s) && s.length < 75) continue;
            if (BOILERPLATE_SENTENCE.test(s)) continue;
            if (/^(?:meanwhile|elsewhere|in other news|watch:|video:)\b/i.test(s)) continue;
            if (similarity(s, headline) >= 0.85 && s.length <= headline.length + 14) continue;
            if (candidates.some(prev => similarity(prev.text, s) >= 0.78)) continue;
            candidates.push({
                text: s,
                coverage: headlineCoverage(headline, s),
                novel: novelTokenCount(headline, s),
                complete: /[.!?]$/.test(s) && !/^(?:it|this|they|he|she|these)\b/i.test(s),
                fromProse: !a.isMediaStub,
            });
        }
    }
    // 1. Prefer a complete standalone sentence that covers the headline AND adds factual detail
    const standalone = candidates
        .filter(c => c.complete && c.coverage >= 0.55 && (c.text.length > headline.length + 14 || c.novel >= 4))
        .sort((a, b) => Number(b.fromProse) - Number(a.fromProse) || b.novel - a.novel || b.coverage - a.coverage);
    if (standalone.length) {
        const lead = standalone[0].text;
        const second = candidates.find(c =>
            c.text !== lead && c.complete && c.novel >= 3 &&
            similarity(lead, c.text) < 0.45 && (lead.length + c.text.length + 1) <= 275
        );
        return second ? `${lead} ${second.text}` : lead;
    }
    // 2. Otherwise pick the richest non-redundant expansion sentence(s) to complement the headline
    const informative = candidates
        .filter(c => c.novel >= 3 || (c.coverage < 0.6 && c.text.length >= 35))
        .sort((a, b) => Number(b.fromProse) - Number(a.fromProse) || Number(b.complete) - Number(a.complete) || b.novel - a.novel);
    if (!informative.length) return headline;
    const first = informative[0].text;
    // If the candidate itself already expands on the headline with >= 4 new tokens, don't prepend the headline twice
    if (informative[0].complete && informative[0].coverage >= 0.5 && first.length >= headline.length + 16) {
        return first;
    }
    const sep = /[.!?]$/.test(headline) ? ' ' : '. ';
    return `${headline}${sep}${first}`;
}

function buildEventTitle(rawTitle, { authoritative = false } = {}) {
    let t = clean(rawTitle);
    if (!t) return '';
    if (authoritative) {
        t = t.replace(/\s+[-–—]\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{4}\s*$/i, '').trim();
        return t.length <= 80 ? t : t.slice(0, 79).replace(/\s+\S*$/, '').trim() + '…';
    }
    // 1. Strip live-blog & geographic desk prefixes via shared updateTitle()
    t = updateTitle(t);
    // 2. Strip short non-clause topic/location kickers before ": " (never stripping quoted speech or comma lists)
    const colon = t.match(/^([^:,]{2,34}):\s+(.{20,})$/);
    if (colon && colon[1].split(/\s+/).length <= 4 && !/^['"‘“]/.test(colon[2]) &&
        !/\b(?:says?|said|warns?|warned|kills?|killed|hits?|strikes?|attacks?|urges?|calls?|vows?)\b/i.test(colon[1])) {
        t = colon[2].trim();
    }
    // 3. Strip trailing media/wire tags
    t = t
        .replace(/\s*[\(\[](?:videos?|watch|photos?|pics?|updated|developing|breaking)[\)\]]\s*$/gi, '')
        .replace(/\s*[–—|]\s*(?:live(?:\s+updates?)?|as it happened|media|analysis|explainer|opinion)\s*$/i, '')
        .replace(/,\s*(?:local\s+media\s+reports?|media\s+reports?|local\s+group\s+says?|officials?\s+say|report\s+(?:says|finds)|medics?\s+and\s+witnesses\s+say|witnesses\s+say)\s*$/i, '')
        .trim();
    // 4. Trim trailing secondary/roundup clauses when title is long (> 64 chars) and lead is substantial (>= 26 chars)
    if (t.length > 64) {
        const secondaryPatterns = [
            /,\s+and\s+other\s+[^,.;]{3,50}\bnews\b.*$/i,
            /\s*;\s+.*$/,
            /\s+while\s+.*$/i,
            /\s+as\s+(?:[A-Z]|death\s+toll|toll|fears?|tensions?|fighting|clashes?|unpopular|conflict).*$/,
            /,\s+(?:prompting|triggering|sparking|leaving|amid|after|including)\s+.*$/i,
        ];
        for (const re of secondaryPatterns) {
            const trimmed = t.replace(re, '').trim();
            if (trimmed.length >= 26 && trimmed.length < t.length) { t = trimmed; break; }
        }
    }
    // 5. Compact spaced abbreviations ("U . S .- Israel" -> "US-Israel") and cap cleanly on word boundary at 80 chars
    t = t
        .replace(/\bU\s*\.\s*S\s*\.(?:\s*A\s*\.)?/g, 'US')
        .replace(/\bU\s*\.\s*K\s*\./g, 'UK')
        .replace(/\b(US|UK|UN|EU)\s*-\s*(?=[A-Z])/g, '$1-')
        .replace(/^The\s+(?=(?:US|UK|UN|EU|IDF|IRGC)\b)/, '')
        .trim();
    if (t.length > 80) {
        t = t.slice(0, 79).replace(/\s+\S*$/, '')
            .replace(/\s+(?:in|on|of|to|for|with|and|or|the|a|an|at|by|as|from|over|against|after|amid|into)$/i, '')
            .replace(/[,:;–—-]+$/, '')
            .trim() + '…';
    }
    return t;
}

function describeSeverity(category, score, hasAuthoritative) {
    if (!score) return 'Unscored — insufficient dated evidence in the active 24h window.';
    const tier = score >= 7.5 ? `Critical (${score}/10)` : score >= 4.5 ? `Elevated (${score}/10)` : `Monitoring (${score}/10)`;
    const source = hasAuthoritative ? 'agency feed' : 'reported coverage';
    return `${tier} — ${category} (${source}).`;

}

function describeCorroboration(evidenceState, confidence, sourceDiversity) {
    if (confidence === 'authoritative') return 'Verified by official agency/sensor telemetry';
    if (evidenceState === 'confirmed') return `Corroborated across ${sourceDiversity} independent reporting origins`;
    return `Developing — ${sourceDiversity || 1} reporting origin (needs 2 independent sources to confirm)`;
}

const NUM_WORD_NORM = { one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10', eleven: '11', twelve: '12' };

function highlightSignature(chip) {
    return String(chip || '')
        .toLowerCase()
        .replace(/^(?:impact|signal):\s*/i, '')
        .replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/g, m => NUM_WORD_NORM[m] || m)
        .replace(/\b(?:dead|deaths?)\b/g, 'killed')
        .replace(/\b(?:wounded)\b/g, 'injured')
        .replace(/\s+/g, ' ')
        .trim();
}

function extractHighlights(group, representative) {
    const raw = [];
    if (Array.isArray(representative.structured?.highlights)) raw.push(...representative.structured.highlights);
    for (const a of group) {
        if (Array.isArray(a.triage?.highlights) && a.triage.highlights.length) {
            raw.push(...a.triage.highlights);
        } else {
            if (a.eventFrame?.impact) raw.push(`Impact: ${a.eventFrame.impact}`);
            if (a.eventFrame?.action && (!a.eventFrame?.impact || !a.eventFrame.impact.toLowerCase().includes(a.eventFrame.action))) {
                raw.push(`Signal: ${a.eventFrame.action}`);
            }
        }
    }
    // Deduplicate case/number-word/synonym variants ("Six killed" vs "6 Dead") and prefer more specific signals ("airstrikes" over "strikes")
    const sorted = [...new Set(raw)].sort((a, b) => b.length - a.length);
    const kept = [];
    const keptSigs = [];
    for (const item of sorted) {
        const sig = highlightSignature(item);
        if (!sig) continue;
        if (keptSigs.some(prev => prev === sig || (prev.length > sig.length && prev.includes(sig) && item.startsWith('Signal:')))) {
            continue;
        }
        kept.push(item);
        keptSigs.push(sig);
    }
    return kept.slice(0, 4);
}

function locationKey(a) { return a.location ? `${a.location.country}:${a.location.name}` : null; }

// Presentation only. Recalculate every scan, without changing evidence or scores.
function visibility(s) {
    if (Number.isFinite(s.lat) && Number.isFinite(s.lng)) return 'active';
    if (s.confidence === 'authoritative' || s.sourceDiversity >= 2 || s.score >= 7.5) return 'watch';
    return 'pending';
}

function buildSituations(articles, previous, now, { history = {}, countryBaselines = null } = {}) {
    const groups = [];
    const relevantArticles = articles
        .filter(a => a.classification.relevance === 'relevant' && !a.geoOnly)
        .sort((a, b) =>
            (b.classification.score || 0) - (a.classification.score || 0) ||
            (b.location?.specificity || 0) - (a.location?.specificity || 0) ||
            Boolean(b.publishedAt) - Boolean(a.publishedAt) ||
            a.id.localeCompare(b.id)
        );

    const idfMap = relevantArticles.length >= 4
        ? buildIdfTable(relevantArticles.map(a => clusterTokens(`${a.title} ${a.snippet || ''}`)))
        : null;

    // Count distinct active origins per country in the last 6h for country-baseline surge detection
    const countryOriginsMap = new Map();
    for (const a of relevantArticles) {
        const cc = a.location?.country;
        if (!cc || cc === 'OC' || !a.publishedAt) continue;
        const ageHours = (Date.parse(now) - Date.parse(a.publishedAt)) / 3600000;
        if (ageHours >= -0.1 && ageHours <= 6) {
            if (!countryOriginsMap.has(cc)) countryOriginsMap.set(cc, new Set());
            countryOriginsMap.get(cc).add(a.origin || a.id);
        }
    }

    for (const a of relevantArticles) {
        if (!a.authoritative && a.publishedAt && !fresh(a, now)) continue;
        const group = groups.find(g => g.every(b => compatible(a, b, idfMap)));
        if (group) group.push(a); else groups.push([a]);
    }

    const used = new Set();
    const situations = [];

    for (const group of groups) {
        // Drop standalone undated groups so they never render as `score: null` zombies on the map
        const hasDatedOrAuth = group.some(a => a.authoritative || fresh(a, now));
        if (!hasDatedOrAuth) continue;

        const ids = group.map(a => a.id);
        const representative = [...group].sort((a, b) =>
            (b.classification.score || 0) - (a.classification.score || 0) ||
            (b.location?.specificity || 0) - (a.location?.specificity || 0) ||
            Number(!b.isMediaStub) - Number(!a.isMediaStub) ||
            Number((b.snippet || '').length >= 45) - Number((a.snippet || '').length >= 45) ||
            a.id.localeCompare(b.id)
        )[0];

        const candidates = previous.map(p => ({ p, overlap: (p.articleIds || []).filter(id => ids.includes(id)).length }))
            .filter(x => x.overlap || (x.p.type === representative.classification.category && x.p.locationKey === locationKey(representative) && similarity(x.p.headline || '', representative.title) >= 0.45))
            .sort((a, b) => b.overlap - a.overlap || a.p.id.localeCompare(b.p.id));
        const sortedIds = [...ids].sort();
        const fallbackId = `sit-${hash(sortedIds.join('|'))}`;
        const match = candidates.find(x => x.p.id === fallbackId && !used.has(x.p.id))
            || candidates.find(x => !used.has(x.p.id));
        let id = match ? match.p.id : fallbackId;
        let salt = 1;
        while (used.has(id)) {
            id = `sit-${hash(`${sortedIds.join('|')}|split-${salt++}`)}`;
        }
        used.add(id);

        const eligible = group.filter(a => (a.authoritative || fresh(a, now)) && a.classification.relevance === 'relevant');
        const independent = [];
        for (const a of eligible) {
            if (a.origin !== 'unknown' && !independent.some(b => a.origin === b.origin || a.storyId === b.storyId)) {
                independent.push(a);
            }
        }
        const hasAuthoritative = eligible.some(a => a.authoritative);
        const proposed = Number(Math.max(0, ...eligible.map(a => a.classification.score || 0)).toFixed(1));
        // Any independent relevant report in the cluster corroborates the situation (continuous scores won't un-confirm!).
        // Social OSINT channels (e.g. Telegram) can surface Developing early warnings immediately, but confirmation
        // requires at least one standard reporting outlet (wire, regional, investigative, web) or an agency sensor.
        const supporting = independent.filter(a => (a.classification.score || 0) > 0);
        const hasStandardOrigin = supporting.some(a => a.sourceKind !== 'osint');
        const corroborated = proposed > 0 && supporting.length >= 2 && hasStandardOrigin;
        const confirmed = proposed > 0 && (corroborated || hasAuthoritative) && !!representative.location;
        const score = proposed || null;
        const drivers = eligible.filter(a => score && a.classification.score === score)
            .sort((a,b) => a.id.localeCompare(b.id));
        const evidenceState = confirmed ? 'confirmed' : 'developing';
        const confidence = hasAuthoritative ? 'authoritative' : confirmed ? 'corroborated' : 'unconfirmed';
        const newestEvidenceAt = eligible.map(a => a.publishedAt).filter(Boolean).sort().at(-1) || null;
        const category = representative.classification.category || 'Unclassified';
        const cc = representative.location?.country || null;
        const signalBreakdown = computeSignal({
            score,
            category,
            sourceDiversity: independent.length,
            newestEvidenceAt,
            now,
            corroborated,
            authoritative: hasAuthoritative,
            history: history?.[id] || null,
            countryCode: cc,
            countryOrigins6h: cc && countryOriginsMap.has(cc) ? countryOriginsMap.get(cc).size : 0,
            countryBaselines,
        });
        const rankScore = signalBreakdown.rawSignal;

        const mentionedCountries = group.flatMap(a => {
            const text = `${a.title} ${a.snippet || ''}`;
            const venueCode = a.location?.country || null;
            return extractCountries(text, { mentions: true })
                .filter(c => !c.isMaritime && !isCivilianNationalityMention(text, c, { venueCode }))
                .map(c => c.name);
        });
        const nonStateActors = group.flatMap(a => a.actors || []);
        const explicitActors = group.flatMap(a => a.triage?.actors || a.structured?.actors || []);
        const parties = [...new Set([...explicitActors, ...nonStateActors, ...mentionedCountries])].slice(0, 6);

        const brief = curateBrief(group, representative);
        const highlights = extractHighlights(group, representative);
        const severityReason = describeSeverity(category, score, hasAuthoritative);
        const corroborationLabel = !representative.location && corroborated
            ? `Developing · ${supporting.length} reporting origins, location unresolved`
            : describeCorroboration(evidenceState, confidence, independent.length);

        // Preserve per-article structured relations (never union initiators/targets across distinct articles,
        // which would create false cross-edges like US->IL when article 1 is US+IL->IR and article 2 is IR->IL).
        const relations = group
            .map(a => a.triage?.relations)
            .filter(r => r && Array.isArray(r.initiators) && Array.isArray(r.targets) &&
                !r.initiators.some(c => r.targets.includes(c)));

        situations.push({
            id,
            name: `${representative.location?.name || 'Location uncertain'} · ${category}`,
            eventTitle: buildEventTitle(representative.title, { authoritative: hasAuthoritative }),
            headline: representative.title,
            event: representative.classification.event,
            lat: representative.location?.lat ?? null,
            lng: representative.location?.lng ?? null,
            locationKey: locationKey(representative),
            locationPrecision: representative.location?.precision || 'unknown',
            score,
            rankScore,
            signalBreakdown,
            status: !confirmed ? 'developing' : score >= 7.5 ? 'critical' : score >= 4.5 ? 'elevated' : 'stable',
            type: category,
            evidenceState,
            confidence,
            sourceDiversity: independent.length,
            articleCount: new Set(group.map(a => a.storyId)).size,
            articleIds: ids,
            evidenceIds: supporting.map(a => a.id).sort(),
            description: brief,
            brief,
            isMediaOnly: group.every(a => a.isMediaStub),
            highlights,
            severityReason,
            scoreBasis: drivers.length ? { id: drivers[0].id, ties: drivers.length } : null,
            corroborationLabel,
            parties,
            participants: representative.participants,
            ...(relations.length ? { relations } : {}),
            region: representative.location?.name || (representative.participants.length === 1
                ? lookupCountry(representative.participants[0]).name + ' mentioned · site unverified' : 'Location unverified'),
            topArticles: (() => {
                const seenOrigins = new Set();
                const seenStories = new Set();
                return group.map(a => {
                    const snippet = a.snippet && similarity(a.snippet, a.title) < 0.80 && similarity(a.snippet, brief) < 0.85
                        ? trimExcerpt(a.snippet, 0, 240) : '';
                    const dedupedEvidence = (a.classification.evidence || []).filter(e =>
                        similarity(e.text, a.title) < 0.85 && (!snippet || similarity(e.text, snippet) < 0.80) && similarity(e.text, brief) < 0.80
                    );
                    const syndicated = Boolean(
                        a.origin && a.origin !== 'unknown' && (seenOrigins.has(a.origin) || (a.storyId && seenStories.has(a.storyId)))
                    );
                    if (a.origin && a.origin !== 'unknown') seenOrigins.add(a.origin);
                    if (a.storyId) seenStories.add(a.storyId);
                    return {
                        id: a.id, title: a.title, snippet, url: a.url,
                        source: a.source || a.publisher,
                        publisher: a.publisher,
                        publishedAt: a.publishedAt,
                        origin: a.origin || a.publisher,
                        wireAgency: a.wireAgency || null,
                        syndicated,
                        sourceKind: a.sourceKind || (a.authoritative ? 'agency' : 'regional'),
                        audit: a.audit,
                        classification: { ...a.classification, evidence: dedupedEvidence },
                        provenance: a.provenance,
                    };
                });
            })(),
            explanation: {
                rubric: VERSION,
                provisional: !hasAuthoritative,
                reasons: hasAuthoritative ? ['authoritative-agency-feed'] : confirmed ? ['two-distinct-reporting-origins'] : ['insufficient-independent-current-evidence'],
                evidence: group.flatMap(a => a.classification.evidence.map(e => ({ ...e, articleId: a.id, url: a.url }))),
            },
            newestEvidenceAt,
            lastChecked: now,
            pipelineVersion: VERSION,
            lineage: candidates.filter(x => x.p.id !== id).map(x => ({ id: x.p.id, relation: used.has(x.p.id) ? 'related-or-split' : 'merged-from' })),
        });
    }

    attachStorylines(situations, previous, now);
    for (const s of situations) s.visibility = visibility(s);
    return situations.sort((a, b) => b.rankScore - a.rankScore || (b.score || 0) - (a.score || 0) || a.id.localeCompare(b.id));
}

function rankNews(items, situations = [], now = new Date().toISOString(), { triageLookup = null } = {}) {
    const articleToSit = new Map();
    for (const s of situations) for (const id of (s.articleIds || [])) articleToSit.set(id, s.id);
    const seenTitleKeys = [];
    const seenIds = new Set();
    const ranked = [];

    for (const raw of items) {
        let enriched = raw;
        const prelim = normalizeArticle(raw, now);
        if (!prelim.title || seenIds.has(prelim.id)) continue;
        // Enforce 48h freshness window on live OSINT news river (eliminates 53-day-old slow-feed backlog)
        if (!prelim.publishedAt || !fresh(prelim, now, NEWS_RIVER_WINDOW_MS)) continue;
        if (!raw._triage && triageLookup) {
            const cached = triageLookup(prelim.id, prelim);
            if (cached) enriched = { ...raw, _triage: cached };
        }
        const a = enriched === raw ? prelim : normalizeArticle(enriched, now);
        const cls = classify(a);
        // Only surface OSINT-relevant geopolitical/crisis reporting in the watch-floor news river
        if (cls.relevance !== 'relevant' && !cls.wireOnly) continue;
        const terms = titleTerms(a.title);
        if (seenTitleKeys.some(prev => termSimilarity(prev, terms) >= 0.88)) continue;
        seenIds.add(a.id);
        seenTitleKeys.push(terms);

        const ageHours = Math.max(0, (Date.parse(now) - Date.parse(a.publishedAt)) / 3600000);
        const recencyFactor = Math.exp(-Math.LN2 * ageHours / 6);
        const priority = (cls.score || 2) * (0.65 + 0.35 * recencyFactor) + (articleToSit.has(a.id) ? 0.5 : 0);

        ranked.push({
            ...raw,
            id: a.id,
            pubDate: a.publishedAt,
            category: cls.category,
            event: cls.event,
            score: cls.score,
            relevance: cls.relevance,
            situationId: articleToSit.get(a.id) || null,
            isBreaking: (cls.score || 0) >= 6.5 && ageHours <= 6,
            priority: Number(priority.toFixed(2)),
        });
    }
    return ranked.sort((a, b) => b.priority - a.priority || Date.parse(b.pubDate || 0) - Date.parse(a.pubDate || 0));
}

// Compare category and relevance on the same normalized text. No extra inference.
function auditArticle(a, totals) {
    const c = a.classification;
    const { engine } = c;
    const agency = engine === 'agency';
    totals[engine]++;
    totals[c.relevance]++;
    if (c.relevance === 'relevant' && !a.location) totals.unlocated++;
    const route = agency ? 'structured feed' : a.triage && engine === 'rules' ? 'local safeguard' : a.route;
    const failures = ['budget exhausted', 'missing or invalid response', 'request failed', 'requests stopped'];
    if (failures.includes(route)) totals.fallbacks++;
    totals.routes[route] = (totals.routes[route] || 0) + 1;
    const audit = { engine, route, locationSource: a.locationSource, locationReason: a.locationReason,
        precision: a.location?.precision || 'unknown', place: a.location?.name || null };
    if (a.triage && !agency) {
        audit.modelRoute = a.route;
        const local = classify({ ...a, triage: null });
        audit.rules = local.relevance === 'relevant' ? local.category : local.relevance;
        audit.gemini = a.triage.relevant ? a.triage.category : 'irrelevant';
        totals.compared++;
        if (audit.rules !== audit.gemini) totals.disagreements++;
    }
    return audit;
}

function prepareArticles(raw, now) {
    const articles = deduplicate(raw, now);
    for (const a of articles) a.classification = classify(a);
    return articles;
}

function runPipeline(raw, options = {}) {
    const { now = new Date().toISOString() } = options;
    return finishPipeline(prepareArticles(raw, now), { ...options, now });
}

function finishPipeline(articles, { previous = [], now, history = {}, countryBaselines = null, embeddingsById = null }) {
    const audit = { total: articles.length, rules: 0, gemini: 0, agency: 0, compared: 0,
        disagreements: 0, relevant: 0, irrelevant: 0, uncertain: 0, unlocated: 0, fallbacks: 0, routes: {} };
    articles.forEach(a => {
        a.audit = auditArticle(a, audit);
        if (!a.embedding && embeddingsById?.has(a.id)) a.embedding = embeddingsById.get(a.id);
    });
    return { audit, articles, situations: buildSituations(articles, previous, now, { history, countryBaselines }), pipelineVersion: VERSION };
}

function isFreshForAlert(s, now, { novelIds = null } = {}) {
    if (!s) return false;
    const nowMs = Date.parse(now);
    if (!Number.isFinite(nowMs)) return true;
    const limitMs = s.confidence === 'authoritative' ? SENSOR_ALERT_FRESHNESS_MS : ALERT_FRESHNESS_MS;

    // 1. Check situation newestEvidenceAt (synthetic unit-test fixtures without timestamps stay eligible)
    if (s.newestEvidenceAt) {
        const newestMs = Date.parse(s.newestEvidenceAt);
        if (Number.isFinite(newestMs) && (nowMs - newestMs) > limitMs) return false;
    }

    // 2. When novel evidence IDs drove an escalation, require at least one novel article itself to be fresh
    if (Array.isArray(novelIds) && novelIds.length && Array.isArray(s.topArticles) && s.topArticles.length) {
        const novelSet = new Set(novelIds);
        const datedNovel = s.topArticles.filter(a => novelSet.has(a.id) && a.publishedAt);
        if (datedNovel.length) {
            const anyFreshNovel = datedNovel.some(a => {
                const age = nowMs - Date.parse(a.publishedAt);
                return Number.isFinite(age) && age <= limitMs;
            });
            if (!anyFreshNovel) return false;
        }
    }
    return true;
}

function alertPayloadBase(s, now) {
    return {
        situationId: s.id,
        name: s.name,
        eventTitle: s.eventTitle || s.headline || s.name,
        region: s.region || null,
        countryCode: s.theater?.code || null,
        storylineId: s.storyline?.id || null,
        storylineKey: s.storyline?.key || null,
        storylineLabel: s.storyline?.label || null,
        type: s.type,
        time: now,
        recordedAt: now,
        evidenceAt: s.newestEvidenceAt || null,
        evidenceIds: Array.isArray(s.evidenceIds) ? s.evidenceIds : [],
        pipelineVersion: VERSION,
    };
}

function advanceAlerts(situations, state = {}, { successful = true, now = new Date().toISOString() } = {}) {
    const next = structuredClone(state || {}), alerts = [];
    if (!successful) {
        for (const [id, entry] of Object.entries(next)) {
            if (id === '_meta' || !entry || typeof entry !== 'object') continue;
            entry.pending = null;
            entry.streak = 0;
        }
        return { state: next, alerts };
    }

    const hasBaseline = Boolean(next._meta?.seeded && next._meta?.version === VERSION)
        || Object.entries(next).some(([id, entry]) => id !== '_meta' && entry?.version === VERSION);
    const seenFronts = new Set(
        next._meta?.version === VERSION && Array.isArray(next._meta.seenFronts) ? next._meta.seenFronts : []
    );

    const active = new Set(situations.map(s => s.id));
    for (const [id, entry] of Object.entries(next)) {
        if (id === '_meta' || !entry || typeof entry !== 'object') continue;
        if (!active.has(id)) { entry.pending = null; entry.streak = 0; }
    }

    for (const s of situations) {
        const old = next[s.id];
        const confirmed = s.evidenceState === 'confirmed';
        const score = Number(s.score) || 0;
        const evidenceIds = Array.isArray(s.evidenceIds) ? s.evidenceIds : [];

        if (!old || old.version !== VERSION) {
            const fireNewCritical = hasBaseline && confirmed && score >= 7.5 && isFreshForAlert(s, now);
            next[s.id] = {
                version: VERSION,
                baseline: confirmed ? score : 0,
                pending: null,
                streak: 0,
                seen: [...evidenceIds],
                alerted: fireNewCritical ? [score] : [],
                lastSeenAt: now,
            };
            if (fireNewCritical) {
                alerts.push({
                    ...alertPayloadBase(s, now),
                    id: `alert-${hash(`${s.id}:${VERSION}:new-critical:${score}`)}`,
                    kind: 'new-critical',
                    authoritative: s.confidence === 'authoritative',
                    previousScore: null,
                    from: 'new',
                    to: 'critical',
                    score,
                });
            }
            continue;
        }

        old.lastSeenAt = now;
        if (!confirmed) { old.pending = null; old.streak = 0; continue; }

        // Brand-new confirmation of a Critical (>= 7.5) situation previously tracked as developing
        if (hasBaseline && old.baseline === 0 && score >= 7.5 && (!Array.isArray(old.alerted) || old.alerted.length === 0)) {
            const novelIds = evidenceIds.filter(id => !(old.seen || []).includes(id));
            if (isFreshForAlert(s, now, { novelIds })) {
                alerts.push({
                    ...alertPayloadBase(s, now),
                    id: `alert-${hash(`${s.id}:${VERSION}:new-critical:${score}`)}`,
                    kind: 'new-critical',
                    authoritative: s.confidence === 'authoritative',
                    previousScore: null,
                    from: 'developing',
                    to: 'critical',
                    score,
                });
                old.alerted = [score];
            }
            old.baseline = score;
            old.seen = [...new Set([...(old.seen || []), ...evidenceIds])];
            old.pending = null;
            old.streak = 0;
            continue;
        }

        if (score <= old.baseline) { old.pending = null; old.streak = 0; continue; }
        const novelIds = evidenceIds.filter(id => !(old.seen || []).includes(id));
        if (old.pending !== score) {
            old.pending = score;
            old.streak = 0;
            old.novel = novelIds.length > 0;
            old.novelIds = novelIds;
        } else if (novelIds.length > 0) {
            old.novel = true;
            old.novelIds = [...new Set([...(old.novelIds || []), ...novelIds])];
        }
        old.streak++;
        if (old.streak >= 2 && old.novel && !old.alerted.includes(score)) {
            if (isFreshForAlert(s, now, { novelIds: old.novelIds || novelIds })) {
                alerts.push({
                    ...alertPayloadBase(s, now),
                    id: `alert-${hash(`${s.id}:${VERSION}:${score}`)}`,
                    kind: 'escalation',
                    previousScore: old.baseline > 0 ? old.baseline : null,
                    from: old.baseline >= 7.5 ? 'critical' : old.baseline >= 4.5 ? 'elevated' : old.baseline ? 'stable' : 'developing',
                    to: s.status,
                    score,
                });
                old.alerted.push(score);
            }
            old.baseline = score;
            old.seen = [...new Set([...old.seen, ...evidenceIds])];
            old.pending = null;
            old.novelIds = [];
            old.streak = 0;
        }
    }

    // Spillover -> Counter-Offensive / Retaliatory Front Promotion alerts (1 per front key once confirmed)
    const promotedFronts = new Map();
    for (const s of situations) {
        const st = s.storyline;
        if (!st || (st.kind !== 'counter-offensive' && st.kind !== 'retaliation') || !st.key) continue;
        if (!promotedFronts.has(st.key)) promotedFronts.set(st.key, { story: st, members: [] });
        promotedFronts.get(st.key).members.push(s);
    }
    for (const [frontKey, { story, members }] of promotedFronts) {
        if (!hasBaseline) {
            seenFronts.add(frontKey);
            continue;
        }
        if (seenFronts.has(frontKey)) continue;
        if (!members.some(m => m.evidenceState === 'confirmed')) continue;
        const lead = members.find(m => m.id === story.leadId)
            || [...members].sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0))[0];
        if (!lead) continue;
        seenFronts.add(frontKey);
        const leadScore = Number(lead.score) || 0;
        const leadEntry = next[lead.id];
        if (leadEntry && lead.evidenceState === 'confirmed' && leadEntry.baseline < leadScore) {
            leadEntry.baseline = leadScore;
            if (!leadEntry.alerted.includes(leadScore)) leadEntry.alerted.push(leadScore);
            leadEntry.seen = [...new Set([...(leadEntry.seen || []), ...(lead.evidenceIds || [])])];
            leadEntry.pending = null;
            leadEntry.streak = 0;
        }
        if (!isFreshForAlert(lead, now)) continue;
        alerts.push({
            ...alertPayloadBase(lead, now),
            id: `alert-${hash(`front:${frontKey}:${VERSION}:${story.kind}`)}`,
            kind: 'front-promoted',
            frontKind: story.kind,
            name: story.label || lead.name,
            parentStoryLabel: story.parentStoryLabel || null,
            previousScore: null,
            from: 'spillover',
            to: story.kind,
            score: leadScore || null,
        });
    }

    next._meta = {
        seeded: hasBaseline || situations.length > 0,
        version: VERSION,
        seenFronts: [...seenFronts].slice(-200),
    };

    const sitEntries = Object.entries(next).filter(([id]) => id !== '_meta');
    if (sitEntries.length > 500) {
        const inactive = sitEntries
            .filter(([id]) => !active.has(id))
            .sort((a, b) => Date.parse(a[1]?.lastSeenAt || 0) - Date.parse(b[1]?.lastSeenAt || 0));
        for (const [id] of inactive.slice(0, sitEntries.length - 500)) delete next[id];
    }

    return { state: next, alerts };
}

module.exports = {
    VERSION,
    WINDOW_MS,
    NEWS_RIVER_WINDOW_MS,
    ALERT_FRESHNESS_MS,
    SENSOR_ALERT_FRESHNESS_MS,
    canonicalUrl,
    canonicalizeIncidentKey,
    buildEventTitle,
    validDate,
    normalizeArticle,
    casualtySeverity,
    patterns,
    classify,
    similarity,
    deduplicate,
    fresh,
    computeSignal,
    computeRankScore,
    rankNews,
    prepareArticles, finishPipeline, runPipeline,
    visibility,
    advanceAlerts,
};
