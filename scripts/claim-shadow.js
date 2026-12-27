'use strict';

// Offline only. No imports from the server, database or enrichment clients.
const { createHash } = require('node:crypto');
const { normalizeArticle, classify, patterns } = require('../pipeline');
const { extractRecord, contextOnly, retrospectiveCue } = require('../event-record');
const { actorMentions, extractCountries } = require('../countries-data');
const { policyMeasure, humanitarianEvidence } = require('../event-evidence');
const { updateTitle } = require('../storylines');

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const actions = [
    ['threat', /\bthreaten(?:s|ed)?\s+(?:(?:a|an|to|military|full.scale)\s+){0,3}(?:invade|invasion|attack|strike|intervention|action)\b/i],
    ['deployment', /\b(?:deploy(?:s|ed|ing)?\s+(?:\d[\d,]*\s+)?(?:troops|forces|warships|soldiers)|(?:troops|forces|warships|soldiers)\s+(?:(?:have been|were|are)\s+)?deployed)\b/i],
    ['invasion', /\b(?:invades|invaded|(?:launch(?:es|ed)?|begins?|began|starts?|started)\s+(?:(?:a|an|the|full.scale|ground)\s+)*invasion|invasion (?:begins|began|underway))\b/i],
    ['operation', /\b(?:military deployment|missile test|(?:fighter jets?|aircraft) (?:intercepted|downed)|military exercises?)\b/i],
    ['disaster', /\b(?:earthquake|hurricane|typhoon|wildfire|cyclone|tsunami)\b/i],
    ['protest', /\bgeneral strike\b/i],
    ['accusation', /\b(?:accuses?|accused|condemns?|condemned|expels?|summons?)\b/i],
    ['negotiation', /\b(?:ceasefire|peace) talks\b/i],
    ['diplomacy', patterns.diplomaticHeadline],
    ['naval', /\b(?:warships?|naval vessels?)\b/i],
    ['death-toll', /\bdeath toll\b/i],
    ['kill', /\b(?:kills?|killed)\b/i],
    ['injure', /\b(?:injures?|injured|wounds?|wounded)\b/i],
    ['strike', /\b(?:air ?strikes?|strikes?|struck|bombed|shelling)\b/i],
    ['attack', /\b(?:attacks?|attacked|raids?|invaded)\b/i],
    ['evacuate', /\bevacuat(?:e[ds]?|ing|ions?)\b/i],
    ['protest', /\b(?:protests?|protesters|riots?)\b/i],
    ['flood', /\bflood(?:s|ing)?\b/i],
];

function validate(claim, article) {
    for (const { source, start, end, text } of [claim.scope, ...claim.evidence]) {
        if (!['title','snippet'].includes(source) || !Number.isInteger(start) || !Number.isInteger(end)
            || start < 0 || end <= start || end > article[source].length || article[source].slice(start, end) !== text)
            throw Error('Invalid source span for ' + claim.claimId);
        if (source !== claim.scope.source || start < claim.scope.start || end > claim.scope.end)
            throw Error('Evidence outside primary scope');
    }
}

// Never reconstruct offsets with indexOf on the full report. Repeated
// sentences and prefix removal must still point to the correct occurrence.
function scopes(article) {
    const result = [];
    for (const source of ['title', 'snippet']) {
        const original = article[source] || '';
        const input = source === 'title' ? updateTitle(original) : original;
        const base = original.length - input.length;
        const boundary = /;\s+|,?\s+(?:while|whereas|meanwhile,?|but|and|as|after)\s+|(?<=[!?])\s+|(?<!\b[A-Z]\.)(?<!\bDr\.)(?<!\bMr\.)(?<!\bMrs\.)(?<=\.)\s+(?=[A-Z])/g;
        let cursor = 0;
        function add(end) {
            const part = input.slice(cursor, end);
            const text = part.trim();
            if (!text) return;
            const start = base + cursor + part.indexOf(text);
            result.push({ source, start, end: start + text.length, text });
        }
        for (const m of input.matchAll(boundary)) {
            if (/\b(?:and|as|after)\b/i.test(m[0])) {
                // Keep noun lists intact. Split coordinated events only when
                // both sides independently name an action and geography.
                const left = input.slice(cursor, m.index);
                const right = input.slice(m.index + m[0].length).split(/[.!?;]|\s+and\s+/i, 1)[0];
                if (![left, right].every(s => actions.some(([, re]) => re.test(s)) && extractCountries(s).length)) continue;
            }
            add(m.index);
            cursor = m.index + m[0].length;
        }
        add(input.length);
    }
    return result;
}

