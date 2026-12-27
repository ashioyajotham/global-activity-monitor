'use strict';

// Offline rubric. Only the extractor reads prose. Verification, placement,
// source counts and previous scores are deliberately absent from this API.
const { casualtySeverity } = require('../pipeline');
const { replay } = require('./link-claims');
const { contextOnly } = require('../event-record');

const version = 'claim-rubric-1';
const posture = new Map([
    ['review', ['Geopolitical Tension', 2.8]],
    ['warning', ['Geopolitical Tension', 3]],
    ['threat', ['Geopolitical Tension', 3.5]],
    ['plan', ['Geopolitical Tension', 3]],
    ['accusation', ['Geopolitical Tension', 3]],
    ['sanctions', ['Geopolitical Tension', 3]],
    ['operation', ['Military Operations', 3.5]],
    ['naval', ['Military Operations', 4]],
    ['deployment', ['Military Operations', 5]],
    ['invasion', ['Armed Conflict', 8]],
    ['negotiation', ['Diplomacy', 2]],
    ['diplomacy', ['Diplomacy', 2]],
    ['policy', ['Policy', 2]],
]);

function assess(c) {
    const { action, signals: s, evidence } = c;
    const reasons = [];
    function result(category, score, reason) {
        return { version, category, score, reasons: [...reasons, reason],
            evidence: evidence.map((e,i) => ['countryMention','groupMention','venue'].includes(e.field) ? null : i)
                .filter(i => i !== null) };
    }
    const skip = reason => result(null, null, reason);
    if (contextOnly(c)) return skip('context-only');
    if (!c.candidate || !action || !evidence.some(e => e.field === 'action')) return skip('no-current-action');
    if (s.conditionalStatement) return skip('conditional-statement');
    if (s.negative) return skip('negated-event');
    if (s.historical || s.hypotheticalHeadline || s.opinion || s.opinionTitle) return skip('background');
    if (s.nonConflictIncident || s.metaphorDisaster || s.sports || s.entertainment || s.corporate)
        return skip('non-event-context');
    if (s.exercise) return skip('exercise');
    if (['review','warning','threat','plan','accusation'].includes(action)) {
        if (action === 'warning' && !s.military && !s.policy && !s.hazard) return skip('unspecified-warning');
        if (action === 'warning' && s.hazard && !s.military) return result('Disaster', 3, 'hazard-warning');
        return result(...posture.get(action), action);
    }
    if (s.conditional) return skip('conditional');
    if (s.plannedOperation) return result(...posture.get('plan'), 'planned-operation');

    let category, base;
    if (posture.has(action)) [category, base] = posture.get(action);
    else if (s.hazard || ['disaster','flood','evacuate'].includes(action)) {
        category = 'Disaster';
        base = s.extreme ? 8 : 5;
    } else if (action === 'humanitarian') {
        category = 'Humanitarian Crisis';
        base = s.extreme ? 8 : 5;
    } else if (action === 'protest') {
        category = 'Civil Unrest';
        base = s.violent ? 5 : 2;
    } else if (['attack','strike','kill','injure','car bomb','bombardment','armed clashes'].includes(action)) {
        if (s.insurgencyContext) {
            category = 'Terrorism & Insurgency';
            base = 5.5;
        } else if (s.military || s.armedStrike || c.mentions.groups.length || c.actors.length || c.mentions.role) {
            category = 'Armed Conflict';
            base = c.mentions.role && action === 'kill' ? 6.8 : 5;
        } else return skip('missing-conflict-context');
    } else return skip('unsupported-action');

    reasons.push(action);
    if (s.extreme && category === 'Armed Conflict') base = Math.max(base, 8);
    // Upper bounds are not observed counts. Never add numbers from other
    // claims or transfer projected losses to an announcement.
    if (['Armed Conflict','Terrorism & Insurgency','Civil Unrest','Disaster'].includes(category) &&
        ['killed','injured'].includes(c.outcome) && Number.isSafeInteger(c.quantity) && c.quantity > 0 &&
        evidence.some(e => e.field === 'quantity') && evidence.some(e => e.field === 'outcome')) {
        if (c.qualifier === 'up to') return result(category, base, 'upper-bound-ignored');
        const impact = casualtySeverity(c.quantity, c.outcome === 'injured');
        return result(category, Math.max(base, impact), 'reported-' + c.outcome);
    }
    return result(category, base, 'action-base');
}

function scoreCycles(cycles) {
    return replay(cycles, { assess }).map(scan => {
        const byClaim = new Map(scan.claims.map(c => [c.claimId, c]));
        for (const incident of scan.incidents) {
            const ranked = incident.claimIds.map(key => byClaim.get(key)).sort((a,b) =>
                b.assessment.score - a.assessment.score || Date.parse(b.publishedAt) - Date.parse(a.publishedAt)
                || a.claimId.localeCompare(b.claimId));
            const lead = ranked[0];
            incident.assessment = { ...lead.assessment, claimId: lead.claimId };
        }
        const byId = new Map(scan.incidents.map(i => [i.id, i]));
        for (const story of scan.stories) {
            const members = story.incidentIds.map(k => byId.get(k));
            const peak = members.sort((a,b) => b.assessment.score - a.assessment.score || a.id.localeCompare(b.id))[0];
            story.peak = { incidentId: peak.id, score: peak.assessment.score, category: peak.assessment.category };
        }
        return scan;
    });
}

if (require.main === module) {
    const cycles = JSON.parse(require('node:fs').readFileSync(process.argv[2], 'utf8'));
    console.log(JSON.stringify(scoreCycles(cycles), null, 2));
}
module.exports = { assess, scoreCycles };
