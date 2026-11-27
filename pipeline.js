'use strict';
const { createHash } = require('node:crypto');
const { extractCountries } = require('./countries-data');
const VERSION = 'evidence-v1';
const WINDOW_MS = 24 * 60 * 60 * 1000;
const hash = value => createHash('sha256').update(value).digest('hex').slice(0, 24);
const clean = value => String(value || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const tokens = text => clean(text).toLowerCase().match(/[a-z0-9]+/g) || [];
function canonicalUrl(value) {
    try {
        const url = new URL(value);
        if (!['https:', 'http:'].includes(url.protocol)) return '';
        url.hash = '';
        for (const key of [...url.searchParams.keys()]) if (/^(utm_|fbclid$|gclid$)/i.test(key)) url.searchParams.delete(key);
        url.searchParams.sort();
        return url.href;
    } catch { return ''; }
}
function validDate(value) {
    if (!value) return null;
    // GDELT seendate is discovery time, not necessarily publication time.
    const time = Date.parse(value);
    return Number.isFinite(time) ? new Date(time).toISOString() : null;
}
const STOP_WORDS = new Set([
    'the','a','an','in','on','of','to','and','for','with','at','as','by','is','are','was','were','be','been',
    'after','says','said','say','from','over','into','amid','that','this','its','it','has','have','had','will',
    'new','news','report','reports','video','watch','live','updates','latest','today','now','their','his','her',
    'they','who','what','why','how','more','than','about','under','between','against','before','during','through',
]);
function similarity(a, b, exclude = []) {
    const excluded = new Set(exclude.map(w => w.toLowerCase()));
    const x = new Set(tokens(a).filter(w => w.length > 2 && !STOP_WORDS.has(w) && !excluded.has(w)));
    const y = new Set(tokens(b).filter(w => w.length > 2 && !STOP_WORDS.has(w) && !excluded.has(w)));
    const overlap = [...x].filter(w => y.has(w)).length;
    return x.size && y.size ? overlap / Math.sqrt(x.size * y.size) : 0;
}
function publisherGroup(host) {
    const aliases = { 'bbc.co.uk':'bbc', 'bbc.com':'bbc', 'apnews.com':'associatedpress', 'ap.org':'associatedpress' };
    for (const [domain, group] of Object.entries(aliases)) if (host === domain || host.endsWith('.'+domain)) return group;
    const parts=host.split('.');
    const suffix=parts.slice(-2).join('.');
    const compound=new Set(['co.uk','com.au','co.za','co.ke','co.in','com.br','com.cn','co.jp','co.nz']);
    return parts.slice(compound.has(suffix)?-3:-2).join('.');
}
function extractEventFrame(title, snippet, countries) {
    const text = `${title}. ${snippet}`;
    const action = text.match(/\b(attacks?|attacked|strikes?|struck|invades?|invaded|bomb(?:ed|ing)?|shell(?:ed|ing)?|airstrikes?|clashes?|fights?|killed|kill|deaths?|casualties|evacuat\w*|flood(?:s|ing)?|earthquake|wildfire|famine|protests?|riots?|sanctions?)\b/i);
    const impact = text.match(/\b(\d{1,6}|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:people\s+)?(?:killed|dead|deaths?|injured|wounded|missing|displaced|evacuated)\b/i)
        || text.match(/\b(?:kill|kills|killed)\s+(\d{1,6}|one|two|three|four|five|six|seven|eight|nine|ten)\b/i)
        || text.match(/\b(mass casualties|mass displacement|widespread devastation|mass evacuation|state of emergency|humanitarian catastrophe)\b/i);
    const explicit = text.match(/\b(?:in|near|around|from|across)\s+([A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){0,2})/);
    let locationCode = null;
    const target = text.match(/\b(?:attacks?|strikes?|invades?|invaded|bombs?|shells?)\s+(?:on\s+)?([A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){0,2})/i);
    if (target) {
        const match = extractCountries(target[1])[0];
        if (match) locationCode = match.code;
    }
    if (explicit) {
        const match = extractCountries(explicit[1])[0];
        if (match) locationCode = match.code;
    }
    if (!locationCode && countries.length === 1) locationCode = countries[0].code;
    // For a two-country action headline, the second country is the reported target
    // unless an explicit location phrase gives a better answer.
    if (!locationCode && countries.length >= 2 && /\b(attacks?|strikes?|invades?|bomb|shell|clashes?|killed|casualties)\b/i.test(text)) {
        locationCode = countries.at(-1).code;
    }
    return {
        action: action?.[0]?.toLowerCase() || null,
        impact: impact?.[0] || null,
        locationCode,
        evidence: [action?.[0], impact?.[0]].filter(Boolean),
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
    const title = clean(raw.title || raw.name);
    const snippet = stripLeadingTitle(title, clean(raw.snippet));
    const url = canonicalUrl(raw.url || raw.link);
    let publisher = 'unknown';
    if (url) publisher = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
    const countries = extractCountries(`${title} ${snippet}`);
    const frame = extractEventFrame(title, snippet, countries);
    const candidate = countries.find(c => c.code === frame.locationCode) || null;
    // A mention is a location candidate, not a verified incident location.
    const specific = candidate && candidate.specificity > 1;
    const validCoords = Number.isFinite(raw.lat) && Number.isFinite(raw.lng) && Math.abs(raw.lat) <= 90 && Math.abs(raw.lng) <= 180;
    const categories = Array.isArray(raw.categories) ? raw.categories.map(c => clean(c).toLowerCase()).filter(Boolean) : [];
    const authoritative = !!raw._authoritative && !!raw._structured;
    const triage = raw._triage || null;
    let location = candidate ? {
        country: candidate.code, name: specific ? candidate.matchedTerm : candidate.name,
        countryName: candidate.name, specificity: candidate.specificity || 1,
        lat: specific && raw._geocoded && validCoords ? raw.lat : candidate.lat,
        lng: specific && raw._geocoded && validCoords ? raw.lng : candidate.lng,
        precision: specific && raw._geocoded && validCoords ? 'place-candidate' : 'country-approximate',
    } : null;
    if (authoritative && validCoords) {
        location = {
            country: raw._structured.countryCode || candidate?.code || 'XX',
            name: raw._structured.locationName || candidate?.name || 'Unknown',
            countryName: raw._structured.countryName || candidate?.name || raw._structured.locationName || 'Unknown',
            specificity: 2,
            lat: raw.lat,
            lng: raw.lng,
            precision: raw._structured.precision || 'verified-agency',
        };
    } else if (triage?.relevant && triage.countryCode && Number.isFinite(triage.lat) && Number.isFinite(triage.lng)) {
        const useGeocoded = raw._geocoded && validCoords;
        location = {
            country: triage.countryCode,
            name: triage.locationName || triage.countryName,
            countryName: triage.countryName,
            specificity: triage.locationName && triage.locationName.toLowerCase() !== (triage.countryName || '').toLowerCase() ? 2 : 1,
            lat: useGeocoded ? raw.lat : triage.lat,
            lng: useGeocoded ? raw.lng : triage.lng,
            precision: useGeocoded ? 'place-candidate' : 'country-approximate',
        };
    }
    return {
        id: hash(url || `${publisher}:${title.toLowerCase()}`), url, title, snippet, publisher,
        source: raw.source || publisher, language: raw.language || (raw._isDoc ? 'unknown' : 'English'),
        publishedAt: validDate(raw.publishedAt || raw.pubDate), observedAt: validDate(raw.observedAt) || now,
        ingestedAt: now, provenance: [authoritative ? (raw._provider || 'agency') : raw._isGdelt ? 'gdelt-geo' : raw._isDoc ? 'gdelt-doc' : 'rss'],
        retrievalThemes: raw._themeId ? [raw._themeId] : [], categories,
        geoOnly: !!raw._isGdelt, authoritative, structured: authoritative ? raw._structured : null, triage,
        countries: countries.map(c => c.code).sort(),
        eventFrame: frame,
        location,
    };
}
const patterns = {
    sports: /\b(football|soccer|world cup|champions league|premier league|bundesliga|borussia|dortmund|cricket|rugby|tennis|basketball|ice hockey|hockey|olympic|olympics|tournament|goalkeeper|hat.trick|playoffs|taekwondo|gold medal|silver medal|bronze medal|asian games|commonwealth games|world championships?|athletics|boxing|formula 1|f1|grand prix|nba|nfl|nhl|mlb|ufc|golf|marathon|athlete|coach|striker|midfielder|quarterback|matchday|fifa|uefa|fan pressure)\b/i,
    entertainment: /\b(box office|celebrity|album|movie review|film review|horoscope|video game|esports|grammy|oscars?|emmys?|bafta|cinema|netflix|trailer|soundtrack|bestseller|memoir|biography|wild man of cinema|bigfoot)\b/i,
    corporate: /\b(cost-cutting|quarterly earnings|shareholders?|stock price|ipo|merger|acquisition|layoffs?|dividend|revenue forecast|upi charges|auto\s?maker|car\s?maker)\b/i,
    metaphorDisaster: /\b(blue|red|political|electoral|media|cultural|economic)\s+(tsunami|earthquake|wildfire|flood)\b|\b(tsunami|flood)\s+of\b/i,
    historical: /\b(anniversary|commemorat\w*|on this day|in (?:19\d\d|20[01]\d)|history of|historical|decades ago)\b/i,
    opinion: /\b(opinion|editorial|hypothetical|simulation|fictional|novel|commentary|op-ed)\b/i,
    opinionTitle: /^(opinion|editorial|comment|analysis|letters?|review|podcast|what the media)\b/i,
    noisePath: /\/(sport|sports|football|soccer|entertainment|culture|lifestyle|arts|travel|food|film|music|business|autos)\//i,
    opinionPath: /\/(opinion|commentisfree|editorial|op-ed|letters)\//i,
    noiseCategory: /^(sport|sports|football|soccer|entertainment|culture|lifestyle|arts|travel|food|film|music|autos)$/i,
};
const NUM = '(?:(?:at\\s+least|more\\s+than|over|up\\s+to|nearly|about|around|some)\\s+)?(?:\\d{1,6}|one|two|three|four|five|six|seven|eight|nine|ten|dozens?|scores?|hundreds?|thousands?)';
const RULES = [
    ['Armed Conflict', 8, new RegExp(`\\b(attacks?|attacked|airstrikes?|strikes?|struck|invades?|invaded|bombed|shell(?:ed|ing)?)\\b[^.!?]{0,70}\\b${NUM}\\s+(?:people\\s+|palestinians\\s+|civilians\\s+|soldiers\\s+|troops\\s+)?(?:killed|dead|deaths?|injured|wounded)\\b`, 'i')],
    ['Armed Conflict', 8, new RegExp(`\\b(attacks?|attacked|airstrikes?|strikes?|struck|invades?|invaded|bombed|shell(?:ed|ing)?)\\b[^.!?]{0,70}\\b(?:kill|kills|killed|leave|leaves|left)\\s+${NUM}(?:\\s+(?:people|palestinians|civilians|soldiers|troops))?(?:\\s+(?:dead|killed|wounded|injured))?\\b`, 'i')],
    ['Armed Conflict', 8, new RegExp(`\\b${NUM}\\s+(?:people\\s+|palestinians\\s+|civilians\\s+|soldiers\\s+)?(?:killed|dead|deaths?|injured|wounded)\\b[^.!?]{0,70}\\b(attacks?|attacked|airstrikes?|strikes?|struck|invades?|invaded|bombed|shell(?:ed|ing)?)\\b`, 'i')],
    ['Humanitarian Crisis', 8, /\b(famine (?:declared|confirmed)|widespread starvation|mass displacement|humanitarian catastrophe)\b/i],
    ['Armed Conflict', 8, /\b(full.scale invasion|sustained (?:airstrikes|shelling|bombardment)|massacre|mass casualties)\b/i],
    ['Disaster', 8, /\b(catastrophic (?:flooding|earthquake|wildfire)|widespread devastation)\b/i],
    ['Armed Conflict', 5, /\b(attack(?:s|ed)?|airstrikes?|shelling|bombing|armed clashes|gunfire|missile (?:attack|strike)|drone (?:attack|strike)|strikes?\s+(?:on|in|hit|target|against)|precision munitions|troops (?:invade|invaded)|bomb (?:attack|explodes|exploded))\b/i],
    ['Disaster', 5, /\b(earthquake|tsunami|wildfire|flooding|floods?|mass evacuation|state of emergency)\b/i],
    ['Humanitarian Crisis', 5, /\b(refugees?|displaced|displacement|famine|humanitarian (?:crisis|emergency))\b/i],
    ['Civil Unrest', 5, /\b(violent (?:protests|clashes)|riots?|military coup|coup attempt)\b/i],
    ['Military Operations', 2, /\b(troops deployed|military deployment|military operation|missile test|nuclear weapon|uranium enrichment|warships?)\b/i],
    ['Civil Unrest', 2, /\b(protests?|protesters|demonstrations?|general strike|cracks? down|cracking down)\b/i],
    ['Diplomacy', 2, /\b(sanctions|embargo|ceasefire|peace talks|diplomatic|treaty|ambassador)\b/i],
];
const WORD_NUMBERS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, dozen: 12, dozens: 24, score: 20, scores: 40, hundred: 100, hundreds: 200, thousand: 1000, thousands: 2000 };
function parseCasualtyCount(str) {
    if (!str) return null;
    const digit = str.match(/\b(\d{1,6})\b/);
    if (digit) return Number(digit[1]);
    const word = str.toLowerCase().match(/\b(one|two|three|four|five|six|seven|eight|nine|ten|dozens?|scores?|hundreds?|thousands?)\b/);
    return word ? WORD_NUMBERS[word[1]] || null : null;
}
function continuousFallbackScore(best) {
    if (best.score === 8) {
        const count = parseCasualtyCount(best.match?.[0]);
        if (count !== null && count > 0) {
            return Number(Math.min(9.8, 6.2 + Math.log10(count + 1) * 1.15).toFixed(1));
        }
        return 8.0;
    }
    return best.score;
}
function classify(article) {
    const title = article.title || '';
    const text = `${title}. ${article.snippet || ''}`;
    const result = { relevance: 'uncertain', category: null, score: null, evidence: [], reasons: [], version: VERSION };
    if (article.authoritative && article.structured) {
        const s = article.structured;
        return {
            ...result,
            relevance: 'relevant',
            category: s.category,
            score: s.score,
            evidence: s.evidence ? [{ text: s.evidence, matched: s.category }] : [],
            reasons: ['authoritative-agency-feed'],
        };
    }
    if (article.triage) {
        const t = article.triage;
        if (!t.relevant) {
            return { ...result, relevance: 'irrelevant', reasons: [`llm-${t.reason || 'filtered'}`], model: t.model };
        }
        return {
            ...result,
            relevance: 'relevant',
            category: t.category,
            score: t.score,
            evidence: t.evidenceQuote ? [{ text: t.evidenceQuote, matched: t.category }] : [],
            reasons: ['llm-structured-triage', `llm-${t.reason || 'event'}`],
            model: t.model,
        };
    }
    if (article.geoOnly) return { ...result, reasons: ['location-mention-only'] };
    if (!/^(english|en)$/i.test(article.language)) return { ...result, reasons: ['unsupported-language'] };
    const literalEmergency = /\b(killed|injured|evacuat\w*|bomb (?:exploded|explodes)|gunfire|police fired|state of emergency)\b/i.test(text);
    const civicContext = /\b(protest(?:s|ers)? (?:against|over)|boycott (?:over|against)|diplomatic (?:boycott|row|crisis))\b/i.test(text);
    const hasNoiseCategory = (article.categories || []).some(c => patterns.noiseCategory.test(c));
    const hasNoiseUrl = patterns.noisePath.test(article.url || '');
    if ((patterns.sports.test(text) || patterns.entertainment.test(text) || hasNoiseCategory || hasNoiseUrl) && !literalEmergency && !civicContext) {
        return { ...result, relevance: 'irrelevant', reasons: ['routine-sports-or-entertainment'] };
    }
    if (patterns.corporate.test(text) && !literalEmergency) {
        return { ...result, relevance: 'irrelevant', reasons: ['routine-business-or-lifestyle'] };
    }
    if (patterns.historical.test(text) || patterns.opinion.test(title) || patterns.opinionTitle.test(title) || patterns.opinionPath.test(article.url || '')) {
        return { ...result, reasons: ['historical-hypothetical-or-opinion'] };
    }
    const negated = /\b(no|not|without|denied|denies|averted|false)\b[^.!?]{0,55}\b(casualties|killed|attack|airstrike|bombing|shelling|invasion|massacre|famine|earthquake|emergency)\b/i.test(text);
    const titleMatches = RULES.map(([category, score, re]) => ({ category, score, match: title.match(re), inTitle: true })).filter(r => r.match);
    const matches = titleMatches.length ? titleMatches : RULES.map(([category, score, re]) => ({ category, score, match: text.match(re), inTitle: false })).filter(r => r.match);
    if (!matches.length || negated) return { ...result, reasons: [negated ? 'negated-or-disputed-impact' : 'insufficient-event-context'] };
    const best = matches[0];
    if (best.category === 'Disaster' && patterns.metaphorDisaster.test(text)) {
        return { ...result, relevance: 'irrelevant', reasons: ['metaphorical-disaster-language'] };
    }
    if (best.category === 'Armed Conflict' && /\b(gunfire|bomb (?:exploded|explodes))\b/i.test(best.match[0]) &&
        !/\b(military|troops|army|insurgent|terrorist|stadium|mass casualties|mass evacuation)\b/i.test(text)) {
        return { ...result, reasons: ['violence-without-geopolitical-or-major-crisis-context'] };
    }
    if (best.category === 'Disaster' && best.score === 5 &&
        !/\b(evacuat\w*|state of emergency|killed|deaths?|injured|destroyed|displaced|emergency shelters|thousands|millions)\b/i.test(text)) {
        return { ...result, category:'Disaster', reasons:['impact-not-established'] };
    }
    const sourceText = best.inTitle ? title : text;
    const at = best.match.index;
    const score = continuousFallbackScore(best);
    return { ...result, relevance: 'relevant', category: best.category, score,
        evidence: [{ text: trimExcerpt(sourceText, at - 65, at + best.match[0].length + 100), matched: best.match[0] }],
        reasons: ['explicit-reported-event', 'continuous-rubric'],
    };
}
function deduplicate(raw, now) {
    const map = new Map();
    for (const item of raw) {
        const article = normalizeArticle(item, now);
        if (!article.title) continue;
        const old = map.get(article.id);
        if (!old) { map.set(article.id, article); continue; }
        const preferred = old.geoOnly && !article.geoOnly ? article : old;
        map.set(article.id, { ...preferred, publishedAt: old.publishedAt || article.publishedAt,
            provenance: [...new Set([...old.provenance, ...article.provenance])],
            retrievalThemes: [...new Set([...old.retrievalThemes, ...article.retrievalThemes])] });
    }
    const articles = [...map.values()].sort((a,b) => a.id.localeCompare(b.id));
    for (let i = 0; i < articles.length; i++) {
        const a = articles[i];
        const duplicate = articles.slice(0, i).find(b => similarity(a.title, b.title) >= 0.88);
        a.storyId = duplicate ? duplicate.storyId : a.id;
        const wire = `${a.title} ${a.snippet}`.match(/\b(Reuters|Associated Press|Agence France.Presse)\b/i);
        a.origin = wire ? wire[1].toLowerCase().replace(/\W/g, '') : publisherGroup(a.publisher);
    }
    return articles;
}
function fresh(article, now) {
    const age = Date.parse(now) - Date.parse(article.publishedAt);
    return Number.isFinite(age) && age >= -5 * 60000 && age <= WINDOW_MS;
}
function compatible(a, b) {
    if (a.classification.category !== b.classification.category) return false;
    if (!a.location || !b.location || a.location.country !== b.location.country) return false;
    // Two distinct named cities in the same country must not merge,
    // but a city-level report and a country-level report on the same event can merge.
    const bothSpecific = (a.location.specificity || 1) > 1 && (b.location.specificity || 1) > 1;
    if (bothSpecific && a.location.name !== b.location.name) return false;
    const countryTokens = tokens(a.location.countryName || a.location.name || '');
    const titleSim = similarity(a.title, b.title, countryTokens);
    const fullSim = similarity(`${a.title} ${a.snippet || ''}`, `${b.title} ${b.snippet || ''}`, countryTokens);
    return titleSim >= 0.30 || fullSim >= 0.25 ||
        (a.eventFrame?.impact && b.eventFrame?.impact && a.classification.category === 'Armed Conflict');
}
function computeSignal({ score, sourceDiversity, newestEvidenceAt, now, corroborated = false, authoritative = false, history = null, baseline = [] }) {
    const base = score || 0;
    const ageHours = newestEvidenceAt ? Math.max(0, (Date.parse(now) - Date.parse(newestEvidenceAt)) / 3600000) : 24;
    // Smooth exponential half-life decay (6h half-life, no step cliffs)
    const recencyFactor = Math.exp(-Math.LN2 * ageHours / 6);
    // Smooth logarithmic corroboration boost
    const corroborationFactor = authoritative
        ? 1.5
        : (corroborated || sourceDiversity > 1)
            ? Math.log1p(Math.max(0, sourceDiversity - 1)) * 1.4 + (corroborated ? 0.6 : 0)
            : 0;
    // Velocity / acceleration from trailing 6h SQLite snapshot history
    const diversityDelta = history ? Math.max(0, sourceDiversity - (history.minDiversity || 0)) : 0;
    const scoreDelta = history ? Math.max(0, base - (history.minScore || 0)) : 0;
    const velocityBonus = Math.min(2.5, diversityDelta * 0.8 + scoreDelta * 0.35);
    const rawSignal = Number((base * (0.7 + 0.3 * recencyFactor) + corroborationFactor + velocityBonus).toFixed(2));

    let percentile = null;
    if (Array.isArray(baseline) && baseline.length >= 25) {
        let lo = 0, hi = baseline.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (baseline[mid] <= rawSignal) lo = mid + 1; else hi = mid; }
        percentile = Math.round((lo / baseline.length) * 100);
    }
    const momentum = velocityBonus >= 0.35 ? 'rising' : recencyFactor < 0.25 ? 'cooling' : 'steady';
    return {
        severity: base,
        recencyFactor: Number(recencyFactor.toFixed(2)),
        corroborationFactor: Number(corroborationFactor.toFixed(2)),
        velocityBonus: Number(velocityBonus.toFixed(2)),
        momentum,
        rawSignal,
        percentile,
    };
}
function computeRankScore(score, sourceDiversity, newestEvidenceAt, now, opts = {}) {
    return computeSignal({ score, sourceDiversity, newestEvidenceAt, now, ...opts }).rawSignal;
}
const BOILERPLATE_SENTENCE = /\b(sign up|subscribe|newsletter|click here|read more|watch live|follow us|continue reading|all rights reserved|listen to our podcast)\b/i;
function curateBrief(group, representative) {
    if (representative.triage?.summary) return representative.triage.summary;
    if (representative.structured?.evidence) return representative.structured.evidence;
    const headline = representative.title || '';
    const candidates = [];
    for (const a of group) {
        const cleaned = stripLeadingTitle(headline, a.snippet || '');
        if (!cleaned) continue;
        const sentences = cleaned.split(/(?<=[.!?])\s+/).map(s => s.trim()).filter(s => s.length >= 35 && s.length <= 260);
        for (const s of sentences) {
            if (BOILERPLATE_SENTENCE.test(s)) continue;
            if (similarity(s, headline) >= 0.85) continue;
            candidates.push(s);
        }
    }
    const extra = candidates[0] || '';
    if (!extra) return headline;
    // If the lead sentence already covers >=60% of the headline's content words and is longer,
    // use it directly instead of repeating the headline before it.
    if (extra.length > headline.length && headlineCoverage(headline, extra) >= 0.60) return extra;
    const sep = /[.!?]$/.test(headline) ? ' ' : '. ';
    return `${headline}${sep}${extra}`;
}
function describeSeverity(category, score, hasAuthoritative) {
    if (!score) return 'Unscored — insufficient dated evidence in the active 24h window.';
    const tier = score >= 7.5 ? `Critical (${score}/10)` : score >= 4.5 ? `Elevated (${score}/10)` : `Monitoring (${score}/10)`;
    if (hasAuthoritative) {
        return score >= 7.5 ? `${tier} — Official agency severe emergency alert.`
            : score >= 4.5 ? `${tier} — Official agency moderate disaster alert.`
            : `${tier} — Official agency monitoring telemetry.`;
    }
    const byCat = {
        'Armed Conflict': score >= 7.5 ? 'Reported casualties or mass violence in active conflict.' : 'Active military strikes, shelling, or armed clashes reported.',
        'Humanitarian Crisis': score >= 7.5 ? 'Declared famine, starvation, or mass displacement reported.' : 'Refugee displacement or humanitarian emergency reported.',
        'Disaster': score >= 7.5 ? 'Catastrophic natural disaster or widespread devastation.' : 'Significant natural disaster with evacuations or emergency impact.',
        'Civil Unrest': score >= 4.5 ? 'Violent protests, riots, or coup attempt reported.' : 'Localized protests, strikes, or political crackdown reported.',
        'Military Operations': 'Military deployment, exercises, or strategic weapons activity.',
        'Diplomacy': 'Sanctions, ceasefire talks, or high-level diplomatic developments.',
    };
    return `${tier} — ${byCat[category] || 'Reported geopolitical development.'}`;
}
function describeCorroboration(evidenceState, confidence, sourceDiversity) {
    if (confidence === 'authoritative') return 'Verified by official agency/sensor telemetry';
    if (evidenceState === 'confirmed') return `Corroborated across ${sourceDiversity} independent reporting origins`;
    return `Developing — ${sourceDiversity || 1} reporting origin (needs 2 independent sources to confirm)`;
}
function extractHighlights(group, representative) {
    const out = [];
    if (Array.isArray(representative.structured?.highlights)) out.push(...representative.structured.highlights);
    for (const a of group) {
        if (a.eventFrame?.impact) out.push(`Impact: ${a.eventFrame.impact}`);
        if (a.eventFrame?.action) out.push(`Signal: ${a.eventFrame.action}`);
    }
    return [...new Set(out)].slice(0, 4);
}
function buildSituations(articles, previous, now, { history = {}, baseline = [] } = {}) {
    const groups = [];
    for (const a of articles.filter(a => a.classification.relevance === 'relevant')) {
        if (a.publishedAt && !fresh(a, now)) continue;
        if (a.geoOnly) continue; // available in review; cannot independently establish a situation
        const group = groups.find(g => g.every(b => compatible(a, b)));
        if (group) group.push(a); else groups.push([a]);
    }
    const used = new Set();
    const situations = groups.map(group => {
        const ids = group.map(a => a.id);
        // Prefer the highest-scoring, most specifically located article as the representative.
        const representative = [...group].sort((a, b) =>
            (b.classification.score || 0) - (a.classification.score || 0) ||
            (b.location?.specificity || 0) - (a.location?.specificity || 0) ||
            a.id.localeCompare(b.id)
        )[0];
        const candidates = previous.map(p => ({ p, overlap: (p.articleIds || []).filter(id => ids.includes(id)).length }))
            .filter(x => x.overlap || (x.p.type === representative.classification.category && x.p.locationKey === locationKey(representative) && similarity(x.p.headline || '', representative.title) >= 0.50))
            .sort((a,b) => b.overlap - a.overlap || a.p.id.localeCompare(b.p.id));
        const match = candidates.find(x => !used.has(x.p.id));
        const id = match ? match.p.id : `sit-${hash(ids.join('|'))}`;
        used.add(id);
        const eligible = group.filter(a => (a.authoritative || fresh(a, now)) && a.classification.relevance === 'relevant');
        // Syndication and common wire attribution count once, even across domains.
        const independent = [];
        for (const a of eligible) if (a.origin !== 'unknown' && !independent.some(b => a.origin === b.origin || a.storyId === b.storyId)) independent.push(a);
        const hasAuthoritative = eligible.some(a => a.authoritative);
        const proposed = Math.max(0, ...eligible.map(a => a.classification.score || 0));
        const supporting = independent.filter(a => a.classification.score >= proposed);
        const corroborated = proposed > 0 && supporting.length >= 2;
        const confirmed = proposed > 0 && (corroborated || hasAuthoritative) && !!representative.location;
        const score = proposed || null;
        const evidenceState = confirmed ? 'confirmed' : 'developing';
        const confidence = hasAuthoritative ? 'authoritative' : confirmed ? 'corroborated' : 'unconfirmed';
        const newestEvidenceAt = eligible.map(a => a.publishedAt).filter(Boolean).sort().at(-1) || null;
        const signalBreakdown = computeSignal({
            score, sourceDiversity: independent.length, newestEvidenceAt, now,
            corroborated, authoritative: hasAuthoritative,
            history: history?.[id] || null, baseline,
        });
        const rankScore = signalBreakdown.rawSignal;
        const mentionedCountries = group.flatMap(a => extractCountries(`${a.title} ${a.snippet || ''}`).map(c => c.name));
        const explicitActors = group.flatMap(a => a.triage?.actors || a.structured?.actors || []);
        const parties = [...new Set([...explicitActors, ...mentionedCountries])].slice(0, 6);
        const brief = curateBrief(group, representative);
        const highlights = extractHighlights(group, representative);
        const category = representative.classification.category || 'Unclassified';
        const severityReason = describeSeverity(category, score, hasAuthoritative);
        const corroborationLabel = describeCorroboration(evidenceState, confidence, independent.length);
        return { id, name: `${representative.location?.name || 'Location uncertain'} · ${category}`,
            headline: representative.title, lat: representative.location?.lat ?? null, lng: representative.location?.lng ?? null,
            locationKey: locationKey(representative), locationPrecision: representative.location?.precision || 'unknown',
            score, rankScore, signalBreakdown,
            status: !confirmed ? 'developing' : score >= 7.5 ? 'critical' : score >= 4.5 ? 'elevated' : 'stable',
            type: category, evidenceState, confidence,
            sourceDiversity: independent.length, articleCount: new Set(group.map(a => a.storyId)).size,
            articleIds: ids, evidenceIds: supporting.map(a => a.id).sort(),
            description: brief, brief, highlights, severityReason, corroborationLabel,
            parties, region: representative.location?.name || 'Unknown',
            topArticles: group.map(a => {
                const snippet = a.snippet && similarity(a.snippet, a.title) < 0.80 ? a.snippet.slice(0, 220) : '';
                const dedupedEvidence = (a.classification.evidence || []).filter(e => similarity(e.text, a.title) < 0.85);
                return {
                    id: a.id, title: a.title, snippet, url: a.url, source: a.publisher, publishedAt: a.publishedAt,
                    classification: { ...a.classification, evidence: dedupedEvidence }, provenance: a.provenance,
                };
            }),
            explanation: { rubric: VERSION, provisional: !hasAuthoritative, reasons: hasAuthoritative ? ['authoritative-agency-feed'] : confirmed ? ['two-distinct-reporting-origins'] : ['insufficient-independent-current-evidence'],
                evidence: group.flatMap(a => a.classification.evidence.map(e => ({ ...e, articleId: a.id, url: a.url }))) },
            newestEvidenceAt, lastChecked: now, pipelineVersion: VERSION,
            lineage: candidates.filter(x => x.p.id !== id).map(x => ({ id: x.p.id, relation: used.has(x.p.id) ? 'related-or-split' : 'merged-from' })),
        };
    });
    return situations.sort((a,b) => b.rankScore - a.rankScore || (b.score || 0) - (a.score || 0) || a.id.localeCompare(b.id));
}
function rankNews(items, situations = [], now = new Date().toISOString()) {
    const articleToSit = new Map();
    for (const s of situations) for (const id of (s.articleIds || [])) articleToSit.set(id, s.id);
    const seen = new Set();
    const ranked = [];
    for (const raw of items) {
        const a = normalizeArticle(raw, now);
        if (!a.title || seen.has(a.id)) continue;
        seen.add(a.id);
        const cls = classify(a);
        if (cls.relevance === 'irrelevant') continue;
        const ageHours = a.publishedAt ? Math.max(0, (Date.parse(now) - Date.parse(a.publishedAt)) / 3600000) : 24;
        const recency = ageHours <= 2 ? 1.5 : ageHours <= 6 ? 0.75 : ageHours <= 12 ? 0.25 : 0;
        const priority = (cls.relevance === 'relevant' ? (cls.score || 2) + 2 : 0) + recency;
        ranked.push({
            ...raw,
            id: a.id,
            category: cls.category,
            score: cls.score,
            relevance: cls.relevance,
            situationId: articleToSit.get(a.id) || null,
            isBreaking: (cls.score || 0) >= 5,
            priority: Number(priority.toFixed(2)),
        });
    }
    return ranked.sort((a, b) => b.priority - a.priority || Date.parse(b.pubDate || 0) - Date.parse(a.pubDate || 0));
}
function locationKey(a) { return a.location ? `${a.location.country}:${a.location.name}` : null; }
function runPipeline(raw, { previous = [], now = new Date().toISOString(), history = {}, baseline = [] } = {}) {
    const articles = deduplicate(raw, now);
    articles.forEach(a => { a.classification = classify(a); });
    return { articles, situations: buildSituations(articles, previous, now, { history, baseline }), pipelineVersion: VERSION };
}
function advanceAlerts(situations, state = {}, { successful = true, now = new Date().toISOString() } = {}) {
    const next = structuredClone(state), alerts = [];
    if (!successful) { for (const s of Object.values(next)) { s.pending = null; s.streak = 0; } return { state: next, alerts }; }
    const active = new Set(situations.map(s => s.id));
    for (const [id, s] of Object.entries(next)) if (!active.has(id)) { s.pending = null; s.streak = 0; }
    for (const s of situations) {
        const old = next[s.id];
        if (!old || old.version !== VERSION) {
            next[s.id] = { version: VERSION, baseline: s.evidenceState === 'confirmed' ? s.score : 0, pending: null, streak: 0, seen: s.evidenceIds, alerted: [] };
            continue; // startup/bootstrap establishes a baseline, not an escalation
        }
        if (s.evidenceState !== 'confirmed') { old.pending = null; old.streak = 0; continue; }
        if (s.score <= old.baseline) { old.pending = null; old.streak = 0; continue; }
        if (old.pending !== s.score) { old.pending = s.score; old.streak = 0; old.novel = s.evidenceIds.some(id => !old.seen.includes(id)); }
        old.novel ||= s.evidenceIds.some(id => !old.seen.includes(id));
        old.streak++;
        if (old.streak >= 2 && old.novel && !old.alerted.includes(s.score)) {
            alerts.push({ id: `alert-${hash(`${s.id}:${VERSION}:${s.score}`)}`, situationId: s.id, name: s.name,
                from: old.baseline >= 7.5 ? 'critical' : old.baseline >= 4.5 ? 'elevated' : old.baseline ? 'stable' : 'developing',
                to: s.status, score: s.score, type: s.type, time: now, evidenceIds: s.evidenceIds, pipelineVersion: VERSION });
            old.alerted.push(s.score); old.baseline = s.score; old.seen = [...new Set([...old.seen, ...s.evidenceIds])]; old.pending = null; old.streak = 0;
        }
    }
    return { state: next, alerts };
}
module.exports = { VERSION, WINDOW_MS, canonicalUrl, validDate, normalizeArticle, classify, similarity, deduplicate, fresh, computeSignal, computeRankScore, rankNews, runPipeline, advanceAlerts };
