'use strict';

// These are claims about the reported development, not the number of publishers.
const fields = {
    temporality: ['current', 'ongoing', 'imminent', 'historical', 'hypothetical', 'unknown'],
    assertion: ['reported', 'denied', 'disputed', 'unknown'],
    development: ['initiation', 'escalation', 'continuation', 'resolution', 'review', 'warning', 'background', 'unknown'],
    impact: ['casualties', 'displacement', 'infrastructure', 'policy', 'deprivation', 'unknown'],
};
const prompt = '- "event": optional object with ' + Object.entries(fields)
    .map(([key, values]) => key + ' (' + values.join('|') + ')').join(', ') +
    '. Base all fields on evidenceQuote. Describe the actual decision or warning, not an imagined consequence. Use unknown if unsupported.';

function cleanEvent(value) {
    if (!value || typeof value !== 'object') return null;
    const result = {};
    for (const [key, values] of Object.entries(fields)) {
        if (values.includes(value[key]) && value[key] !== 'unknown') result[key] = value[key];
    }
    return Object.keys(result).length ? result : null;
}

const context = [
    ['assertion', 'denied', /\b(?:denies|denied|deny|refutes?|no evidence of|no reports of|ruled out|rules? out|no)\s+(?!(?:responsibility|involvement|role|link|connection)\b)(?:(?:reports?|claims?|allegations?) (?:of|that) )?(?:\w+ ){0,4}(?:attacks?|airstrikes?|shelling|bombings?|invasion|mass displacement|famine|starvation|riots?|casualties|earthquake|military action)\b/i],
    ['assertion', 'disputed', /\b(?:disputes?|questions?|contests?) (?:reports?|claims?|allegations?) of\b/i],
    ['temporality', 'historical', /\b(?:anniversary of|on this day|commemorates?|years ago|(?:survivors? recall|revisits?|looks? back (?:at|on))\b[^.!?]{0,70}\b(?:19|20)\d{2})\b/i],
    ['temporality', 'hypothetical', /^will\b[^.!?]*\?|^(?:what (?:happens )?if|could|would|might)\b|\b(?:predicts? possible|risk of|fears? of|(?:could|might|may|would) (?:launch|resume|start|escalate|trigger|cause|face|lead to|attack|invade|strike|hit|return|break out))\b/i],
    ['development', 'background', /\b(?:(?:documentary|exhibition|exhibit|retrospective) (?:on|about|documents|recalls|revisits|explores|depicts)|(?:publish|release|share)(?:s|es)? (?:photographs?|photos?) of|history of)\b/i],
    ['development', 'review', /\b(?:(?:review(?:s|ed|ing)?|consider(?:s|ed|ing)?|weigh(?:s|ed|ing)?|mull(?:s|ed|ing)?|discuss(?:es|ed|ing)?|ponder(?:s|ed|ing)?|deliberat(?:es?|ed|ing)|evaluat(?:es?|ed|ing)|explor(?:es?|ed|ing)|assess(?:es|ed|ing)?|debating|debate(?:s|d)?)\s+(?:whether\s+to\s+|(?:possible|potential|new|fresh|further|additional|limited|targeted|retaliatory|joint|military)\s+|options\s+(?:for|to)\s+){0,3}(?:launch(?:ing)?\s+|conduct(?:ing)?\s+|carry(?:ing)?\s+out\s+)?|options\s+for\s+(?:(?:possible|potential|new|fresh|further|additional|limited|targeted|retaliatory|joint|military)\s+){0,2})(?:military\s+(?:action|intervention|operation|options?|strikes?|force)|(?:strike|air\s?strike|attack)\s+options?|air\s?strikes?|missile\s+strikes?|drone\s+strikes?|strikes?(?:\s+(?:on|in|against))?|attacks?(?:\s+(?:on|in|against))?|invasion|bombings?|raids?)\b/i],
    ['development', 'warning', /\b(?:warns?|warned|warning) (?:of|about|that|against)\b/i],
    ['development', 'resolution', /\b(?:fighting ends|floodwaters recede|evacuation orders? lifted|(?:water supply|aid deliveries|power) restored|ceasefire takes effect)\b/i],
    ['development', 'escalation', /\b(?:intensif(?:y|ies|ied)|escalates?|escalation|worsens?|surge in)\b/i],
    ['development', 'continuation', /\b(?:continues?|ongoing|persists?|still under way)\b/i],
    ['development', 'initiation', /\b(?:starts?|begins?|began|erupts?|launch(?:es|ed)?|reignit(?:es?|ed)|enacts?|adopts?|declares?)\b/i],
    ['temporality', 'imminent', /\b(?:imminent|expected within hours)\b/i],
    ['temporality', 'ongoing', /\b(?:continues?|ongoing|persists?|still under way)\b/i],
];
const impacts = [
    ['casualties', /\b(?:\d[\d,]* (?:people )?)?(?:killed|dead|deaths|injured|wounded|mass casualties)\b|\b(?:kills?|wounds?|injures?) \d[\d,]*\b/i],
    ['displacement', /\b(?:mass displacement|displaced|evacuat\w*|forced to flee|flee|fled)\b/i],
    ['infrastructure', /\b(?:damage[ds]?|destroy(?:ed|s)?|scorch(?:es|ed)?)\b[^.!?]{0,45}\b(?:homes?|buildings?|power grids?|bridges?|schools?|hospitals?|roads?|ports?)\b/i],
    ['deprivation', /\b(?:famine|starvation|shortages?|runs? out of (?:drinking )?water|aid deliveries suspended)\b/i],
];

