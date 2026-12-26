'use strict';

const fs = require('node:fs');
const { parseArgs } = require('node:util');
const { VERSION, normalizeArticle, classify } = require('../pipeline');
const { categories } = require('../llm-triage');
const { fields } = require('../event-record');
const { grounded } = require('../event-evidence');
const epoch = '2026-12-26T12:00:00Z';
const read = path => JSON.parse(fs.readFileSync(path, 'utf8'));
const ratio = (a, b) => b ? Number((a / b).toFixed(4)) : null;

function predict(article, triage) {
    const a = normalizeArticle({ ...article, _triage: triage }, epoch);
    const c = classify(a);
    return { category: c.relevance === 'relevant' ? c.category : null,
        country: a.location?.country || null, score: c.score, event: c.event, engine: c.engine, reasons: c.reasons };
}

function metrics(rows, path = 'rules') {
    let tp = 0, fp = 0, fn = 0, tn = 0, matched = 0, located = 0, targets = 0;
    for (const r of rows) {
        const actual = r[path], expected = r.expected;
        if (expected.category) {
            if (actual.category) tp++; else fn++;
            if (expected.category === actual.category) matched++;
            if (expected.country) {
                targets++;
                if (actual.category && actual.country === expected.country) located++;
            }
        } else if (actual.category) fp++; else tn++;
    }
    return { n: rows.length, tp, fp, fn, tn, precision: ratio(tp, tp + fp), recall: ratio(tp, tp + fn),
        f1: ratio(2 * tp, 2 * tp + fp + fn), categoryRecall: ratio(matched, tp + fn),
        countryRecall: ratio(located, targets), countryTargets: targets };
}

function eventMetrics(rows, path = 'rules') {
    const results = {};
    for (const row of rows) {
        for (const [field, label] of Object.entries(row.expected.event || {})) {
            if (!Object.hasOwn(fields, field) || !fields[field].includes(label)) throw Error('Invalid field label: ' + row.id);
            const counts = results[field] ||= { n: 0, correct: 0, errors: [] };
            counts.n++;
            if (row[path].event[field] === label) counts.correct++;
            else counts.errors.push(row.id);
        }
    }
    return results;
}

function evaluate(cases) {
    if (!Array.isArray(cases)) throw Error('Expected an array of cases');
    const seen = new Set(), rows = [];
    for (const { id, slice, article, expected, recorded } of cases) {
        if (!id || seen.has(id) || !article?.title?.trim()) throw Error('Bad or duplicate case: ' + id);
        seen.add(id);
        if (expected === null) continue;
        if (!expected || !(expected.category === null || categories.includes(expected.category)) ||
            (expected.country && (!expected.category || !/^[A-Z]{2}$/.test(expected.country)))) {
            throw Error('Invalid expected label: ' + id);
        }
        if (article._authoritative || article._isGdelt || article._structured) throw Error('Expected news text: ' + id);
        const row = { id, slice: slice || 'review', title: article.title, expected, rules: predict(article) };
        if (recorded && (!recorded.id || recorded.id === id) && typeof recorded.relevant === 'boolean' && grounded(recorded, article) &&
            (!recorded.relevant || (categories.includes(recorded.category) && Number.isFinite(recorded.score)))) {
            row.hybrid = predict(article, recorded);
            row.model = recorded.model || 'unknown';
        }
        rows.push(row);
    }
    if (!rows.length) throw Error('No adjudicated cases');
    const groups = Object.groupBy(rows, r => r.slice);
    const paired = Object.groupBy(rows.filter(r => r.hybrid), r => r.model);
    return { version: VERSION, pending: cases.length - rows.length, rules: metrics(rows), events: eventMetrics(rows),
        slices: Object.fromEntries(Object.entries(groups).map(([k, group]) => [k, metrics(group)])),
        paired: Object.fromEntries(Object.entries(paired).map(([k, group]) =>
            [k, { rules: metrics(group), hybrid: metrics(group, 'hybrid'), rulesEvents: eventMetrics(group), hybridEvents: eventMetrics(group, 'hybrid') }])), rows };
}

function reviews(flags) {
    const queue = new Map();
    for (const flag of flags) {
        if (!flag.sources?.length) throw Error('Expected a GAM review export with sources');
        for (const s of flag.sources) {
            if (!s.id || !s.title) throw Error('Missing review source');
            if (!queue.has(s.id)) queue.set(s.id, { id: s.id, slice: 'review', article: { title: s.title },
                expected: null, flags: [] });
            const row = queue.get(s.id);
            if (row.article.title !== s.title) throw Error('Changed title for ' + s.id);
            row.flags.push({ situation: flag.id, label: flag.label, reviewedAt: flag.reviewedAt });
        }
    }
    return [...queue.values()];
}

// Sample the whole retained input pool, including rejected items. IDs are URL hashes.
function sample(path, limit) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw Error('Invalid sample size');
    const db = require('better-sqlite3')(path, { readonly: true, fileMustExist: true });
    try {
        const rows = [];
        for (const r of db.prepare('SELECT id, data FROM evidence_articles ORDER BY id').iterate()) {
            const a = JSON.parse(r.data);
            if (a.geoOnly || a.authoritative || !a.title || !/^(english|en)$/i.test(a.language)) continue;
            const { title, snippet, url, categories, language, publishedAt } = a;
            rows.push({ id: r.id, slice: 'archive', article: { title, snippet, url, categories, language, publishedAt },
                expected: null, recorded: a.triage || null });
            if (rows.length === limit) break;
        }
        return rows;
    } finally { db.close(); }
}

if (require.main === module) {
    const { values: v } = parseArgs({ options: { cases: { type: 'string' }, reviews: { type: 'string' },
        sample: { type: 'string' }, limit: { type: 'string' }, json: { type: 'boolean' } } });
    if ([v.cases, v.reviews, v.sample].filter(Boolean).length > 1) throw Error('Choose one input');
    if (v.sample || v.reviews) {
        const rows = v.sample ? sample(v.sample, Number(v.limit ?? 500)) : reviews(read(v.reviews));
        console.log(JSON.stringify(rows, null, 2));
    } else {
        const result = evaluate(v.cases ? read(v.cases) : require('../evaluation/cases.json'));
        if (v.json) console.log(JSON.stringify(result, null, 2));
        else {
            console.log(VERSION, '· keyless ·', result.pending, 'pending');
            console.table({ overall: result.rules, ...result.slices });
            if (Object.keys(result.events).length) console.table(result.events);
            for (const [model, pair] of Object.entries(result.paired)) {
                console.log('Recorded decisions ·', model);
                console.table({ rules: pair.rules, hybrid: pair.hybrid });
            }
            for (const r of result.rows) {
                if (r.rules.category !== r.expected.category || (r.expected.country && r.rules.country !== r.expected.country))
                    console.log(r.id, r.title, '→', r.rules.category || 'excluded', r.rules.country || '—');
            }
        }
    }
}
module.exports = { evaluate, reviews, sample };
