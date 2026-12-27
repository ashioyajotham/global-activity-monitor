'use strict';

// Offline only. No imports from the server, database or enrichment clients.
const { createHash } = require('node:crypto');
const { normalizeArticle, classify } = require('../pipeline');
const { extractRecord, contextOnly } = require('../event-record');
const { actorMentions, extractCountries } = require('../countries-data');
const { policyMeasure, humanitarianEvidence } = require('../event-evidence');
const { focus } = require('../storylines');

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const actions = [
    ['kill', /\b(?:kills?|killed)\b/i],
    ['injure', /\b(?:injures?|injured|wounds?|wounded)\b/i],
    ['strike', /\b(?:air ?strikes?|strikes?|struck|bombed|shelling)\b/i],
    ['attack', /\b(?:attacks?|attacked|raids?|invaded)\b/i],
    ['evacuate', /\bevacuat(?:e[ds]?|ing|ions?)\b/i],
    ['protest', /\b(?:protests?|riots?)\b/i],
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

function extractClaim(article) {
    const title = focus(article.title).split(/;\s+|\s+while\s+|[!?]\s+|(?<!\b[A-Z])\.\s+(?=[A-Z])/)[0].trim();
    if (!title) throw Error('Missing headline');
    const start = article.title.indexOf(title);
    const scope = { source: 'title', start, end: start + title.length, text: title };
    const revision = digest([article.title, article.snippet]);
    const claimId = digest([article.id, revision, scope.source, scope.start, scope.end]);
    const evidence = [];
    function cite(field, offset, end) {
        evidence.push({ field, source: 'title', start: start + offset, end: start + end,
            text: title.slice(offset, end), origin: 'rules' });
    }

    // Reuse context cues without taking the existing classifier's decision as input.
    const context = extractRecord({ title }, { engine: 'rules', relevance: 'relevant' });
    for (const e of context.evidence) cite(e.field, e.start, e.start + e.text.length);
    const cue = context.evidence.find(e => e.field === 'development');
    const planned = ['review', 'warning', 'resolution'].includes(context.development);
    const policy = policyMeasure(title);
    const relief = humanitarianEvidence(title, '');
    const frame = article.eventFrame.action;
    const shared = policy || relief || frame;
    const index = shared ? title.toLowerCase().indexOf(shared.toLowerCase()) : -1;
    const fallback = index < 0 ? null : {
        kind: policy ? 'policy' : relief ? 'humanitarian' : frame,
        m: { index, 0: title.slice(index, index + shared.length) }
    };
    const match = actions.map(([kind, re]) => ({ kind, m: re.exec(title) }))
        .filter(x => x.m).sort((a,b) => a.m.index - b.m.index)[0] || fallback;
    const action = planned ? context.development : match?.kind ?? null;
    const offset = planned ? cue.start : match?.m.index;
    const phrase = planned ? cue.text : match?.m[0];
    if (action) cite('action', offset, offset + phrase.length);
    const negation = title.match(/\b(?:denied|denies|refuted|did not|didn't|never)\b/i);
    if (negation && context.assertion === 'reported') {
        context.assertion = 'denied';
        cite('assertion', negation.index, negation.index + negation[0].length);
    }
    const blocked = contextOnly(context);
    const actors = [], targets = [];
    let quantity = null;
    const mentions = extractCountries(title, { mentions: true });
    const organizations = actorMentions(title);
    if (action && !blocked && !planned) {
        const before = title.slice(0, offset);
        const after = title.slice(offset + phrase.length);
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
        const victim = after.match(/^\s+(?:(\d[\d,]*)\s+)?((?:[\p{L}-]+\s+){0,2}(?:soldiers?|civilians?|people|children|fighters?|troops?|police|officers?))\b/iu);
        if (victim && ['kill','injure'].includes(action) && !/^(?:killed|injured|wounded)$/i.test(phrase) && !/^(?:in|near|at|by|on)\b/i.test(victim[2])) {
            const end = offset + phrase.length + victim[0].length;
            const begin = end - victim[2].length;
            const nationality = mentions.find(c => c.isDemonym && c.firstIndex >= begin && c.endIndex <= end);
            targets.push({ text: victim[2], nationality: nationality?.code ?? null });
            cite('target', begin, end);
            if (victim[1]) {
                quantity = Number(victim[1].replaceAll(',', ''));
                const n = offset + phrase.length + victim[0].indexOf(victim[1]);
                cite('quantity', n, n + victim[1].length);
            }
        }
    }
    const places = mentions.filter(c => !c.isDemonym &&
        /\b(?:in|near|across|around|off)\s+(?:the\s+)?$/i.test(title.slice(0, c.firstIndex)) &&
        !/^\s+(?:embassy|consulate|forces|troops|army)\b/i.test(title.slice(c.endIndex)));
    // A direct target or disaster subject is usable only when no competing
    // explicit venue exists. Keep demonyms out of both paths.
    if (!places.length && !blocked && !planned) {
        for (const c of mentions) {
            if (c.isDemonym) continue;
            const prefix = title.slice(0, c.firstIndex);
            if (/\b(?:hit|hits|struck|strike on|attacks on)\s+$/i.test(prefix) ||
                (c.firstIndex === 0 && ['evacuate','flood'].includes(action))) places.push(c);
        }
    }
    const place = places.length === 1 ? places[0] : null;
    if (place) cite('venue', place.firstIndex, place.endIndex);
    const claim = {
        schema: 2, extractor: 'shadow-1', reportId: article.id, revision, claimId, scope,
        action, actors, targets, quantity, occurred: null, publishedAt: article.publishedAt,
        venue: place ? { status: 'resolved', code: place.code, name: place.matchedTerm }
            : { status: places.length ? 'ambiguous' : 'unreported' },
        assertion: action || blocked ? context.assertion : 'unknown',
        temporality: action || blocked ? context.temporality : 'unknown',
        development: context.development, impact: action && !blocked ? context.impact : 'unknown',
        defaults: ['assertion','temporality'].filter(f => context[f] !== 'unknown' &&
            (action || blocked) && !evidence.some(e => e.field === f)),
        candidate: Boolean(action && !blocked && context.development !== 'resolution'), evidence
    };
    validate(claim, article);
    return claim;
}

function compare(rows) {
    return rows.map(row => {
        const raw = row.article ?? row;
        if (raw._authoritative || raw._structured) throw Error('Expected unstructured news reports');
        const { title, snippet, publishedAt, pubDate, url } = raw;
        const article = normalizeArticle({ title, snippet, publishedAt, pubDate, url }, '2026-12-27T00:00:00Z');
        const claim = extractClaim(article);
        const old = classify(article);
        const baseline = { relevant: old.relevance === 'relevant', venue: article.location?.country ?? null,
            action: article.eventFrame.action, reasons: old.reasons };
        const differences = [];
        if (baseline.relevant !== claim.candidate) differences.push('candidate');
        if (baseline.venue !== (claim.venue.code ?? null)) differences.push('venue');
        return { id: row.id ?? article.id, baseline, claim, differences };
    });
}

if (require.main === module) {
    const input = process.argv[2];
    const rows = compare(input ? JSON.parse(require('node:fs').readFileSync(input, 'utf8')) : require('../evaluation/cases.json'));
    const count = field => rows.filter(r => r.differences.includes(field)).length;
    console.log(JSON.stringify({ reports: rows.length, disagreements: rows.filter(r => r.differences.length).length,
        candidateChanges: count('candidate'), venueChanges: count('venue'), rows }, null, 2));
}
module.exports = { compare, extractClaim, validate };
