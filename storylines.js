'use strict';

// Presentation & analytical grouping layer only. Never pool evidence, coordinates or alert state.
// Works 100% keyless via grammatical clause-scoped role parsing + directed-graph topology;
// optional Gemini `s.relations` enrichment merges seamlessly when available.
const { createHash } = require('node:crypto');
const { lookupCountry, extractCountries, extractActors, NON_BELLIGERENT_ACTORS, isCivilianNationalityMention } = require('./countries-data');

const security = new Set(['Military Operations', 'Armed Conflict', 'Terrorism & Insurgency']);
const statecraft = new Set(['Geopolitical Tension', 'Diplomacy', 'Policy']);
const related = /\b(?:military|naval|warships?|invasion|missiles?|(?<!general\s|labor\s|labour\s|hunger\s|union\s)strikes?|air ?strikes?|troops?|sanctions?|counter[- ]?sanctions?|embargo|deterrence|ceasefire|peace talks|blockade|armed conflict|hostilities|border clashes|defen[cs]e pact|embass(?:y|ies)|consulates?|diplomats?|ambassadors?|envoys?|expels?|expelled|expulsion|persona non grata|diplomatic (?:ties|relations|row|rift|crisis|spat)|retaliat\w*|threatens?|threatened|asset freeze|airspace (?:ban|closed|closure)|travel (?:warning|advisory)|advises?\s+against[^.,;]{0,40}travel|security warnings?|chemical weapon|nuclear (?:weapon|facility|site)|arming|conflict)\b/i;
const unrelated = /\b(?:drug[s]?|cocaine|smuggling|trafficking|piracy|rescue drill|joint exercises?|training exercises?|fishing rights|trade (?:deal|agreement)|(?<!retaliatory\s+)tariffs?)\b/i;
const hour = 3600000;