function extractScope(article, scope, revision) {
    const { start, text: title } = scope;
    const claimId = digest([article.id, revision, scope.source, scope.start, scope.end]);
    const evidence = [];
    function cite(field, offset, end) {
        evidence.push({ field, source: scope.source, start: start + offset, end: start + end,
            text: title.slice(offset, end), origin: 'rules' });
    }

    // Reuse context cues without taking the existing classifier's decision as input.
    const context = extractRecord({ title }, { engine: 'rules', relevance: 'relevant' });
    // Distinguish an observed statement from the operation it describes.
    const statement = title.match(/\b(?:consider(?:s|ing|ed)?|review(?:s|ing|ed)?|weigh(?:s|ing|ed)?)\s+(?:deploy(?:ing|ment)|sending troops|invading|launching|attacking)\b/i);
    const warning = title.match(/\b(?:warns?|warned|threatens?|threatened)\b[^.!?]{0,50}\b(?:invade|invasion|attack|strike|airstrikes?|deploy|use force|military action)\b/i);
    const speech = statement || warning;
    if (speech && context.development === 'unknown' && !/\b(?:may|might|could|would|if|will)\b/i.test(title.slice(0, speech.index))) {
        context.development = statement ? 'review' : /^threat/i.test(warning[0]) ? 'threat' : 'warning';
        context.evidence.push({ field: 'development', start: speech.index, text: speech[0] });
    }
    const history = retrospectiveCue(title) || title.match(/^(?:a|one|two|three|\d+) years? ago\b/i);
    if (history && context.temporality !== 'historical') {
        context.temporality = 'historical';
        context.evidence = context.evidence.filter(e => e.field !== 'temporality');
        cite('temporality', history.index, history.index + history[0].length);
    }
    const cue = context.evidence.find(e => e.field === 'development');
    const hypothetical = context.evidence.find(e => e.field === 'temporality');
    if (cue && ['warning', 'review', 'threat'].includes(context.development) &&
        context.temporality === 'hypothetical' && hypothetical?.start > cue.start &&
        !/\b(?:could|might|may|would|if|will)\b/i.test(title.slice(0, cue.start))) {
        context.temporality = 'current';
        context.assertion = 'reported';
        context.evidence = context.evidence.filter(e => e !== hypothetical);
        cite('contemplated', hypothetical.start, hypothetical.start + hypothetical.text.length);
    }
    for (const e of context.evidence) cite(e.field, e.start, e.start + e.text.length);
    const intention = title.match(/\b(?:plans? to|prepares? to|set to|will|to|planning to)\s+(?:launch |begin |send )?(?:(?:a|an|the|full.scale|military|be)\s+){0,2}(?:inva(?:de|sion)|deploy(?:ment|ed)?|strike|attack)\b/i);
    const planned = ['review', 'warning', 'threat', 'resolution'].includes(context.development);
    const policy = policyMeasure(title);
    const relief = humanitarianEvidence(title, '');
    // No whole-report action or geography may leak across a boundary.
    const frame = normalizeArticle({ title }, article.ingestedAt).eventFrame.action;
    const shared = policy || relief || frame;
    const index = shared ? title.toLowerCase().indexOf(shared.toLowerCase()) : -1;
    const fallback = index < 0 ? null : {
        kind: policy ? 'policy' : relief ? 'humanitarian' : frame,
        m: { index, 0: title.slice(index, index + shared.length) }
    };
    const match = actions.map(([kind, re]) => ({ kind, m: re.exec(title) }))
        .filter(x => x.m).sort((a,b) => a.m.index - b.m.index)[0] || fallback;
    const threat = context.development === 'threat' || match?.kind === 'threat';
    const proposed = !planned && !threat && intention && (!match || intention.index <= match.m.index);
    const action = planned ? context.development : proposed ? 'plan' : match?.kind ?? null;
    const offset = planned ? cue.start : proposed ? intention.index : match?.m.index;
    const phrase = planned ? cue.text : proposed ? intention[0] : match?.m[0];
    if (action) cite('action', offset, offset + phrase.length);
    const negation = title.match(/\b(?:denied|denies|refuted|did not|didn't|never)\b/i);
    if (negation && context.assertion === 'reported') {
        context.assertion = 'denied';
        cite('assertion', negation.index, negation.index + negation[0].length);
    }
    const signals = {};
    function signal(name, re) {
        const m = title.match(re);
        if (!m) return;
        signals[name] = true;
        cite('signals.' + name, m.index, m.index + m[0].length);
    }
    for (const key of ['nonConflictIncident', 'metaphorDisaster', 'sports', 'entertainment', 'corporate',
        'historical', 'hypotheticalHeadline', 'opinion', 'opinionTitle', 'insurgencyContext']) signal(key, patterns[key]);
    signal('conditionalStatement', /\b(?:could|would|might|may|if|will)\s+(?:also\s+)?(?:warn|threaten|consider|review|announce|plan)\b/i);
    signal('conditional', /\b(?:could|would|might|may|if|possible|potential|risk of|rumou?rs? of|unconfirmed)\b/i);
    signal('military', /\b(?:military|soldiers?|troops|navy|air ?strikes?|missiles?|armed forces|invasion|invade|warships?|shelling|artillery|drone strikes?|gunfire|bombardment)\b/i);
    signal('armedStrike', /\b(?:strike|strikes|attack|attacks)\s+(?:near|in|on|against|hits?|kills?|injures?|wounds?)\b/i);
    signal('violent', /\b(?:violent|violence|riots?|clashes|injured|wounded)\b/i);
    signal('extreme', /\b(?:catastrophic|mass displacement|mass casualties|famine declared|widespread devastation|sustained shelling)\b/i);
    signal('exercise', /\b(?:exercise|drill|simulation|wargame)s?\b/i);
    signal('hazard', /\b(?:mudslides?|landslides?|hurricanes?|earthquakes?|typhoons?|flood(?:ing|s)?|wildfires?|cyclones?|tsunami)\b/i);
    signal('plannedOperation', /\b(?:plans?|prepares?|scheduled|proposed|proposes?|expected|will|considering|promises?)\b[^.!?]{0,45}\b(?:launch|attack|strike|deployment|deploy|invade|invasion|military action)\b/i);
    signal('policy', /\b(?:sanctions?|embargo)\b/i);
    signal('negative', /\b(?:no|not|never|without)\s+(?:(?:any|a|an|new|confirmed|military|reports? of)\s+){0,3}(?:invasion|attacks?|deployment|airstrikes?|troops|strikes?)\b/i);
    const blocked = contextOnly(context);
    const actors = [], targets = [];
    let quantity = null, qualifier = null, outcome = null;
    const mentions = extractCountries(title, { mentions: true });
    const organizations = actorMentions(title);
    if (action && !blocked && !planned && !proposed && !threat) {
        const before = title.slice(0, offset);
        const subject = organizations.find(x => x.end <= offset && !title.slice(x.end, offset).trim());
        const state = mentions.find(c => c.endIndex <= offset && !title.slice(c.endIndex, offset).trim());
        // Restrict role assignment to direct active verbs. Possessives, quoted
        // speech and passive subjects are not reliable actor evidence.
        if (/^(kills|injures|wounds|attacks|strikes|invades|evacuates)$/i.test(phrase)) {
            const entity = subject || state;
            if (entity && !before.slice(0, entity.start ?? entity.firstIndex).trim()) {
                actors.push({ kind: subject ? 'organization' : 'country', name: entity.name });
                cite('actor', entity.start ?? entity.firstIndex, entity.end ?? entity.endIndex);
            }
        }
        const direct = title.match(/\b(kills?|killed|wounds?|wounded|injures?|injured)\s+(?:(at least|more than|up to|about)\s+)?(\d{1,3}(?:,\d{3})+|\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b(?![.,]\d|\s+(?:million|thousand|hundred|times)\b)/i);
        const toll = title.match(/\b(death toll)\b[^.!?;]{0,90}?\b(?:climbs?|climbed|rises?|rose|reaches?|stands)\s+(?:(?:to|at)\s+)?(?:(over|at least|more than|about)\s+)?(\d[\d,]*)\b/i);
        const casualty = direct || toll;
        if (casualty) {
            const [full, verb, limit, count] = casualty;
            const end = casualty.index + full.length;
            outcome = /^(?:kill|death)/i.test(verb) ? 'killed' : 'injured';
            cite('outcome', casualty.index, casualty.index + verb.length);
            quantity = /^\d/.test(count) ? Number(count.replaceAll(',', ''))
                : 'zero one two three four five six seven eight nine ten'.split(' ').indexOf(count.toLowerCase());
            qualifier = limit?.toLowerCase() || null;
            cite('quantity', end - count.length - (limit ? limit.length + 1 : 0), end);
        }
        // A number before the outcome must not be a weapon model (F-16)
        // or the tail of a decimal. Keep the qualifier in the cited span.
        if (!casualty) {
            const passive = title.match(/(?<![\w.,-])((?:(at least|more than|up to|about)\s+)?(\d{1,3}(?:,\d{3})+|\d+))\s+(?:(?:soldiers|people|civilians|children|fighters|troops)\s+)?(?:(?:were|are|reported)\s+)?(killed|wounded|injured)\b/i);
            if (passive) {
                quantity = Number(passive[3].replaceAll(',', ''));
                qualifier = passive[2]?.toLowerCase() ?? null;
                outcome = /^killed$/i.test(passive[4]) ? 'killed' : 'injured';
                const end = passive.index + passive[0].length;
                cite('quantity', passive.index, passive.index + passive[1].length);
                cite('outcome', end - passive[4].length, end);
            }
        }
        const victimStart = casualty ? casualty.index + casualty[0].length : offset + phrase.length;
        const victim = title.slice(victimStart).match(/^\s+((?:[\p{L}-]+\s+){0,2}(?:soldiers?|civilians?|people|children|fighters?|troops?|police|officers?))\b/iu);
        if (victim && (casualty || ['kill','injure'].includes(action)) && !/^(?:in|near|at|by|on)\b/i.test(victim[1])) {
            const end = victimStart + victim[0].length;
            const begin = end - victim[1].length;
            const nationality = mentions.find(c => c.isDemonym && c.firstIndex >= begin && c.endIndex <= end);
            targets.push({ text: victim[1], nationality: nationality?.code ?? null });
            cite('target', begin, end);
        }
    }
    const places = mentions.filter(c => !c.isDemonym &&
        /\b(?:in|near|across|around|off|off the coast of|(?:north|south|east|west) of)\s+(?:the\s+)?(?:(?:(?:city|town) of|Mount|Mt\.)\s+)?$/i.test(title.slice(0, c.firstIndex)) &&
        !/^\s+(?:embassy|consulate|forces|troops|army)\b/i.test(title.slice(c.endIndex)));
    // A direct target or disaster subject is usable only when no competing
    // explicit venue exists. Keep demonyms out of both paths.
    for (const c of mentions) {
        const last = places.at(-1);
        if (!c.isDemonym && last && last.endIndex < c.firstIndex &&
            /^\s+and\s+$/i.test(title.slice(last.endIndex, c.firstIndex))) places.push(c);
    }
    if (!places.length && !blocked && !planned && !proposed && !threat) {
        for (const c of mentions) {
            if (c.isDemonym) continue;
            const prefix = title.slice(0, c.firstIndex);
            if (/\b(?:hit|hits|struck|strikes?|strike on|attacks on|invades|invaded|invasion of)\s+$/i.test(prefix) ||
                (c.firstIndex === 0 && ((action === 'protest' && c.specificity > 1) || ['evacuate','flood'].includes(action) ||
                    /^\s+(?:landslides?|mudslides?|earthquake|floods?|wildfires?|typhoon)\b/i.test(title.slice(c.endIndex))))) places.push(c);
        }
    }
    // A city can refine its country. Two named cities cannot refine one another.
    const specific = places.filter(p => p.specificity > 1);
    const distinct = new Set(places.map(p => p.code));
    const localNames = new Set(specific.map(p => p.matchedTerm));
    const place = distinct.size === 1 && localNames.size <= 1 ? specific[0] || places[0] : null;
    if (place) cite('venue', place.firstIndex, place.endIndex);
    const brief = title.replace(/^(?:(?:meanwhile|elsewhere),|and)\s+/i, '')
        .replace(/,?\s+and other [^,.!?]{0,50}news[.!]?$/i, '');
    // Linkers consume only mentions within this scope, never the parent report.
    const countries = [...new Set(mentions.filter(c => !c.isMaritime).map(c => c.code))].sort();
    const groups = organizations.map(x => x.name).sort();
    for (const m of mentions) if (!m.isMaritime) cite('countryMention', m.firstIndex, m.endIndex);
    for (const m of organizations) cite('groupMention', m.start, m.end);
    const role = title.match(/\b(?:chief of staff|(?:top |military |senior )*commander|political leader)\b/i);
    const person = role && title.slice(role.index + role[0].length)
        .match(/^,?\s+([A-Z][\p{L}'-]+(?:\s+[A-Z][\p{L}'-]+){1,3})\b/u);
    if (role) cite('role', role.index, role.index + role[0].length);
    if (person) {
        const end = role.index + role[0].length + person[0].length;
        cite('person', end - person[1].length, end);
    }
    const issue = title.match(/\b(?:anti-government|against (?:the |new )?government|election fraud|fuel prices|tax hikes)\b/i);
    if (issue) cite('issue', issue.index, issue.index + issue[0].length);
    const claim = {
        mentions: { countries, groups, issue: issue ? (/government/i.test(issue[0]) ? 'government' : issue[0].toLowerCase()) : null, role: role ? (/political/i.test(role[0]) ? 'political' : 'military') : null,
            person: person?.[1] ?? null },
        sourceUrl: article.url,
        brief,
        signals, schema: 2, extractor: 'shadow-4', reportId: article.id, revision, claimId, scope,
        action, actors, targets, quantity, qualifier, outcome, occurred: null, publishedAt: article.publishedAt,
        venue: place ? { status: 'resolved', code: place.code, name: place.matchedTerm, local: place.specificity > 1 }
            : { status: places.length ? 'ambiguous' : 'unreported' },
        assertion: action || blocked ? context.assertion : 'unknown',
        temporality: action || blocked ? context.temporality : 'unknown',
        development: context.development, impact: action && !blocked && !planned && !proposed && !threat ? context.impact : 'unknown',
        defaults: ['assertion','temporality'].filter(f => context[f] !== 'unknown' &&
            (action || blocked) && !evidence.some(e => e.field === f)),
        candidate: Boolean(action && !blocked && context.development !== 'resolution'), evidence
    };
    validate(claim, article);
    return claim;
}

// A numerical restatement can support the headline without creating a
// second event. Keep both spans and never add counts or independent origins.
function repeatsHeadline(a, b) {
    if (/\b(?:another|separate|different|earlier|previous|second|later|yesterday)\b/i.test(b.scope.text)) return false;
    if (a.scope.source !== 'title' || b.scope.source !== 'snippet' || !a.venue.code ||
        !a.outcome || a.quantity == null || a.venue.name !== b.venue.name || a.venue.code !== b.venue.code) return false;
    const fields = ['action', 'outcome', 'quantity', 'qualifier', 'assertion', 'temporality', 'actors', 'targets'];
    if (!fields.every(f => JSON.stringify(a[f]) === JSON.stringify(b[f]))) return false;
    const entities = c => [
        extractCountries(c.scope.text).map(p => p.code).sort(),
        actorMentions(c.scope.text).map(p => p.name).sort()
    ];
    return JSON.stringify(entities(a)) === JSON.stringify(entities(b));
}

function extractClaims(article) {
    if (!article.title) throw Error('Missing headline');
    const revision = digest([article.title, article.snippet]);
    const claims = [], remainder = [];
    const seen = new Set();
    for (const scope of scopes(article)) {
        const key = scope.text.toLowerCase().replace(/[.!?]+$/, '');
        if (seen.has(key)) { remainder.push(scope); continue; }
        seen.add(key);
        const claim = extractScope(article, scope, revision);
        const original = claims.find(c => repeatsHeadline(c, claim));
        if (original) {
            (original.restatements ??= []).push(scope);
            continue;
        }
        // Keep the primary even when excluded for comparison. Require
        // independent grounding before proposing any additional event.
        if (!claims.length || (claim.action && (claim.venue.code || claim.actors.length))) {
            claims.push(claim);
        } else {
            remainder.push(scope);
        }
    }
    return { claims, remainder };
}

function extractClaim(article) {
    return extractClaims(article).claims[0];
}

function compare(rows) {
    return rows.map(row => {
        const raw = row.article ?? row;
        if (raw._authoritative || raw._structured) throw Error('Expected unstructured news reports');
        const { title, snippet, publishedAt, pubDate, url } = raw;
        const article = normalizeArticle({ title, snippet, publishedAt, pubDate, url }, '2026-12-27T00:00:00Z');
        const { claims, remainder } = extractClaims(article);
        const claim = claims[0];
        const old = classify(article);
        const baseline = { relevant: old.relevance === 'relevant', venue: article.location?.country ?? null,
            action: article.eventFrame.action, reasons: old.reasons };
        const differences = [];
        if (baseline.relevant !== claim.candidate) differences.push('candidate');
        if (baseline.venue !== (claim.venue.code ?? null)) differences.push('venue');
        return { id: row.id ?? article.id, baseline, claim, claims, remainder, differences };
    });
}

if (require.main === module) {
    const input = process.argv[2];
    const rows = compare(input ? JSON.parse(require('node:fs').readFileSync(input, 'utf8')) : require('../evaluation/cases.json'));
    const count = field => rows.filter(r => r.differences.includes(field)).length;
    const claims = rows.flatMap(r => r.claims);
    console.log(JSON.stringify({ reports: rows.length, scopes: claims.length,
        multiClaimReports: rows.filter(r => r.claims.length > 1).length,
        secondaryCandidates: rows.flatMap(r => r.claims.slice(1)).filter(c => c.candidate).length, disagreements: rows.filter(r => r.differences.length).length,
        candidateChanges: count('candidate'), venueChanges: count('venue'), rows }, null, 2));
}
module.exports = { compare, extractClaim, extractClaims, validate };
