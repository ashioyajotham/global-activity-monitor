'use strict';

// Pure functions shared by the browser and offline evaluation tests.
const Forecast = (() => {
  function text(value, max = 1200) {
    if (typeof value !== 'string' || !value.trim() || value.length > max) throw Error('Enter a non-empty value within the length limit.');
    return value.trim();
  }

  function stamp(value) {
    if (!Number.isFinite(Date.parse(value))) throw Error('Choose a valid date and time.');
    return new Date(value).toISOString();
  }

  function create(input, now, id) {
    const created = stamp(now), deadline = stamp(input.deadline);
    if (deadline <= created) throw Error('Choose a deadline in the future.');
    const probability = input.probability;
    if (!Number.isFinite(probability) || probability < 0 || probability > 1) throw Error('Probability must be between 0 and 100%.');
    return { id: text(id, 100), created, deadline, probability, question: text(input.question, 300),
      criteria: text(input.criteria), snapshot: input.snapshot || null, indicators: indicators(input), resolution: null };
  }

  function resolve(record, outcome, evidence, now) {
    if (record.resolution) throw Error('This forecast is already closed.');
    const at = stamp(now);
    if (!['yes', 'no', 'void'].includes(outcome)) throw Error('Choose an outcome.');
    if (at < record.created || (at < record.deadline && outcome !== 'yes')) {
      throw Error('Only an observed Yes can close before the deadline.');
    }
    return { ...record, resolution: { at, outcome, evidence: text(evidence) } };
  }

  function score(record) {
    if (!Number.isFinite(record.probability)) return null;
    const outcome = record.resolution?.outcome;
    if (outcome !== 'yes' && outcome !== 'no') return null;
    return (record.probability - Number(outcome === 'yes')) ** 2;
  }

  function status(record, now) {
    return record.resolution?.outcome || (record.deadline <= stamp(now) ? 'due' : 'open');
  }

  function summary(rows, now) {
    const counts = { open: 0, due: 0, yes: 0, no: 0, void: 0 };
    let total = 0;
    for (const row of rows) {
      counts[status(row, now)]++;
      total += score(row) ?? 0;
    }
    const n = rows.filter(r => score(r) !== null).length;
    return { ...counts, n, brier: n ? total / n : null };
  }

  function snapshot(act, scanAt, related = []) {
    if (!act) return null;
    const story = act.storyline;
    const storyline = story ? { id: story.id, label: story.label, type: story.type,
      developments: related.filter(a => a.storyline?.id === story.id).map(a => ({
        id: a.id, region: a.region, headline: a.headline, category: a.type,
        verification: a.evidenceState, at: a.newestEvidenceAt, articleIds: a.articleIds,
      })) } : null;
    return { storyline, id: act.id, region: act.region, category: act.type, headline: act.headline,
      scanAt, version: act.pipelineVersion, severity: act.score, verification: act.evidenceState,
      event: act.event, sources: (act.topArticles || []).map(a => ({
        id: a.id, title: a.title, url: a.url, publishedAt: a.publishedAt,
      })) };
  }

  function words(value) {
    return ' ' + String(value).replace(/(?<!south |north |central |latin )\bamerica(?:n)?\b/gi, 'United States').replace(/\bU\.?S\.?(?:A\b)?(?=\W|$)/g, 'United States')
      .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' ';
  }

  // Each line is one observable milestone. All phrases joined by + must
  // occur in the same headline. Never execute user-supplied regular expressions.
  function indicators(input) {
    const rules = [];
    for (const kind of ['toward','away','outcome']) {
      for (const line of (input[kind] || '').split('\n')) {
        if (!line.trim()) continue;
        const terms = line.split('+').map(t => words(t.trim()).trim());
        if (terms.some(t => t.length < 2) || line.length > 160 || rules.length >= 18)
          throw Error('Use up to 18 lines of 160 characters. Each phrase needs at least two characters.');
        rules.push({ kind, terms, label: line.trim() });
      }
    }
    return rules;
  }

  function signals(r, title) {
    const headline = words(title);
    return (r.indicators || []).filter(rule =>
      rule.terms.every(t => headline.includes(' ' + t + ' ')));
  }

  const ambiguous = /[?]|\b(?:no|not|never|den(?:y|ies|ied)|false|disputed|unconfirmed|rumou?rs?|may|might|could|would|will|if|plans?|predicts?|expects?|aims?|claims?|reportedly|alleged|ago|anniversary|without)\b|n['’]t\b/i;

  function horizon(question, now) {
    const start = new Date(stamp(now));
    const duration = question.match(/\b(?:within|in|over) (?:the )?(?:next )?(\d+|one|two|three|seven) (hour|day|week)s?\b/i);
    if (duration) {
      const n = Number(duration[1]) || ({one:1,two:2,three:3,seven:7})[duration[1].toLowerCase()];
      if (!n || n > 3650) throw Error('Choose an explicit deadline.');
      return new Date(+start + n * ({hour:1,day:24,week:168})[duration[2].toLowerCase()] * 3600000).toISOString();
    }
    const by = question.match(/\b(?:by|before|until|through)\s+(?:the\s+)?([^?!.]+)/i);
    if (!by && /\b(?:tomorrow|tonight|next week|next month|next year|within)\b/i.test(question))
      throw Error('Choose a deadline below for this time expression.');
    if (!by) return new Date(+start + 7*86400000).toISOString();
    const before = /^before/i.test(by[0]);
    const raw = by[1].toLowerCase().trim().replace(/(\d)(?:st|nd|rd|th)\b/g,'$1').replace(/,/g,'');
    const date = raw.match(/^(\d{4})(?:-(\d{2})-(\d{2}))?$/);
    let year, month, day;
    if (date) {
      year = +date[1];
      month = date[2] ? +date[2] - 1 : before ? 0 : 11;
      day = date[3] ? +date[3] : before ? 1 : 31;
    } else {
      const parts = raw.match(/^(?:(\d{1,2}) ([a-z]+)|([a-z]+) (\d{1,2}))(?: (\d{4}))?$/);
      if (!parts) throw Error('Set the deadline below to clarify the time window.');
      year = parts[5] ? +parts[5] : null;
      const name = parts[2] || parts[3];
      month = 'january february march april may june july august september october november december'
        .split(' ').findIndex(m => m === name || m.slice(0,3) === name);
      day = +(parts[1] || parts[4]);
    }
    const end = y => {
      const d = new Date(y,month,day);
      if (d.getDate() !== day || d.getMonth() !== month || d.getFullYear() !== y) throw Error('Check the calendar date.');
      if (!before) d.setDate(day+1);
      return +d - 1;
    };
    let time = end(year ?? start.getFullYear());
    if (!year && time <= +start) time = end(start.getFullYear()+1);
    return new Date(time).toISOString();
  }

  function topic(question) {
    const stop = new Set(('will is are the an a be has have of likely what when could would can does do by in next within days day weeks hours year ' +
      'there to before after on happen for this that any more again and or with from at how soon over another further continue end ' +
      'january february march april may june july august september october november december').split(' '));
    const subject = question.replace(/\b(?:by|before|until|through|within)\s+(?:the\s+)?(?:next\s+)?(?:\d|january|february|march|april|may|june|july|august|september|october|november|december|seven|one|two|three).*/i,'');
    const normalized = words(subject).replace(/\bunited states\b/g,'usa');
    return [...new Set(normalized.trim().split(/\s+/).filter(t => t.length > 1 && !stop.has(t) && !/^\d/.test(t)))];
  }

  function relevant(r, title) {
    if (!r.topic?.length || r.watch) return false;
    const line = words(title).replace(/\bunited states\b/g,'usa');
    const hits = r.topic.filter(t => line.includes(' ' + t + ' '));
    if (/\binva(?:de|sion)\b/i.test(r.question)) {
      const names = r.topic.filter(t => !['invade','invasion','ground','launch','military','stage','start','likely'].includes(t));
      return names.length > 0 && names.every(t => hits.includes(t)) &&
        (names.length > 1 || /\b(inva(?:sion|de[sd]?)|strikes?|airstrikes?|troops)\b/i.test(title));
    }
    if (r.topic.length === 1) return hits.length > 0 && r.topic[0].length >= 3 && !['usa','war','strike','attack'].includes(r.topic[0]);
    return hits.length >= Math.max(2, Math.ceil(r.topic.length / 2));
  }

  function ask(input, now, id, sources) {
    const created = stamp(now), question = text(input.question,300);
    const deadline = stamp(input.deadline || horizon(question,created));
    if (deadline <= created) throw Error('Choose a deadline in the future.');
    const r = { id:text(id,100), question, created, deadline, topic:topic(question), mode:'ask',
      probability:null, resolution:null, snapshot:input.snapshot || null, indicators:indicators(input),
      criteria:text(input.criteria?.trim() || question) };
    // A baseline describes what was already known. It cannot fulfil a future prediction.
    const prior = { ...r, created:new Date(Date.parse(created)-48*3600000).toISOString(), deadline:created,
      snapshot:r.snapshot && { ...r.snapshot, sources:[] } };
    r.baseline = collect(prior,sources,created).slice(0,12);
    return r;
  }

  function brief(r, updates) {
    const items = [...updates,...(r.baseline || [])];
    const invasion = /\binva(?:de|sion)\b/i.test(r.question);
    const watch = invasion ? 'Look for dated reporting of entry by ground forces. A strike alone cannot establish an invasion.' :
      'Check the event date and whether the report meets the stated criteria.';
    if (!items.length) return { summary:'No matching dated coverage available. The outcome is unknown.', watch, findings:[] };
    const seen = new Set(), findings = [];
    for (const report of items) {
      const title = report.title;
      let label = 'Context';
      if (ambiguous.test(title)) label = 'Uncertain wording';
      else if (/\b(?:truce|ceasefire) (?:ends|collapses|expires)|\b(?:ends?|breaks?) (?:the )?(?:truce|ceasefire)\b/i.test(title)) label = 'Pause in doubt';
      else if (/\b(?:ceasefire|truce|withdrawal|calls? off|halted|suspended|cancelled|strikes? end)\b/i.test(title)) label = 'Possible pause';
      else if (/\b(?:renewed|resumes?|resumed|second wave|fresh strikes|another round|continues?)\b/i.test(title)) label = 'Possible continuation';
      else if (invasion && /\b(?:air ?strikes?|strikes?|bombardment|bombing)\b/i.test(title)) label = 'Strike coverage';
      else if (invasion && /\b(?:invades?|ground invasion|troops enter)\b/i.test(title)) label = 'Check for ground entry';
      if (seen.has(label)) continue;
      seen.add(label);
      findings.push({label,report});
    }
    const pause = seen.has('Possible pause'), ongoing = seen.has('Possible continuation');
    const summary = seen.has('Pause in doubt') ? 'Reports question whether the pause still holds. Look for evidence of resumed activity.' :
      seen.has('Check for ground entry') ? 'Coverage mentions ground entry. Verify who entered, where and when before drawing a conclusion.' :
      pause && ongoing ? 'Coverage mentions both continuation and a possible pause. Check the sequence of events.' :
      ongoing ? 'Coverage suggests further activity. Its duration remains unclear.' :
      pause ? 'Coverage suggests a possible pause. A lasting end is unverified.' :
      seen.has('Strike coverage') ? 'Reports describe strikes. Whether action continues or ends remains unclear.' :
      'Related reporting is available. The direction remains uncertain.';
    return {summary, watch, findings};
  }

  function assessment(r, items, at) {
    const milestones = new Map();

    // One milestone per rule. Reprints cannot accumulate weight.
    for (const report of [...items].sort((a,b) => Date.parse(a.seenAt)-Date.parse(b.seenAt))) {
      for (const rule of signals(r,report.title)) {
        const kind = ambiguous.test(report.title) ? 'uncertain' : rule.kind;
        const key = kind + '/' + rule.label;
        if (!milestones.has(key)) milestones.set(key, { kind, label:rule.label, report });
      }
    }
    const steps = [...milestones.values()];
    const has = kind => steps.some(s => s.kind === kind);
    const positive = has('toward') || has('outcome');
    let label = 'Monitoring';
    if (positive && has('away')) label = 'Mixed signals';
    else if (has('outcome')) label = 'Possible outcome reported';
    else if (positive) label = 'Early signal toward Yes';
    else if (has('away')) label = 'Counterevidence reported';
    else if (has('uncertain')) label = 'Uncertain report';
    else if (items.length) label = 'Related developments';
    const due = status(r,at) === 'due';
    if (due && !has('outcome')) label = 'Deadline passed · outcome unclear';
    if (r.resolution) label = {yes:'Occurred',no:'Did not occur',void:'Inconclusive'}[r.resolution.outcome];
    return { label, steps, due };
  }

  function match(r, act) {
    const story = act.storyline;
    if (r.watch) return r.watch.id === (story?.id || act.id);
    if ((act.id && r.snapshot?.id === act.id) || (story?.id && story.id === r.snapshot?.storyline?.id)) return true;
    const sides = story?.label?.split(' · ') || [];
    const q = words(r.question);
    return sides.length === 2 && sides.every(name => name.trim() && q.includes(words(name)));
  }

  // Only dated source reports qualify. A related story is never an outcome.
  function collect(r, activities, now, previous = []) {
    if (r.resolution) return previous;
    const seen = new Set([...(r.snapshot?.sources || []).map(s => s.id), ...(r.baseline || []).map(s => s.id),
      ...previous.map(s => s.id)]);
    const additions = [];
    for (const a of activities) {
      const related = match(r, a);
      for (const s of a.topArticles || []) {
        if (!related && !relevant(r,s.title) && !signals(r,s.title).length) continue;
        const date = Date.parse(s.publishedAt);
        if (!s.id || !s.title || seen.has(s.id) || !(date > Date.parse(r.created) &&
            date <= Math.min(Date.parse(now), Date.parse(r.deadline)))) continue;
        seen.add(s.id);
        additions.push({ id: s.id, title: s.title, url: s.url, publishedAt: s.publishedAt,
          seenAt: now, category: a.type, label: a.storyline?.label || a.region,
          storyId: a.storyline?.id || a.id, verification: a.evidenceState });
      }
    }
    if (!additions.length) return previous;
    return [...previous, ...additions].sort((a,b) => Date.parse(b.publishedAt)-Date.parse(a.publishedAt)).slice(0, 60);
  }

  function revise(r, probability, reason, now) {
    const at = stamp(now);
    const revisions = r.revisions || [];
    if (r.mode === 'ask' || status(r, at) !== 'open' || at <= (revisions.at(-1)?.at || r.created) ||
        !Number.isFinite(probability) || probability < 0 || probability > 1)
      throw Error('Revisions require an open forecast and a valid probability.');
    return { ...r, revisions: [...revisions, { at, probability, reason: text(reason) }] };
  }

  function calibration(rows) {
    const groups = new Map();
    for (const r of rows) {
      if (score(r) === null) continue;
      const pct = Math.round(r.probability * 100);
      const bin = groups.get(pct) || { pct, total: 0, yes: 0 };
      bin.total++;
      if (r.resolution.outcome === 'yes') bin.yes++;
      groups.set(pct, bin);
    }
    return [...groups.values()].sort((a,b) => a.pct - b.pct);
  }

  return { ask, brief, horizon, indicators, signals, assessment, match, collect, revise, calibration, create, resolve, score, status, summary, snapshot };
})();
if (typeof module !== 'undefined') module.exports = Forecast;