const COORD_SEP_RE = /^(?:\s*[-/]\s*|\s*,\s*|\s+(?:and|or)\s+|,\s+(?:and|or)\s+)$/i;
const PREP_BEFORE_RE = /\b(?:in|at|near|from|amid|after|following|over|about|during|despite|for|against|to|on|by)\s+(?:the\s+)?$/i;
const DEFENSIVE_RE = /\b(?:intercept(?:s|ed|ing|ion)?|shoots?\s+down|shot\s+down|air\s+defen[cs]es?|falling\s+(?:debris|fragments|shrapnel)|suspends?\s+(?:flights?|airport\s+operations|check-in|operations)|closes?\s+(?:its\s+)?airspace|evacuat\w*|shelters?|security\s+warnings?|advises?\s+against|travel\s+(?:warning|advisory)|explosions?\s+(?:heard|rock)|sirens?|recalls?\s+(?:its\s+)?(?:un\s+)?(?:ambassador|envoy)|urg(?:es?|ed|ing)\s+(?:restraint|de-escalation|ceasefire|an?\s+alternative|[^,.;]{1,35}\s+to\s+(?:halt|stop|end|cease))|call(?:s|ed|ing)?\s+(?:for\s+(?:restraint|de-escalation|ceasefire|calm|peace)|on\s+[^,.;]{1,35}\s+to\s+(?:halt|stop|end|cease))|rais(?:es?|ed|ing)\s+(?:[a-z]+\s+){0,2}(?:concerns?|fears?|alarm)|(?:deeply|gravely)\s+concern(?:ed|ing)|becoming\s+party\s+to)\b/i;
const STRIKE_MOD_HEAD_RE = /^\s+(?:(?:joint|military|air|naval|ground|combined|retaliatory)\s+)?(?:strikes?|air\s?strikes?|attacks?|bombings?|raids?|campaign|offensive|shelling|bombardment|invasion)\b/i;
const TARGET_BOUNDARY_RE = /\b(?:amid|despite|following|ahead\s+of|prior\s+to|before|while|whereas|although|though|who\s+(?:sought|was|were|fled|lives?|lived)|for\s+(?:medical\s+)?treatment\s+in|(?:during|after)\s+(?:talks?|summit|meeting|negotiations?|warning|calls?)|rais(?:es?|ed|ing)|spark(?:s|ed|ing)?|prompt(?:s|ed|ing)?|trigger(?:s|ed|ing)?|draw(?:s|n|ing)?|fuel(?:s|ed|ing)?|stok(?:es?|ed|ing)|alarm(?:s|ed|ing)?|rattl(?:es?|ed|ing)|worr(?:y|ies|ied|ying)|concern(?:s|ed|ing)?|fear(?:s|ed|ing)?|weigh(?:s|ed|ing)?\s+on|impact(?:s|ed|ing)?|affect(?:s|ed|ing)?|condemn(?:s|ed|ing)?|denounc(?:es?|ed|ing)|urg(?:es?|ed|ing)|call(?:s|ed|ing)?\s+(?:on|for))\b|[;—–]|\.\s+/i;
const ACTIVE_KINETIC_VERB_RE = /\b(?:attack(?:s|ed)?|strikes?|struck|bomb(?:s|ed)?|pound(?:s|ed)?|shell(?:s|ed)?|invad(?:es?|ed)|raid(?:s|ed)?|target(?:s|ed|ing)?|hits?|hit|assassinat(?:es?|ed)|attempted\s+to\s+assassinate|kill(?:s|ed)?|drop(?:s|ped)?\s+(?:a\s+|the\s+|['‘’"]?[^.,;]{0,30}\s+)?bombs?\s+on|launch(?:es|ed)?\s+(?:a\s+|new\s+|retaliatory\s+|joint\s+|military\s+|(?:[a-z]+\s+){0,2}wave\s+of\s+)?(?:air\s?strikes?|strikes?|attacks?|missiles?|drones?|rockets?|campaign|offensive|bombardment)|fir(?:es?|ed)\s+(?:(?:[a-z-]+\s+){0,2})?(?:missiles?|rockets?|drones?|shells?|barrage)\s+(?:at|on|into|toward))\b/i;
const ACTIVE_COERCIVE_VERB_RE = /\b(?:impos(?:es?|ed)\s+(?:new\s+|sweeping\s+|joint\s+|coordinated\s+|retaliatory\s+)?(?:sanctions?|embargo|blockade|asset\s+freeze|tariffs?|visa\s+ban|travel\s+ban)|slap(?:s|ped)?\s+(?:new\s+|retaliatory\s+)?(?:sanctions?|tariffs?)|expel(?:s|led)?\s+(?:[A-Za-z.'-]+\s+){0,2}(?:diplomats?|ambassadors?|envoys?|officials?)|block(?:s|ed)?\s+(?:[A-Za-z.'-]+\s+){0,3}(?:embass(?:y|ies)|consulates?|diplomatic\s+mission|border|ships?|vessels?)|clos(?:es?|ed)\s+(?:[A-Za-z.'-]+\s+){0,3}(?:embass(?:y|ies)|consulates?|diplomatic\s+mission)|shuts?\s+(?:down\s+)?(?:[A-Za-z.'-]+\s+){0,3}(?:embass(?:y|ies)|consulates?)|raid(?:s|ed)?\s+(?:[A-Za-z.'-]+\s+){0,3}(?:embass(?:y|ies)|consulates?)|storm(?:s|ed)?\s+(?:[A-Za-z.'-]+\s+){0,3}(?:embass(?:y|ies)|consulates?)|seiz(?:es?|ed)\s+(?:[A-Za-z.'-]+\s+){0,3}(?:embass(?:y|ies)|consulates?|assets?|vessels?|tankers?)|sever(?:s|ed)?\s+(?:diplomatic\s+)?(?:ties|relations)|cuts?\s+diplomatic\s+(?:ties|relations)|freez(?:es?)?\s+(?:[A-Za-z.'-]+\s+){0,2}(?:assets?|diplomatic\s+ties)|sanctions?\s+(?:on|against)|retaliat(?:es?|ed)\s+(?:against|with\s+(?:sanctions?|tariffs?|embargo|expulsions?|measures?)))\b/i;
const CLAUSE_VERB_CUE = new RegExp(
    ACTIVE_KINETIC_VERB_RE.source + '|' + ACTIVE_COERCIVE_VERB_RE.source + '|' + DEFENSIVE_RE.source + '|\\b(?:responds?|retaliat\\w*|vows?)\\b',
    'i'
);

// Strip leading live-blog banners and geographic news-desk rubrics ("India news: ...")
// strictly as a leading prefix so `original.length - input.length` stays an exact suffix offset
// for callers such as scripts/claim-shadow.js.
function updateTitle(title) {
    let out = String(title || '')
        .replace(/^(?:[🎥📹🎬📺📸📷▶►]\uFE0F?\s*)+/u, '')
        .replace(/^(?:WATCH\s+LIVE|LIVE\s+VIDEO|IN\s+VIDEO|IN\s+PICTURES|WATCH|VIDEO|PHOTOS?|LISTEN|AUDIO|CLIPS?)\s*[:\-–—|]\s*(?=.{15})/i, '')
        .replace(/^[^:]{0,80}\blive(?: updates?)?\s*:\s*(?=.{15})/i, '')
        .trim();
    const desk = out.match(/^([^:]{0,60}\b(?:news|updates?|latest|briefing|roundup|digest|watch|blog)\s*:\s*)(?=.{15})/i);
    if (desk) {
        const prefix = desk[1];
        const rest = out.slice(prefix.length).trim();
        if (extractCountries(rest).some(c => !c.isMaritime) || !extractCountries(prefix).length) {
            out = rest;
        }
    }
    return out;
}

function focus(title) {
    const update = updateTitle(title);
    const lead = update.split(/\s+while\s+|;\s+|\s+as\s+(?=[^.;]{0,60}\b(?:toll|casualties|deaths|clashes)\b)/i, 1)[0];
    return /\b(?:targets?|targeted|attacks?|attacked|strikes?|airstrikes?|kills?|killed|bombs?|bombed|hits?|hit|shells?|shelled)\b/i.test(lead)
        && extractCountries(lead).some(c => !c.isMaritime) ? lead : update;
}

// Clause splitter inspired by scripts/claim-shadow.js: keeps coordinated noun subjects
// ("US and Israel attack Iran") intact while splitting independent multi-front clauses
// ("US drops bomb on Iran, Tehran targets UAE").
function splitClauses(text) {
    if (!text) return [];
    const boundary = /;\s+|,\s+(?=[A-Z])|\s+(?:and|as|after)\s+/g;
    const out = [];
    let cursor = 0;
    for (const m of text.matchAll(boundary)) {
        const left = text.slice(cursor, m.index).trim();
        const right = text.slice(m.index + m[0].length).trim();
        const rightLead = right.split(/[.;]|,\s+(?=[A-Z])/)[0];
        const bothComplete = [left, rightLead].every(part =>
            CLAUSE_VERB_CUE.test(part) && extractCountries(part).some(c => !c.isMaritime)
        );
        if (!bothComplete) continue;
        if (left) out.push(left);
        cursor = m.index + m[0].length;
    }
    const tail = text.slice(cursor).trim();
    if (tail) out.push(tail);
    return out.length ? out : [text];
}

function uniqueCodes(list) {
    return [...new Set(list.map(x => typeof x === 'string' ? x : x.code).filter(Boolean))];
}

function stripReportingFrames(clause) {
    let text = String(clause || '').trim();
    // Strip trailing speaker attribution ("..., Turkey says", "..., according to Qatar", "– media")
    // Require explicit punctuation separator so leading "Turkey says X struck Y" is never eaten from the right.
    text = text.replace(/(?:,\s*|\s+[–—-]\s+)(?:(?:says?|said|reports?|reported|claims?|claimed|confirms?|confirmed|according\s+to)\s+[^,.;]{1,55}|[^,.;]{1,55}\s+(?:says?|said|reports?|reported|claims?|claimed|confirms?|confirmed))$/i, '').trim();
    // Strip leading speaker attribution ("Turkey says Israel struck Iran") unless coreferential pronoun follows ("Iran says it struck Israel").
    // Never treat noun phrases like "United States" or "Gulf states" as the reporting verb "states"!
    const leadAttr = text.match(/^(?:according\s+to\s+[^,.;]{1,50},\s*|[^,.;:]{1,65}\b(?:says?|said|claims?|claimed|reports?|reported|confirms?|confirmed|announces?|announced|(?<!united\s|gulf\s|arab\s|member\s|baltic\s|island\s|city\s|nation\s)states?|stated|warns?|warned)\s+(?:that\s+)?)/i);
    if (leadAttr) {
        const rest = text.slice(leadAttr[0].length).trim();
        if (rest && !/^(?:it|its|they|their|he|his|she|her|we|our)\b/i.test(rest) && extractCountries(rest).some(c => !c.isMaritime)) {
            text = rest;
        }
    }
    return text;
}

function subjectChainBefore(text, mentions, verbIndex) {
    const before = mentions.filter(m => m.endIndex <= verbIndex);
    if (!before.length) return [];
    const chain = [];
    let idx = before.length - 1;
    // Skip any mention preceded immediately by a non-subject preposition ("In Qatar, Iran strikes...")
    while (idx >= 0 && PREP_BEFORE_RE.test(text.slice(0, before[idx].firstIndex))) idx--;
    if (idx < 0) return [];
    chain.unshift(before[idx]);
    for (let k = idx - 1; k >= 0; k--) {
        if (!COORD_SEP_RE.test(text.slice(before[k].endIndex, chain[0].firstIndex))) break;
        if (PREP_BEFORE_RE.test(text.slice(0, before[k].firstIndex))) break;
        chain.unshift(before[k]);
    }
    return chain;
}

function boundedAfterMentions(text, mentions, startIndex) {
    const tail = text.slice(startIndex);
    const bMatch = tail.match(TARGET_BOUNDARY_RE);
    const limit = bMatch ? startIndex + bMatch.index : text.length;
    return mentions.filter(m => m.firstIndex >= startIndex && m.endIndex <= limit);
}

function parseClause(rawClause, category, eventDev, venueCode = null) {
    const clause = stripReportingFrames(rawClause);
    const mentions = extractCountries(clause, { mentions: true })
        .filter(c => !c.isMaritime && !isCivilianNationalityMention(clause, c, { venueCode }));
    if (!mentions.length) return { initiators: [], targets: [], posture: 'unknown', domain: null, joint: false };

    const isPassiveBefore = idx => /\b(?:was|were|been|being|is|are|be|get|gets|got)\s+$/i.test(clause.slice(0, idx));
    const isNeutralReportBefore = idx => /\b(?:reports?|reported|reporting|says?|said|claims?|claimed|announces?|announced)\s+$/i.test(clause.slice(0, idx));

    // 1. Defensive / Impact / Advisory / Diplomatic-Reaction Voice
    const defMatch = clause.match(DEFENSIVE_RE);
    const preDef = defMatch ? clause.slice(0, defMatch.index) : '';
    const preDefOffense = defMatch ? preDef.match(ACTIVE_KINETIC_VERB_RE) : null;
    const hasExplicitOffenseBeforeDef = Boolean(
        preDefOffense && !isPassiveBefore(preDefOffense.index) && subjectChainBefore(preDef, mentions, preDefOffense.index).length > 0
    );
    if (defMatch && !hasExplicitOffenseBeforeDef) {
        // Never use "by" as origin (e.g. "intercepted by Saudi Arabia" is the defender, not the attacker!)
        const originRe = /\b(?:launched\s+from|fired\s+from|from)\s+(?:the\s+)?$/i;
        const attOriginRe = /^\s+(?:missiles?|drones?|rockets?|air\s?strikes?|strikes?|attacks?|shelling)\b/i;
        const initiators = uniqueCodes(mentions.filter(m => {
            const pre = clause.slice(0, m.firstIndex);
            if (originRe.test(pre) && !/\bevacuat\w*\s+[^,.;]{0,25}$/i.test(pre)) return true;
            if (m.isDemonym && attOriginRe.test(clause.slice(m.endIndex)) && /\b(?:intercept(?:s|ed|ing)?|shot\s+down|shoots?\s+down|air\s+defen[cs]es?)\b/i.test(clause)) return true;
            return false;
        }));
        const initSet = new Set(initiators);
        const targets = uniqueCodes(mentions.filter(m => !initSet.has(m.code)));
        const isKineticDefense = /\b(?:intercept|shot down|shoots down|air defen|explosions?|sirens?)\b/i.test(clause);
        const posture = (statecraft.has(category) && !isKineticDefense) ? 'diplomatic' : 'defensive';
        return { initiators, targets, posture, domain: posture === 'diplomatic' ? 'coercive' : 'kinetic', joint: false };
    }

    // 2. Active Kinetic Offensive Voice (only in security categories, never hypothetical/reviews/warnings)
    if (security.has(category) && !['review', 'warning'].includes(eventDev)) {
        // 2a. Coordinated/hyphenated strike modifier ("US-Israel strikes targeted Iran", "killed in US-Israeli strike")
        // Scope targets strictly to grammatical target positions (forward preposition/verb or backward passive patient),
        // never sweeping leading desk prefixes or downstream reaction clauses ("raise concerns for India") into targets.
        for (let i = 0; i < mentions.length; i++) {
            const chain = [mentions[i]];
            let end = mentions[i].endIndex;
            for (let j = i + 1; j < mentions.length; j++) {
                if (!COORD_SEP_RE.test(clause.slice(end, mentions[j].firstIndex))) break;
                chain.push(mentions[j]);
                end = mentions[j].endIndex;
            }
            const headMatch = clause.slice(end).match(STRIKE_MOD_HEAD_RE);
            if (headMatch) {
                const initiators = uniqueCodes(chain);
                const initSet = new Set(initiators);
                const headEnd = end + headMatch[0].length;
                const fwdTail = clause.slice(headEnd);
                const fwdAllowed = /^\s+(?:(?:on|in|into|against|across|near|over|at)\b|(?:target(?:s|ed|ing)?|hits?|hitting|strikes?|struck|kill(?:s|ed|ing)?|bomb(?:s|ed|ing)?|destroy(?:s|ed|ing)?|damag(?:es?|ed|ing)|pound(?:s|ed|ing)?|shell(?:s|ed|ing)?|rock(?:s|ed|ing)?)\b)/i.test(fwdTail);
                const fwdTargets = fwdAllowed
                    ? boundedAfterMentions(clause, mentions, headEnd).filter(m => !initSet.has(m.code))
                    : [];
                const beforeChain = clause.slice(0, chain[0].firstIndex);
                const bwdPassive = /\b(?:killed|dead|wounded|injured|struck|hit|bombed|targeted|pounded|shelled|damaged|destroyed|rocked|cut)\b[^,.;]{0,55}\b(?:in|by|from|during|after)\s+(?:an?\s+|the\s+|joint\s+|new\s+|fresh\s+|retaliatory\s+)?$/i.test(beforeChain);
                const bwdTargets = bwdPassive
                    ? mentions.filter(m => m.endIndex <= chain[0].firstIndex && !initSet.has(m.code))
                    : [];
                const targets = uniqueCodes([...fwdTargets, ...bwdTargets]);
                if (initiators.length && targets.length) {
                    return { initiators, targets, posture: 'offensive', domain: 'kinetic', joint: initiators.length >= 2 };
                }
            }
        }

        // 2b. Active or passive kinetic verb ("A and B attack C", "C fires missiles at X", "X killed by A")
        const verbMatch = clause.match(ACTIVE_KINETIC_VERB_RE);
        if (verbMatch && !isNeutralReportBefore(verbMatch.index)) {
            const before = subjectChainBefore(clause, mentions, verbMatch.index);
            const after = boundedAfterMentions(clause, mentions, verbMatch.index);
            // Only treat "by" as passive agent in Step 2b (locative "killed in Somalia" is a venue, not attacker!)
            const passiveBy = (isPassiveBefore(verbMatch.index) || /^(?:killed|struck|bombed|hit|targeted|shelled|pounded)$/i.test(verbMatch[0])) &&
                after.length && /\bby\s+(?:an?\s+|the\s+)?$/i.test(clause.slice(verbMatch.index, after[0].firstIndex));
            if (passiveBy && before.length) {
                const initiators = uniqueCodes(after);
                const initSet = new Set(initiators);
                const targets = uniqueCodes(before.filter(m => !initSet.has(m.code)));
                if (initiators.length && targets.length) {
                    return { initiators, targets, posture: 'offensive', domain: 'kinetic', joint: initiators.length >= 2 };
                }
            }
            const reducedPassiveLoc = /^(?:killed|struck|bombed|hit|targeted|shelled|pounded|wounded|injured)$/i.test(verbMatch[0]) &&
                /^\s+(?:in|at|near|across|around|during|over)\b/i.test(clause.slice(verbMatch.index + verbMatch[0].length));
            if (!isPassiveBefore(verbMatch.index) && !reducedPassiveLoc && before.length && after.length) {
                const initiators = uniqueCodes(before);
                const initSet = new Set(initiators);
                const targets = uniqueCodes(after.filter(m => !initSet.has(m.code)));
                if (initiators.length && targets.length) {
                    return { initiators, targets, posture: 'offensive', domain: 'kinetic', joint: initiators.length >= 2 };
                }
            }
        }
    }

    // 3. Active Coercive Diplomatic / Economic Voice ("X blocks Y embassy", "Y retaliates with sanctions on X")
    const coerceMatch = clause.match(ACTIVE_COERCIVE_VERB_RE);
    if (coerceMatch && !isPassiveBefore(coerceMatch.index) && !isNeutralReportBefore(coerceMatch.index)) {
        const before = subjectChainBefore(clause, mentions, coerceMatch.index);
        const after = boundedAfterMentions(clause, mentions, coerceMatch.index);
        if (before.length && after.length) {
            const initiators = uniqueCodes(before);
            const initSet = new Set(initiators);
            const targets = uniqueCodes(after.filter(m => !initSet.has(m.code)));
            if (initiators.length && targets.length) {
                return { initiators, targets, posture: 'coercive', domain: 'coercive', joint: initiators.length >= 2 };
            }
        }
    }

    // 4. Diplomatic / Statecraft posture (non-coercive or review/warning)
    if (statecraft.has(category) || ['review', 'warning'].includes(eventDev)) {
        return { initiators: [], targets: uniqueCodes(mentions), posture: 'diplomatic', domain: 'coercive', joint: false };
    }

    return { initiators: [], targets: [], posture: 'unknown', domain: null, joint: false };
}

/**
 * Extracts directed interstate roles (initiators, targets, posture, joint co-belligerents)
 * 100% keyless via grammatical clause parsing, optionally merging Gemini `s.relations`.
 */
function extractDirectedRoles(s, venueCode = null) {
    const title = focus(s.headline || '');
    const eventDev = s.event?.development || 'unknown';
    const clauses = splitClauses(title);
    const edges = [];
    const coBelligerentSets = [];
    const allInitiators = new Set();
    const allTargets = new Set();
    const postures = new Set();

    for (const clause of clauses) {
        const parsed = parseClause(clause, s.type, eventDev, venueCode);
        if (parsed.posture !== 'unknown') postures.add(parsed.posture);
        for (const u of parsed.initiators) allInitiators.add(u);
        for (const v of parsed.targets) allTargets.add(v);
        if (parsed.posture === 'offensive' || parsed.posture === 'coercive') {
            for (const u of parsed.initiators) {
                for (const v of parsed.targets) {
                    if (u !== v) edges.push({ from: u, to: v, posture: parsed.posture, domain: parsed.domain });
                }
            }
            if (parsed.joint && parsed.initiators.length >= 2 && parsed.targets.length >= 1) {
                coBelligerentSets.push({
                    belligerents: [...parsed.initiators].sort(),
                    targets: [...parsed.targets].sort(),
                    posture: parsed.posture,
                    domain: parsed.domain,
                });
            }
        } else if (parsed.posture === 'defensive' && parsed.initiators.length && parsed.targets.length) {
            // Origin of intercepted attack (e.g. "missiles launched from Iran intercepted by Saudi")
            // records aggressor -> defender without marking the defender as an offensive initiator.
            for (const u of parsed.initiators) {
                for (const v of parsed.targets) {
                    if (u !== v) edges.push({ from: u, to: v, posture: 'offensive', domain: 'kinetic', defensiveReport: true });
                }
            }
        }
    }

    // Optional Gemini enrichment merge (strictly additive; keyless path above is complete without it).
    // Supports either a single relation object or an array of per-article relations; rejects overlapping
    // initiator/target blurs and prevents non-security/review articles from forging kinetic offensive edges.
    const relList = Array.isArray(s.relations) ? s.relations : (s.relations && typeof s.relations === 'object' ? [s.relations] : []);
    const allowKinetic = security.has(s.type) && !['review', 'warning'].includes(eventDev);
    const titleCountrySet = new Set(extractCountries(title).filter(c => !c.isMaritime).map(c => c.code));
    for (const rel of relList) {
        if (!rel || typeof rel !== 'object') continue;
        const gInit = uniqueCodes((rel.initiators || []).filter(c => /^[A-Z]{2}$/.test(c)));
        const gTgt = uniqueCodes((rel.targets || []).filter(c => /^[A-Z]{2}$/.test(c)));
        // Reject multi-clause blurs where the same state appears as both initiator and target
        if (gInit.some(c => gTgt.includes(c))) continue;
        let gPosture = ['offensive', 'coercive', 'defensive', 'diplomatic', 'spillover'].includes(rel.posture)
            ? rel.posture : 'unknown';
        // Never allow a review/warning/statecraft headline to inject a kinetic offensive edge
        if (gPosture === 'offensive' && !allowKinetic) gPosture = 'diplomatic';
        if (gPosture === 'coercive' && ['review', 'warning'].includes(eventDev)) gPosture = 'diplomatic';
        if (gPosture !== 'unknown') postures.add(gPosture);
        for (const u of gInit) allInitiators.add(u);
        for (const v of gTgt) allTargets.add(v);
        if (gPosture === 'offensive' || gPosture === 'coercive') {
            const dom = gPosture === 'offensive' ? 'kinetic' : 'coercive';
            for (const u of gInit) {
                for (const v of gTgt) {
                    if (u !== v && !edges.some(e => e.from === u && e.to === v && e.posture === gPosture)) {
                        edges.push({ from: u, to: v, posture: gPosture, domain: dom });
                    }
                }
            }
            // Always ground Gemini co-belligerent sets against countries actually named in the headline
            // so unmentioned background bystanders (even on 1-country headlines) can never forge a coalition.
            const groundedInit = gInit.filter(c => titleCountrySet.has(c));
            const groundedTgt = gTgt.filter(c => titleCountrySet.has(c));
            if (groundedInit.length >= 2 && groundedTgt.length >= 1 && (gPosture === 'coercive' || allowKinetic)) {
                coBelligerentSets.push({
                    belligerents: [...groundedInit].sort(),
                    targets: [...groundedTgt].sort(),
                    posture: gPosture,
                    domain: dom,
                });
            }
        }
    }

    const posture = postures.has('offensive') ? 'offensive'
        : postures.has('coercive') ? 'coercive'
            : postures.has('defensive') ? 'defensive'
                : postures.has('diplomatic') ? 'diplomatic'
                    : postures.has('spillover') ? 'spillover'
                        : 'unknown';

    return {
        initiators: [...allInitiators].sort(),
        targets: [...allTargets].sort(),
        posture,
        edges,
        coBelligerentSets,
    };
}

function partyCodesFrom(parties) {
    const out = new Set();
    for (const name of parties || []) {
        const actor = lookupCountry(name) || lookupCountry(String(name).replace(/\s+(navy|army|government|air force|armed forces|central command|ministry of .*|defence ministry|defense ministry)$/i, ''));
        if (actor && !actor.isMaritime) out.add(actor.code);
    }
    return out;
}

function analyzeIncident(s) {
    const code = s.locationKey?.split(':')[0];
    const country = code && code !== 'OC' ? lookupCountry(code) : null;
    const venueCode = country?.code || null;
    const title = focus(s.headline || '');
    const namedAll = extractCountries(title, { mentions: true }).filter(c => !c.isMaritime);
    const sovereignNamed = namedAll.filter(c => !isCivilianNationalityMention(title, c, { venueCode }));
    const sovereignCodeSet = new Set(sovereignNamed.map(c => c.code));
    const civilianOnlyCodes = new Set(
        namedAll
            .filter(c => !sovereignCodeSet.has(c.code) && c.code !== venueCode)
            .map(c => c.code)
    );
    const codes = new Set(
        (s.participants ?? sovereignNamed.map(c => c.code))
            .filter(c => !civilianOnlyCodes.has(c))
    );
    if (country) codes.add(country.code);
    const partyHints = partyCodesFrom(s.parties);
    for (const civ of civilianOnlyCodes) partyHints.delete(civ);
    // Preserve explicit party resolution when participants weren't pre-populated (e.g. unit fixtures with `parties: ['US Navy']`)
    if (codes.size < 2 && !s.participants) {
        for (const c of partyHints) codes.add(c);
    }
    const targetMatch = title.match(/\b(?:against|off (?:the )?coast of|off|sanctions on|strikes? on|action in)\s+([A-Z][\w.-]*(?: [A-Z][\w.-]*){0,2})/i);
    const destination = targetMatch && extractCountries(targetMatch[1]).find(c => !c.isMaritime && codes.has(c.code));
    const theater = country || destination || (codes.size === 1 && lookupCountry([...codes][0]));
    s.theater = theater && (country || destination || !s.participants) ? { code: theater.code, name: theater.name } : null;

    const eligible = s.confidence !== 'authoritative'
        && !unrelated.test(s.headline || title)
        && (security.has(s.type) || (statecraft.has(s.type) && related.test(title)));

    const rawActors = extractActors(s.participants ? title : [title, ...(s.parties || [])].join(' '));
    const nonStateActors = rawActors.filter(a => !NON_BELLIGERENT_ACTORS.has(a));
    const roles = eligible ? extractDirectedRoles(s, venueCode) : { initiators: [], targets: [], posture: 'unknown', edges: [], coBelligerentSets: [] };
    // Include optional Gemini relation country codes into active set only when valid & non-overlapping
    const relEntries = Array.isArray(s.relations) ? s.relations : (s.relations && typeof s.relations === 'object' ? [s.relations] : []);
    for (const rel of relEntries) {
        if (!rel || typeof rel !== 'object') continue;
        const rInit = (rel.initiators || []).filter(c => /^[A-Z]{2}$/.test(c) && lookupCountry(c));
        const rTgt = (rel.targets || []).filter(c => /^[A-Z]{2}$/.test(c) && lookupCountry(c));
        if (rInit.some(c => rTgt.includes(c))) continue;
        if (codes.size === 0) {
            for (const c of [...rInit, ...rTgt]) codes.add(c);
        }
    }

    return {
        s,
        title,
        eligible,
        codes: [...codes].sort(),
        partyHints,
        theater,
        nonStateActors,
        roles,
    };
}

function signature(s) {
    if (s.type !== 'Armed Conflict') return null;
    const title = focus(s.headline || '');
    const actors = extractActors(title);
    const action = title.match(/\b(chief of staff|military commander|senior commander|political leader)\b/i);
    if (actors.length !== 1 || !action || !/\b(?:kills?|killed|targeted|targets?|assassinated)\b/i.test(title)) return null;
    return actors[0] + '/' + (/political/i.test(action[0]) ? 'political' : 'military');
}

function canonicalLabel(codes) {
    const sorted = [...new Set(codes)].sort();
    const names = sorted.map(c => lookupCountry(c)?.name);
    return names.every(Boolean) ? names.join(' · ') : null;
}

function weight(s, now) {
    const age = Math.max(0, Date.parse(now) - Date.parse(s.newestEvidenceAt || now)) / hour;
    const confidence = s.evidenceState === 'confirmed' ? 1.4 : 1;
    const action = s.type === 'Armed Conflict' ? 1.35 : security.has(s.type) ? 1.15 : 1;
    return (s.score || 0) * confidence * action * Math.pow(0.5, age / 12);
}

function attachStorylines(items, previous, now) {
    const prior = new Map();
    for (const old of previous) {
        const story = old.storyline;
        if (!story || !old.lastChecked) continue;
        const gap = Date.parse(now) - Date.parse(old.lastChecked);
        if (!(gap >= 0 && gap <= 48 * hour)) continue;
        if (!prior.has(story.key) || prior.get(story.key).lastChecked < old.lastChecked) prior.set(story.key, old);
    }

    const analyses = items.map(analyzeIncident);
    const signatures = items.map(signature);

    // ── Pass 1: Build Active Directed Edge Graph & Joint Co-Belligerent Components ──
    const activeEdges = [];
    const hostilePair = new Set();
    const jointSets = [];

    for (const a of analyses) {
        if (!a.eligible) continue;
        for (const e of a.roles.edges) {
            activeEdges.push(e);
            hostilePair.add(e.from + '->' + e.to);
        }
        for (const js of a.roles.coBelligerentSets) jointSets.push(js);
    }

    // Group explicitly co-belligerent joint sets by domain ('kinetic' vs 'coercive') AND shared targets
    // so two disjoint theaters sharing one member (e.g. {IL,US}->IR and {GB,US}->YE) NEVER transitively chain
    // into one mega-coalition, and diplomatic bystanders NEVER enter an active shooting coalition.
    const coalitions = [];
    const kineticCoreCountries = new Set();

    for (const domain of ['kinetic', 'coercive']) {
        const domainSets = jointSets
            .filter(js => (js.domain || (js.posture === 'offensive' ? 'kinetic' : 'coercive')) === domain)
            .map(js => ({
                belligerents: js.belligerents.filter(b => !js.belligerents.some(o => o !== b && (hostilePair.has(b + '->' + o) || hostilePair.has(o + '->' + b)))),
                targets: [...js.targets],
            }))
            .filter(js => js.belligerents.length >= 2 && js.targets.length >= 1);
        if (!domainSets.length) continue;

        // Connected components over domainSets where two sets merge ONLY if they share >= 1 target
        // AND share >= 1 belligerent without introducing mutual belligerent hostility.
        const visitedSet = new Set();
        for (let i = 0; i < domainSets.length; i++) {
            if (visitedSet.has(i)) continue;
            const bloc = new Set(domainSets[i].belligerents);
            const opponents = new Set(domainSets[i].targets.filter(t => !bloc.has(t)));
            visitedSet.add(i);
            let grew = true;
            while (grew) {
                grew = false;
                for (let j = 0; j < domainSets.length; j++) {
                    if (visitedSet.has(j)) continue;
                    const ds = domainSets[j];
                    const sharesTarget = ds.targets.some(t => opponents.has(t));
                    const sharesBelligerent = ds.belligerents.some(b => bloc.has(b));
                    const noInternalHostility = ds.belligerents.every(b =>
                        [...bloc].every(existing => !hostilePair.has(b + '->' + existing) && !hostilePair.has(existing + '->' + b))
                    );
                    if (sharesTarget && sharesBelligerent && noInternalHostility) {
                        visitedSet.add(j);
                        for (const b of ds.belligerents) bloc.add(b);
                        for (const t of ds.targets) if (!bloc.has(t)) opponents.add(t);
                        grew = true;
                    }
                }
            }
            if (bloc.size < 2 || !opponents.size) continue;
            const core = [...new Set([...bloc, ...opponents])].sort();
            if (domain === 'coercive' && core.filter(c => kineticCoreCountries.has(c)).length >= 2) continue;
            const label = canonicalLabel(core);
            if (!label) continue;
            if (domain === 'kinetic') for (const c of core) kineticCoreCountries.add(c);
            const key = 'coalition/' + core.join('/');
            if (coalitions.some(k => k.key === key)) continue;
            coalitions.push({
                key,
                label,
                countries: core,
                coreSet: new Set(core),
                belligerents: new Set([...bloc].sort()),
                opponents: new Set([...opponents].sort()),
                domain,
                kind: 'coalition',
            });
        }
    }

    // Helper: check if state X launched an offensive or coercive retaliation against any member of `coreSet`
    function retaliationEdgesAgainst(x, coreSet) {
        return activeEdges.filter(e => e.from === x && coreSet.has(e.to) && !e.defensiveReport);
    }

    function spilloverTargetedBy(x, opponentsSet) {
        return activeEdges.some(e => opponentsSet.has(e.from) && e.to === x);
    }

    // ── Pass 2: Seed Direct Coalition Members, Bilateral Fronts & Spillover Classification ──
    // Track assignments per item index: { key, label, countries, kind, memberRole, subTheater, parentStoryKey }
    const assignments = new Array(items.length).fill(null);
    const bilateralStories = new Map(); // key -> { key, label, countries, coreSet, opponents, kind, parentStoryKey }

    const registerBilateral = (pair, { kind = 'bilateral', parentStoryKey = null } = {}) => {
        const sorted = [...pair].sort();
        const key = 'security/' + sorted.join('/');
        const label = canonicalLabel(sorted);
        if (!label) return null;
        if (!bilateralStories.has(key)) {
            const opps = new Set();
            for (const e of activeEdges) {
                if (sorted.includes(e.from) && sorted.includes(e.to)) opps.add(e.to);
            }
            bilateralStories.set(key, {
                key, label, countries: sorted, coreSet: new Set(sorted),
                opponents: opps, kind, parentStoryKey,
            });
        } else if (parentStoryKey && !bilateralStories.get(key).parentStoryKey) {
            bilateralStories.get(key).kind = kind;
            bilateralStories.get(key).parentStoryKey = parentStoryKey;
        }
        return bilateralStories.get(key);
    };

    // Pass 2a: Assign 2-country incidents & exact coalition-subset incidents
    for (let i = 0; i < analyses.length; i++) {
        const a = analyses[i];
        if (!a.eligible) continue;

        // Exact subset of a coalition's core (size >= 2, e.g. [IL, IR], [IR, US], [IL, IR, US])
        if (a.codes.length >= 2) {
            const matchingCoalitions = coalitions.filter(k => a.codes.every(c => k.coreSet.has(c)));
            if (matchingCoalitions.length === 1) {
                const k = matchingCoalitions[0];
                assignments[i] = {
                    key: k.key, label: k.label, countries: k.countries,
                    kind: 'coalition', memberRole: 'core', subTheater: null, parentStoryKey: null,
                };
                continue;
            }
        }

        // Bilateral (exactly 2 sovereign states)
        if (a.codes.length === 2) {
            const [c1, c2] = a.codes;
            // Check if one state is in a coalition and the other is an external state X
            let matchedSpillover = null;
            let matchedPromotion = null;
            for (const k of coalitions) {
                const in1 = k.coreSet.has(c1), in2 = k.coreSet.has(c2);
                if (in1 === in2) continue;
                const coreCountry = in1 ? c1 : c2;
                const extCountry = in1 ? c2 : c1;
                const retEdges = retaliationEdgesAgainst(extCountry, k.coreSet);
                const struckByOpponent = k.opponents.has(coreCountry) && (
                    spilloverTargetedBy(extCountry, k.opponents) ||
                    a.roles.edges.some(e => e.from === coreCountry && e.to === extCountry) ||
                    a.roles.posture === 'defensive' || a.roles.posture === 'diplomatic'
                );
                const partyOverlap = [...a.partyHints].filter(c => k.coreSet.has(c)).length;
                const defensiveOrDiplomaticLink = (a.roles.posture === 'defensive' || a.roles.posture === 'diplomatic') &&
                    (partyOverlap >= 2 || k.opponents.has(coreCountry));

                if (retEdges.length > 0 && (k.opponents.has(coreCountry) || spilloverTargetedBy(extCountry, k.opponents) || partyOverlap >= 2)) {
                    const promoKind = retEdges.some(e => e.posture === 'offensive') ? 'counter-offensive' : 'retaliation';
                    matchedPromotion = { pair: [c1, c2], kind: promoKind, parentStoryKey: k.key };
                    break;
                }
                if (retEdges.length === 0 && (struckByOpponent || defensiveOrDiplomaticLink)) {
                    matchedSpillover = {
                        key: k.key, label: k.label, countries: k.countries, kind: 'coalition',
                        memberRole: a.roles.posture === 'diplomatic' ? 'diplomatic' : 'spillover',
                        subTheater: lookupCountry(extCountry)?.name || null,
                        parentStoryKey: null,
                    };
                    break;
                }
            }
            if (matchedSpillover) {
                assignments[i] = matchedSpillover;
            } else if (matchedPromotion) {
                const bi = registerBilateral(matchedPromotion.pair, {
                    kind: matchedPromotion.kind,
                    parentStoryKey: matchedPromotion.parentStoryKey,
                });
                if (bi) {
                    assignments[i] = {
                        key: bi.key, label: bi.label, countries: bi.countries,
                        kind: bi.kind, memberRole: 'core', subTheater: null, parentStoryKey: bi.parentStoryKey,
                    };
                }
            } else {
                const bi = registerBilateral([c1, c2]);
                if (bi) {
                    assignments[i] = {
                        key: bi.key, label: bi.label, countries: bi.countries,
                        kind: 'bilateral', memberRole: 'core', subTheater: null, parentStoryKey: null,
                    };
                }
            }
        }
    }

    const activeInterstateStories = [...coalitions, ...bilateralStories.values()];

    // ── Pass 3: Multi-Country Spillovers (size >= 3), Anchors, Core Single-Country & Actor Storylines ──
    // 3a. Preserve existing exact anchor signature (e.g. Hezbollah/military within 6h)
    const anchors = new Map();
    for (let i = 0; i < analyses.length; i++) {
        const sig = signatures[i];
        const d = assignments[i];
        if (!sig || !items[i].theater || !d || d.countries.length < 2) continue;
        if (!anchors.has(sig)) anchors.set(sig, new Map());
        const candidates = anchors.get(sig);
        if (!candidates.has(d.key)) candidates.set(d.key, { descriptor: d, times: [] });
        candidates.get(d.key).times.push(Date.parse(items[i].newestEvidenceAt));
    }

    for (let i = 0; i < analyses.length; i++) {
        if (assignments[i]) continue;
        const a = analyses[i];
        if (!a.eligible) continue;

        // 3b. 3+-country incidents spanning a core story + external spillover/diplomatic state(s)
        // Guardrail: never attach neutral multi-country roundups (posture === 'unknown', e.g. "Israel, Iran and Lebanon report strikes")
        if (a.codes.length >= 3 && a.roles.posture !== 'unknown') {
            const scored = activeInterstateStories
                .map(st => ({ st, overlap: a.codes.filter(c => st.coreSet.has(c)).length }))
                .filter(x => x.overlap >= 2)
                .sort((x, y) => y.overlap - x.overlap || (y.st.kind === 'coalition') - (x.st.kind === 'coalition'));
            if (scored.length && (scored.length === 1 || scored[0].overlap > scored[1].overlap || (scored[0].st.kind === 'coalition' && scored[1].st.kind !== 'coalition'))) {
                const st = scored[0].st;
                const ext = a.codes.filter(c => !st.coreSet.has(c));
                const retaliating = ext.filter(x => retaliationEdgesAgainst(x, st.coreSet).length > 0);
                if (retaliating.length === 1) {
                    const retEdges = retaliationEdgesAgainst(retaliating[0], st.coreSet);
                    const targetCore = retEdges[0].to;
                    const promoKind = retEdges.some(e => e.posture === 'offensive') ? 'counter-offensive' : 'retaliation';
                    const bi = registerBilateral([retaliating[0], targetCore], { kind: promoKind, parentStoryKey: st.key });
                    if (bi) {
                        assignments[i] = {
                            key: bi.key, label: bi.label, countries: bi.countries,
                            kind: bi.kind, memberRole: 'core', subTheater: null, parentStoryKey: bi.parentStoryKey,
                        };
                        continue;
                    }
                }
                const hasCoreAction = a.roles.edges.some(e => st.coreSet.has(e.from) && st.coreSet.has(e.to));
                const venueInCore = !a.theater || st.coreSet.has(a.theater.code);
                const subTheater = ext.map(c => lookupCountry(c)?.name).filter(Boolean).join(' · ') || null;
                assignments[i] = {
                    key: st.key, label: st.label, countries: st.countries, kind: st.kind,
                    memberRole: (hasCoreAction && venueInCore) ? 'core' : (a.roles.posture === 'diplomatic' ? 'diplomatic' : 'spillover'),
                    subTheater,
                    parentStoryKey: st.parentStoryKey || null,
                };
                continue;
            }
            // Defensive/warning regional spillover mentioning 3+ Gulf/neighbor states with partyHints pointing to a coalition
            if (a.roles.posture === 'defensive' || a.roles.posture === 'diplomatic') {
                const hintScored = coalitions
                    .map(k => ({ k, overlap: [...a.partyHints].filter(c => k.coreSet.has(c)).length }))
                    .filter(x => x.overlap >= 2)
                    .sort((x, y) => y.overlap - x.overlap);
                if (hintScored.length === 1 || (hintScored.length > 1 && hintScored[0].overlap > hintScored[1].overlap)) {
                    const k = hintScored[0].k;
                    const ext = a.codes.filter(c => !k.coreSet.has(c));
                    assignments[i] = {
                        key: k.key, label: k.label, countries: k.countries, kind: 'coalition',
                        memberRole: a.roles.posture === 'diplomatic' ? 'diplomatic' : 'spillover',
                        subTheater: ext.map(c => lookupCountry(c)?.name).filter(Boolean).join(' · ') || null,
                        parentStoryKey: null,
                    };
                    continue;
                }
            }
            continue;
        }

        // 3c. Role/Actor anchor match (e.g. "Hezbollah confirms chief of staff killed in Mount Lebanon")
        const anchorMatches = anchors.get(signatures[i]);
        if (a.codes.length === 1 && a.theater && a.nonStateActors.length === 1 && anchorMatches) {
            const candidates = [...anchorMatches.values()].filter(match =>
                match.descriptor.countries.includes(a.codes[0]) &&
                match.times.some(t => Math.abs(t - Date.parse(items[i].newestEvidenceAt)) <= 6 * hour));
            if (candidates.length === 1) {
                assignments[i] = { ...candidates[0].descriptor, memberRole: 'core', subTheater: null };
                continue;
            }
        }

        // 3d. Non-state armed actor storyline (e.g. Sudan · RSF, Chad · Boko Haram, Yemen · Houthis)
        // Kept strictly separate from interstate wars unless matched by an explicit anchor above.
        if (a.codes.length === 1 && a.theater && a.nonStateActors.length === 1) {
            const actor = a.nonStateActors[0];
            assignments[i] = {
                key: 'actor/' + a.theater.code + '/' + actor,
                label: a.theater.name + ' · ' + actor,
                countries: [a.theater.code],
                kind: 'actor',
                memberRole: 'core',
                subTheater: null,
                parentStoryKey: null,
            };
            continue;
        }

        // 3e. Unambiguous single-country / unpinned attachment to an active coalition (zero non-state insurgent)
        if (a.codes.length <= 1 && a.nonStateActors.length === 0 && coalitions.length) {
            const c = a.codes[0] || a.theater?.code || null;
            // First: check explicit partyHints overlap against active coalitions (e.g., Baghdad PMF / Tel Aviv / IRGC / UK call)
            const hintMatches = coalitions
                .map(k => ({ k, overlap: [...a.partyHints].filter(code => k.coreSet.has(code)).length }))
                .filter(x => x.overlap >= 2)
                .sort((x, y) => y.overlap - x.overlap);
            if (hintMatches.length === 1 || (hintMatches.length > 1 && hintMatches[0].overlap > hintMatches[1].overlap)) {
                const k = hintMatches[0].k;
                const extDiplomat = (a.roles.posture === 'diplomatic' || a.s.type === 'Diplomacy')
                    ? a.roles.initiators.find(x => !k.coreSet.has(x)) : null;
                const isCore = (!c || k.coreSet.has(c)) && !extDiplomat;
                const subCode = extDiplomat || (!k.coreSet.has(c) ? c : null);
                assignments[i] = {
                    key: k.key, label: k.label, countries: k.countries, kind: 'coalition',
                    memberRole: isCore ? 'core' : (a.roles.posture === 'diplomatic' || statecraft.has(a.s.type) ? 'diplomatic' : 'spillover'),
                    subTheater: isCore ? null : (lookupCountry(subCode)?.name || null),
                    parentStoryKey: null,
                };
                continue;
            }
            // Second (100% keyless without any snippet/partyHints): if C is uniquely inside 1 active coalition
            // and is actively targeted (opponent in coalition) with no competing war in C, attach to core.
            if (c) {
                const activeInC = activeInterstateStories.filter(st => st.coreSet.has(c));
                if (activeInC.length === 1 && activeInC[0].kind === 'coalition' && activeInC[0].opponents.has(c)) {
                    const k = activeInC[0];
                    const extDiplomat = (a.roles.posture === 'diplomatic' || a.s.type === 'Diplomacy')
                        ? a.roles.initiators.find(x => !k.coreSet.has(x)) : null;
                    assignments[i] = {
                        key: k.key, label: k.label, countries: k.countries, kind: 'coalition',
                        memberRole: extDiplomat ? 'diplomatic' : 'core',
                        subTheater: extDiplomat ? (lookupCountry(extDiplomat)?.name || null) : null,
                        parentStoryKey: null,
                    };
                }
            }
        }
    }

    // ── Pass 3f: Dynamic Spillover Sub-Theater Inheritance (100% graph-driven, zero hardcoding) ──
    // If country X is ALREADY an active kinetic spillover sub-theater of uniquely 1 parent conflict P
    // (and X has no competing interstate/actor war of its own), attach single-country defensive
    // spillover impacts in X (e.g. "air defence interception debris in Dubai", sirens, airspace closures)
    // directly under P as `memberRole: 'spillover'`.
    const activeSpilloverParents = new Map(); // countryCode -> Map<storyKey, descriptor>
    const recordSpilloverParent = (extCode, parentDesc) => {
        if (!extCode || !parentDesc || !parentDesc.key) return;
        if (!activeSpilloverParents.has(extCode)) activeSpilloverParents.set(extCode, new Map());
        activeSpilloverParents.get(extCode).set(parentDesc.key, parentDesc);
    };
    const coreStoryCountries = new Set(activeInterstateStories.flatMap(st => st.countries));
    const actorStoryCountries = new Set(assignments.filter(d => d?.kind === 'actor').flatMap(d => d.countries));

    for (let j = 0; j < assignments.length; j++) {
        const d = assignments[j];
        if (!d || d.memberRole !== 'spillover') continue;
        const parentSet = new Set(d.countries || []);
        const extCodes = new Set();
        const thCode = analyses[j].theater?.code;
        if (thCode && !parentSet.has(thCode)) extCodes.add(thCode);
        if (d.subTheater) {
            for (const part of String(d.subTheater).split(/\s*·\s*/)) {
                const hit = lookupCountry(part);
                if (hit && !parentSet.has(hit.code)) extCodes.add(hit.code);
            }
        }
        for (const x of extCodes) recordSpilloverParent(x, d);
    }
    for (const k of coalitions) {
        const desc = { key: k.key, label: k.label, countries: k.countries, kind: k.kind, parentStoryKey: null };
        for (const e of activeEdges) {
            if (e.domain === 'kinetic' && k.opponents.has(e.from) && !k.coreSet.has(e.to)) {
                recordSpilloverParent(e.to, desc);
            }
        }
    }

    for (let i = 0; i < analyses.length; i++) {
        if (assignments[i]) continue;
        const a = analyses[i];
        if (!a.eligible || a.codes.length !== 1 || a.nonStateActors.length > 0) continue;
        const c = a.codes[0] || a.theater?.code || null;
        if (!c || coreStoryCountries.has(c) || actorStoryCountries.has(c)) continue;
        if (a.roles.posture !== 'defensive') continue;
        const parents = activeSpilloverParents.get(c);
        if (!parents || parents.size !== 1) continue;
        const parent = [...parents.values()][0];
        assignments[i] = {
            key: parent.key,
            label: parent.label,
            countries: parent.countries,
            kind: parent.kind,
            memberRole: 'spillover',
            subTheater: lookupCountry(c)?.name || null,
            parentStoryKey: parent.parentStoryKey || null,
        };
    }

    // ── Pass 4: Group & Compute Canonical IDs, Continuity, Lead Hysteresis & Metadata ──
    const groups = new Map();
    for (let i = 0; i < items.length; i++) {
        delete items[i].storyline;
        const d = assignments[i];
        if (!d) continue;
        if (!groups.has(d.key)) {
            groups.set(d.key, {
                key: d.key,
                label: d.label,
                countries: d.countries,
                kind: d.kind,
                parentStoryKey: d.parentStoryKey || null,
                members: [],
            });
        }
        groups.get(d.key).members.push({ s: items[i], memberRole: d.memberRole || 'core', subTheater: d.subTheater || null });
    }

    // Compute IDs first (exact key match, then 48h subset continuity when bilateral expands into coalition)
    const claimedPriorKeys = new Set();
    const groupMeta = new Map();
    // Exact key matches first
    for (const g of groups.values()) {
        if (prior.has(g.key)) claimedPriorKeys.add(g.key);
    }
    for (const g of groups.values()) {
        let last = prior.get(g.key) || null;
        if (!last && g.kind === 'coalition' && g.countries.length >= 3) {
            const subsetMatches = [...prior.entries()]
                .filter(([k, old]) => !claimedPriorKeys.has(k) &&
                    old.storyline?.countries?.length >= 2 &&
                    old.storyline.countries.every(c => g.countries.includes(c)))
                .sort((a, b) => b[1].storyline.countries.length - a[1].storyline.countries.length ||
                    Date.parse(b[1].lastChecked) - Date.parse(a[1].lastChecked));
            if (subsetMatches.length) {
                claimedPriorKeys.add(subsetMatches[0][0]);
                last = subsetMatches[0][1];
            }
        }
        const old = last?.storyline;
        const memberIds = g.members.map(m => m.s.id).sort();
        const id = old?.id || 'story-' + createHash('sha256')
            .update(JSON.stringify([g.key, memberIds, now.slice(0, 10)])).digest('hex').slice(0, 20);
        groupMeta.set(g.key, { id, last, old });
    }

    for (const g of groups.values()) {
        const { id, last, old } = groupMeta.get(g.key);
        const parentGroup = g.parentStoryKey ? groups.get(g.parentStoryKey) : null;
        const parentStoryId = parentGroup ? groupMeta.get(g.parentStoryKey).id : null;
        const parentStoryLabel = parentGroup ? parentGroup.label : null;

        // Sort members deterministically; prefer core members when selecting lead if scores are comparable
        const sortedMembers = [...g.members].sort((a, b) =>
            weight(b.s, now) - weight(a.s, now) || a.s.id.localeCompare(b.s.id)
        );
        const coreMembers = sortedMembers.filter(m => m.memberRole === 'core');
        const challengerEntry = coreMembers[0] || sortedMembers[0];
        const challenger = challengerEntry.s;
        const incumbent = sortedMembers.find(m => m.s.type === old?.type)?.s;
        let lead = challenger, pending = null;
        if (incumbent && incumbent.type !== challenger.type) {
            const persisted = old.pending === challenger.type && Date.parse(now) > Date.parse(last.lastChecked);
            if (weight(challenger, now) <= weight(incumbent, now) * 1.1) lead = incumbent;
            else if (!persisted && challenger.evidenceState !== 'confirmed') {
                lead = incumbent;
                pending = challenger.type;
            }
        }
        const switched = old && old.type !== lead.type;
        const reason = pending ? 'awaiting another scan' : lead !== challenger ? 'within change margin'
            : lead.evidenceState === 'confirmed' ? 'confirmed lead' : 'highest weighted score';

        const coreCount = g.members.filter(m => m.memberRole === 'core').length;
        const spilloverCount = g.members.length - coreCount;
        const spilloverTheaters = [...new Set(g.members.map(m => m.subTheater).filter(Boolean))].sort();

        for (const { s, memberRole, subTheater } of g.members) {
            s.storyline = {
                key: g.key,
                id,
                label: g.label,
                countries: g.countries,
                kind: g.kind,
                memberRole,
                subTheater,
                parentStoryId,
                parentStoryLabel,
                coreCount,
                spilloverCount,
                spilloverTheaters,
                leadId: lead.id,
                type: lead.type,
                pending,
                reason,
                since: old?.since || now,
                changedAt: switched ? now : old?.changedAt || null,
                previousType: switched ? old.type : old?.previousType || null,
                count: g.members.length,
            };
        }
    }
    return items;
}

module.exports = { attachStorylines, updateTitle, focus, extractDirectedRoles };