function extractRecord(article, decision) {
    const record = { schema: 1, temporality: 'unknown', assertion: 'unknown', development: 'unknown',
        impact: 'unknown', evidence: [] };
    const relevant = decision.relevance === 'relevant';
    const title = article.title || '';
    const sources = { title, snippet: article.snippet || '', agency: article.structured?.evidence || '' };
    function cite(field, phrase, source, origin = 'rules') {
        if (typeof phrase !== 'string' || !phrase.trim()) return false;
        for (const key of source ? [source] : Object.keys(sources)) {
            const text = String(sources[key]);
            const start = text.toLowerCase().indexOf(phrase.toLowerCase());
            if (start < 0) continue;
            record.evidence.push({ field, origin, source: key, start, text: text.slice(start, start + phrase.length) });
            return true;
        }
        return false;
    }
    const agency = decision.engine === 'agency';
    const model = decision.engine === 'gemini';
    const quote = model ? article.triage.evidenceQuote : null;
    const evidence = decision.evidence?.[0];
    cite('category', quote || (agency ? evidence?.text : evidence?.matched), null, decision.engine);
    if (!agency) {
        for (const [key, value, pattern] of context) {
            if (record[key] !== 'unknown') continue;
            const m = title.match(pattern);
            if (m && cite(key, m[0], 'title')) record[key] = value;
        }
    }
    if (model && quote && record.evidence.some(e => e.field === 'category')) {
        for (const [key, value] of Object.entries(cleanEvent(article.triage.event) || {})) {
            if (key !== 'impact' && record[key] === 'unknown' && cite(key, quote, null, 'gemini')) record[key] = value;
        }
    }
    const excluded = contextOnly(record);
    if (relevant && !excluded) {
        if (record.assertion === 'unknown') record.assertion = 'reported';
        if (record.temporality === 'unknown') record.temporality = 'current';
        if (decision.category === 'Policy' && record.evidence.some(e => e.field === 'category')) {
            record.impact = 'policy';
            record.evidence.push({ ...record.evidence.find(e => e.field === 'category'), field: 'impact' });
        } else if (!['review', 'warning', 'resolution'].includes(record.development)) {
            for (const [kind, re] of impacts) {
                const m = title.match(re);
                if (m && cite('impact', m[0], 'title')) { record.impact = kind; break; }
            }
            const hint = model && cleanEvent(article.triage.event)?.impact;
            const cue = impacts.find(([kind]) => kind === hint)?.[1];
            if (record.impact === 'unknown' && cue?.test(quote) && cite('impact', quote, null, 'gemini')) {
                record.impact = hint;
            }
        }
    }
    return record;
}

function retrospectiveCue(title) {
    const match = title.match(/\b(?:one|two|three|\d+) years? (?:after|since) (?:the )?(?:protests?|riots?|uprising|earthquake|attacks?|floods?|war)\b/i);
    return match && !/\b(?:today|yesterday|fresh|new|renewed|resumes?|erupt\w*|announce\w*|arrest\w*|sentenc\w*|killed|injured|wounded|clash\w*)\b/i.test(title) ? match : null;
}

function contextOnly(event) {
    return ['denied', 'disputed'].includes(event.assertion) ||
        ['hypothetical', 'historical'].includes(event.temporality) || event.development === 'background';
}

module.exports = { retrospectiveCue, fields, extractRecord, contextOnly, cleanEvent, prompt };
