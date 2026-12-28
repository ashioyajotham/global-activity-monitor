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
      criteria: text(input.criteria), snapshot: input.snapshot || null, resolution: null };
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
    const n = counts.yes + counts.no;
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
    return ' ' + String(value).replace(/\bU\.?S\.?(?:A\b)?(?=\W|$)/g, 'United States')
      .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' ';
  }

  function match(r, act) {
    const story = act.storyline;
    if (r.watch) return r.watch.id === (story?.id || act.id);
    if (r.snapshot?.id === act.id || (story?.id && story.id === r.snapshot?.storyline?.id)) return true;
    const sides = story?.label?.split(' · ') || [];
    const q = words(r.question);
    return sides.length === 2 && sides.every(name => name.trim() && q.includes(words(name)));
  }

  // Only dated source reports qualify. A related story is never an outcome.
  function collect(r, activities, now, previous = []) {
    if (r.resolution) return previous;
    const seen = new Set([...(r.snapshot?.sources || []).map(s => s.id),
      ...previous.map(s => s.id)]);
    const additions = [];
    for (const a of activities) {
      if (!match(r, a)) continue;
      for (const s of a.topArticles || []) {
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
    if (status(r, at) !== 'open' || at <= (revisions.at(-1)?.at || r.created) ||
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

  return { match, collect, revise, calibration, create, resolve, score, status, summary, snapshot };
})();
if (typeof module !== 'undefined') module.exports = Forecast;
