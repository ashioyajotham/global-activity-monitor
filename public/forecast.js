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

  return { create, resolve, score, status, summary, snapshot };
})();
if (typeof module !== 'undefined') module.exports = Forecast;
