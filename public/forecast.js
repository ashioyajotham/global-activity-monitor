'use strict';

// Pure, keyless personal OSINT Forecasting & Brier Calibration Ledger.
// Shared directly between browser UI and offline Node unit tests.
const Forecast = (() => {
  const STOP = new Set((
    'will is are was were be been being have has had do does did can could would should may might ' +
    'the a an and or but if of in on at to for from with by into over under about after before ' +
    'during between through within next this that these those there here any more again further ' +
    'continue end happen occur likely what when where how soon day days week weeks hour hours ' +
    'month months year years today tomorrow tonight january february march april may june july ' +
    'august september october november december'
  ).split(' '));

  function text(value, max = 1200) {
    if (typeof value !== 'string' || !value.trim() || value.length > max) {
      throw Error(`Enter a value up to ${max} characters.`);
    }
    return value.trim();
  }

  function optionalText(value, max = 1200) {
    if (value == null) return '';
    const trimmed = String(value).trim();
    if (trimmed.length > max) throw Error(`Keep notes under ${max} characters.`);
    return trimmed;
  }

  function stamp(value) {
    const ms = Date.parse(value);
    if (!Number.isFinite(ms)) throw Error('Choose a valid date and time.');
    return new Date(ms).toISOString();
  }

  function validProbability(value) {
    if (value === null || value === undefined || value === '') {
      throw Error('Probability must be between 0% and 100%.');
    }
    const p = Number(value);
    if (!Number.isFinite(p) || p < 0 || p > 1) {
      throw Error('Probability must be between 0% and 100%.');
    }
    return Number(p.toFixed(4));
  }

  function words(value) {
    return ' ' + String(value || '')
      .replace(/(?<!south |north |central |latin )\bamerica(?:n)?\b/gi, 'United States')
      .replace(/\bU\.?S\.?(?:A\b)?(?=\W|$)/g, 'United States')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim() + ' ';
  }

  function parseKeywords(input) {
    const raw = Array.isArray(input) ? input : String(input || '').split(/[\n,;]+/);
    const out = [];
    const seen = new Set();
    for (const part of raw) {
      const clean = String(part || '').trim();
      if (clean.length < 2 || clean.length > 80) continue;
      const norm = words(clean).trim();
      if (norm.length < 2 || seen.has(norm)) continue;
      seen.add(norm);
      out.push(clean);
      if (out.length >= 12) break;
    }
    return out;
  }

  function topicTokens(question) {
    const normalized = words(question).replace(/\bunited states\b/g, 'usa').trim();
    if (!normalized) return [];
    return [...new Set(
      normalized.split(/\s+/).filter(t => t.length >= 3 && !STOP.has(t) && !/^\d+$/.test(t))
    )];
  }

  function stakes(probability) {
    const p = validProbability(probability);
    const round3 = v => Math.round((v + 1e-12) * 1000) / 1000;
    return {
      ifYes: round3((1 - p) ** 2),
      ifNo: round3(p ** 2),
    };
  }

  function snapshot(act, scanAt, related = []) {
    if (!act) return null;
    const story = act.storyline;
    const storyline = story ? {
      id: story.id,
      key: story.key || null,
      label: story.label,
      type: story.type,
      developments: (Array.isArray(related) ? related : [])
        .filter(a => a.storyline?.id === story.id)
        .map(a => ({
          id: a.id,
          region: a.region,
          headline: a.eventTitle || a.headline,
          category: a.type,
          verification: a.evidenceState,
          at: a.newestEvidenceAt,
          articleIds: a.articleIds || [],
        })),
    } : null;
    return {
      storyline,
      id: act.id,
      region: act.region,
      countryCode: act.theater?.code || null,
      category: act.type,
      headline: act.eventTitle || act.headline,
      scanAt: scanAt || null,
      version: act.pipelineVersion || null,
      severity: act.score != null && Number.isFinite(Number(act.score)) ? Number(act.score) : null,
      verification: act.evidenceState || null,
      sources: (act.topArticles || []).map(a => ({
        id: a.id,
        title: a.title,
        url: a.url,
        publishedAt: a.publishedAt,
      })),
    };
  }

  function create(input, now, id, sources = []) {
    const created = stamp(now);
    const deadline = stamp(input.deadline);
    if (deadline <= created) throw Error('Choose a deadline in the future.');
    const question = text(input.question, 300);
    const probability = validProbability(input.probability);
    const criteria = optionalText(input.criteria, 1200);
    const keywords = parseKeywords(input.keywords);
    const snap = input.snapshot || null;
    const watch = input.watch && input.watch.id
      ? { id: String(input.watch.id), key: input.watch.key || null, label: String(input.watch.label || input.watch.id) }
      : null;

    const record = {
      version: 2,
      id: text(id, 100),
      question,
      probability,
      created,
      deadline,
      criteria,
      keywords,
      topic: topicTokens(question),
      watch,
      snapshot: snap,
      revisions: [],
      resolution: null,
      trajectory: snap?.severity != null ? {
        startScore: snap.severity,
        peakScore: snap.severity,
        latestScore: snap.severity,
        latestAt: created,
        active: true,
      } : null,
      baseline: [],
      baselineIds: [...new Set((snap?.sources || []).map(s => s.id).filter(Boolean))],
    };

    // Freeze already-published matching headlines at T=0 so pre-existing news is excluded from future updates.
    if (Array.isArray(sources) && sources.length) {
      const priorWindow = {
        ...record,
        created: new Date(Date.parse(created) - 48 * 3600000).toISOString(),
        deadline: created,
        baselineIds: [],
        snapshot: snap ? { ...snap, sources: [] } : null,
      };
      const found = collect(priorWindow, sources, created, []).slice(0, 10);
      record.baseline = found;
      record.baselineIds = [...new Set([...record.baselineIds, ...found.map(f => f.id)])];
    }

    return record;
  }

  // Backward-compatible loader for existing v1 / legacy Ask GAM records in localStorage.
  function normalizeRecord(raw) {
    if (!raw || typeof raw !== 'object' || !raw.id || !raw.question) return null;
    const hasProb = raw.probability != null && Number.isFinite(Number(raw.probability));
    return {
      version: raw.version || 1,
      id: String(raw.id),
      question: String(raw.question),
      probability: hasProb ? Number(raw.probability) : null,
      legacyUnscored: !hasProb,
      created: raw.created,
      deadline: raw.deadline,
      criteria: typeof raw.criteria === 'string' ? raw.criteria : '',
      keywords: Array.isArray(raw.keywords) ? raw.keywords : [],
      topic: Array.isArray(raw.topic) ? raw.topic : topicTokens(raw.question),
      watch: raw.watch || null,
      snapshot: raw.snapshot || null,
      revisions: Array.isArray(raw.revisions) ? raw.revisions : [],
      resolution: raw.resolution || null,
      trajectory: raw.trajectory || (raw.snapshot?.severity != null ? {
        startScore: raw.snapshot.severity,
        peakScore: raw.snapshot.severity,
        latestScore: raw.snapshot.severity,
        latestAt: raw.created,
        active: true,
      } : null),
      baseline: Array.isArray(raw.baseline) ? raw.baseline : [],
      baselineIds: Array.isArray(raw.baselineIds)
        ? raw.baselineIds
        : [...new Set([
            ...(raw.snapshot?.sources || []).map(s => s.id),
            ...(raw.baseline || []).map(s => s.id),
          ].filter(Boolean))],
      reviewed: raw.reviewed || null,
    };
  }

  function status(record, now) {
    if (record?.resolution?.outcome) return record.resolution.outcome;
    return record.deadline <= stamp(now) ? 'due' : 'open';
  }

  function revise(record, nextProbability, note, now) {
    if (record.resolution) throw Error('This forecast is already resolved.');
    const at = stamp(now);
    const prob = validProbability(nextProbability);
    const cleanNote = optionalText(note, 400);
    // Allow assigning opening odds to a legacy unscored record cleanly
    if (record.probability == null) {
      return { ...record, probability: prob, legacyUnscored: false };
    }
    const revisions = Array.isArray(record.revisions) ? record.revisions : [];
    const lastAt = revisions.at(-1)?.at || record.created;
    if (at < lastAt) throw Error('Revision time cannot precede an earlier update.');
    return {
      ...record,
      revisions: [...revisions, { at, probability: prob, note: cleanNote }],
    };
  }

  // Golden rule: forecasting is hard — decisive real-world developments can settle Yes, No, or Void early.
  function resolve(record, outcome, note, now) {
    if (record.resolution) throw Error('This forecast is already resolved.');
    if (!['yes', 'no', 'void'].includes(outcome)) throw Error('Choose Yes, No, or Void.');
    const at = stamp(now);
    if (at < record.created) throw Error('Resolution time cannot precede creation.');
    return {
      ...record,
      resolution: {
        at,
        outcome,
        note: optionalText(note, 1200),
      },
    };
  }

  function score(record) {
    if (record?.probability == null || !Number.isFinite(Number(record.probability))) return null;
    const outcome = record.resolution?.outcome;
    if (outcome !== 'yes' && outcome !== 'no') return null;
    return Number(((Number(record.probability) - Number(outcome === 'yes')) ** 2).toFixed(6));
  }

  function latestProbability(record) {
    const rev = Array.isArray(record?.revisions) ? record.revisions.at(-1) : null;
    if (rev && Number.isFinite(Number(rev.probability))) return Number(rev.probability);
    return record?.probability != null && Number.isFinite(Number(record.probability)) ? Number(record.probability) : null;
  }

  function latestScore(record) {
    const p = latestProbability(record);
    if (p == null) return null;
    const outcome = record?.resolution?.outcome;
    if (outcome !== 'yes' && outcome !== 'no') return null;
    return Number(((p - Number(outcome === 'yes')) ** 2).toFixed(6));
  }

  // Positive = mid-window probability updates improved accuracy; negative = overreaction.
  function revisionDelta(record) {
    if (!Array.isArray(record?.revisions) || !record.revisions.length) return null;
    const opening = score(record);
    const final = latestScore(record);
    if (opening == null || final == null) return null;
    return Number((opening - final).toFixed(4));
  }

  function skillScore(meanBrier) {
    if (meanBrier == null || !Number.isFinite(Number(meanBrier))) return null;
    return Number((1 - Number(meanBrier) / 0.25).toFixed(4));
  }

  function summary(rows, now) {
    const counts = { open: 0, due: 0, yes: 0, no: 0, void: 0 };
    let total = 0;
    let n = 0;
    for (const raw of Array.isArray(rows) ? rows : []) {
      const row = normalizeRecord(raw);
      if (!row) continue;
      counts[status(row, now)]++;
      const s = score(row);
      if (s !== null) {
        total += s;
        n++;
      }
    }
    const brier = n ? Number((total / n).toFixed(4)) : null;
    return { ...counts, resolved: counts.yes + counts.no + counts.void, n, brier, skill: skillScore(brier) };
  }

  function calibration(rows) {
    const bins = [
      { label: '0–20%', min: 0, max: 0.2, total: 0, yes: 0, sumP: 0 },
      { label: '21–40%', min: 0.2, max: 0.4, total: 0, yes: 0, sumP: 0 },
      { label: '41–60%', min: 0.4, max: 0.6, total: 0, yes: 0, sumP: 0 },
      { label: '61–80%', min: 0.6, max: 0.8, total: 0, yes: 0, sumP: 0 },
      { label: '81–100%', min: 0.8, max: 1.01, total: 0, yes: 0, sumP: 0 },
    ];
    for (const raw of Array.isArray(rows) ? rows : []) {
      const r = normalizeRecord(raw);
      if (!r || score(r) === null) continue;
      const p = Number(r.probability);
      const bin = bins.find((b, idx) => (idx === 0 ? p >= b.min && p <= b.max : p > b.min && p <= b.max)) || bins[bins.length - 1];
      bin.total++;
      bin.sumP += p;
      if (r.resolution.outcome === 'yes') bin.yes++;
    }
    return bins
      .filter(b => b.total > 0)
      .map(b => ({
        label: b.label,
        total: b.total,
        yes: b.yes,
        avgPredictedPct: Math.round((b.sumP / b.total) * 100),
        actualYesPct: Math.round((b.yes / b.total) * 100),
      }));
  }

  function match(record, act) {
    if (!record || !act) return false;
    const story = act.storyline;
    if (record.watch) {
      if (record.watch.id && (record.watch.id === story?.id || record.watch.id === act.id)) return true;
      if (record.watch.key && story?.key && record.watch.key === story.key) return true;
      return false;
    }
    if (record.snapshot) {
      if (act.id && record.snapshot.id === act.id) return true;
      if (story?.id && story.id === record.snapshot.storyline?.id) return true;
      if (story?.key && record.snapshot.storyline?.key && story.key === record.snapshot.storyline.key) return true;
    }
    const sides = story?.label?.split(' · ') || [];
    if (sides.length >= 2) {
      const q = words(record.question);
      const matchedSides = sides.filter(name => name.trim() && q.includes(words(name)));
      if (matchedSides.length >= 2) return true;
    }
    return false;
  }

  function matchesKeywordsOrTopic(record, title) {
    const line = words(title).replace(/\bunited states\b/g, 'usa');
    const kws = Array.isArray(record.keywords) ? record.keywords : [];
    if (kws.length && kws.some(k => line.includes(words(k).replace(/\bunited states\b/g, 'usa')))) {
      return true;
    }
    if (record.watch || record.snapshot?.storyline?.id) return false;
    const toks = Array.isArray(record.topic) ? record.topic : topicTokens(record.question);
    if (!toks.length) return false;
    const hits = toks.filter(t => line.includes(' ' + t + ' '));
    if (toks.length === 1) return hits.length === 1 && toks[0].length >= 4 && !['war', 'strike', 'attack', 'crisis'].includes(toks[0]);
    return hits.length >= Math.max(2, Math.ceil(toks.length * 0.6));
  }

  // Only dated post-creation reports inside the forecast window qualify. Never auto-resolves.
  function collect(record, activities, now, previous = []) {
    if (!record || record.resolution) return previous;
    const createdMs = Date.parse(record.created);
    const upperMs = Math.min(Date.parse(now), Date.parse(record.deadline));
    if (!Number.isFinite(createdMs) || !Number.isFinite(upperMs)) return previous;

    const seen = new Set([
      ...(record.baselineIds || []),
      ...(record.snapshot?.sources || []).map(s => s.id),
      ...(record.baseline || []).map(s => s.id),
      ...previous.map(s => s.id),
    ].filter(Boolean));

    const additions = [];
    for (const a of Array.isArray(activities) ? activities : []) {
      const linked = match(record, a);
      for (const s of a.topArticles || []) {
        if (!s?.id || !s.title || seen.has(s.id)) continue;
        if (!linked && !matchesKeywordsOrTopic(record, s.title)) continue;
        const pubMs = Date.parse(s.publishedAt);
        if (!Number.isFinite(pubMs) || !(pubMs > createdMs && pubMs <= upperMs)) continue;
        seen.add(s.id);
        additions.push({
          id: s.id,
          title: s.title,
          url: s.url || null,
          publishedAt: s.publishedAt,
          seenAt: now,
          category: a.type || null,
          label: a.storyline?.label || a.region || 'Live Wire',
          storyId: a.storyline?.id || a.id || null,
          verification: a.evidenceState || null,
        });
      }
    }
    if (!additions.length) return previous;
    return [...previous, ...additions]
      .sort((a, b) => Date.parse(b.publishedAt || b.seenAt) - Date.parse(a.publishedAt || a.seenAt))
      .slice(0, 60);
  }

  function updateTrajectory(record, activities, now) {
    if (!record || record.resolution) return record?.trajectory || null;
    if (!record.watch && !record.snapshot) return record.trajectory || null;
    if (!Array.isArray(activities) || !activities.length) return record.trajectory || null;
    if (Date.parse(now) > Date.parse(record.deadline)) return record.trajectory || null;

    const matching = activities.filter(a => match(record, a));
    const prev = record.trajectory || null;
    if (!matching.length) {
      if (!prev || prev.active === false) return prev;
      return { ...prev, active: false, latestAt: now };
    }
    const maxScore = Math.max(...matching.map(a => Number(a.score) || 0));
    if (maxScore <= 0) return prev;
    const rounded = Number(maxScore.toFixed(1));
    if (!prev) {
      return { startScore: rounded, peakScore: rounded, latestScore: rounded, latestAt: now, active: true };
    }
    const peakScore = Math.max(prev.peakScore ?? rounded, rounded);
    if (prev.latestScore === rounded && prev.peakScore === peakScore && prev.active === true) return prev;
    return { ...prev, peakScore, latestScore: rounded, latestAt: now, active: true };
  }

  function exportBundle(rows, reportsById = {}) {
    return {
      version: 2,
      exportedAt: new Date().toISOString(),
      forecasts: (Array.isArray(rows) ? rows : [])
        .map(normalizeRecord)
        .filter(Boolean)
        .map(r => ({ ...r, reports: Array.isArray(reportsById[r.id]) ? reportsById[r.id] : [] })),
    };
  }

  function parseImportBundle(rawText) {
    let parsed;
    try { parsed = JSON.parse(String(rawText || '')); } catch { throw Error('Invalid JSON file.'); }
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.forecasts) ? parsed.forecasts : null;
    if (!list) throw Error('Unrecognized forecast export format.');
    const items = [];
    for (const entry of list) {
      const { reports, ...rest } = entry && typeof entry === 'object' ? entry : {};
      const rec = normalizeRecord(rest);
      if (!rec || !Number.isFinite(Date.parse(rec.created)) || !Number.isFinite(Date.parse(rec.deadline))) continue;
      items.push({ record: rec, reports: Array.isArray(reports) ? reports.slice(0, 60) : [] });
    }
    if (!items.length) throw Error('No valid forecasts found in file.');
    return items;
  }

  function icsEscape(text) {
    return String(text || '')
      .replace(/\\/g, '\\\\')
      .replace(/\r?\n/g, '\\n')
      .replace(/,/g, '\\,')
      .replace(/;/g, '\\;');
  }

  function icsStamp(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) throw Error('Invalid deadline timestamp.');
    return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  }

  function toIcs(record, { pageUrl = 'https://ashioyajotham.github.io/global-activity-monitor/' } = {}) {
    const r = normalizeRecord(record);
    if (!r || !r.deadline) throw Error('Valid forecast record required.');
    const startMs = Date.parse(r.deadline);
    if (!Number.isFinite(startMs)) throw Error('Invalid forecast deadline.');
    const endIso = new Date(startMs + 15 * 60000).toISOString();
    const openPct = r.probability != null ? `${Math.round(r.probability * 100)}% YES` : 'Unscored';
    const latestP = latestProbability(r);
    const oddsLine = latestP != null && r.probability != null && Math.round(latestP * 100) !== Math.round(r.probability * 100)
      ? `Odds: ${openPct} (updated to ${Math.round(latestP * 100)}% YES)`
      : `Locked odds: ${openPct}`;
    const descParts = [
      `GAM Forecast Due: ${r.question}`,
      oddsLine,
      r.criteria ? `Criteria: ${r.criteria}` : null,
      `Resolve in GAM: ${pageUrl}`,
    ].filter(Boolean);
    const uid = `${String(r.id || 'forecast').replace(/[^a-zA-Z0-9._-]/g, '')}@global-activity-monitor`;
    return [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Global Activity Monitor//Forecast Ledger//EN',
      'CALSCALE:GREGORIAN',
      'BEGIN:VEVENT',
      `UID:${uid}`,
      `DTSTAMP:${icsStamp(new Date().toISOString())}`,
      `DTSTART:${icsStamp(r.deadline)}`,
      `DTEND:${icsStamp(endIso)}`,
      `SUMMARY:${icsEscape('GAM Forecast Due: ' + r.question)}`,
      `DESCRIPTION:${icsEscape(descParts.join('\n'))}`,
      `URL:${pageUrl}`,
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'TRIGGER:-PT15M',
      `DESCRIPTION:${icsEscape('GAM Forecast due in 15m: ' + r.question)}`,
      'END:VALARM',
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ].join('\r\n');
  }

  return {
    create,
    normalizeRecord,
    stakes,
    status,
    revise,
    resolve,
    score,
    latestProbability,
    latestScore,
    revisionDelta,
    skillScore,
    summary,
    calibration,
    snapshot,
    match,
    collect,
    updateTrajectory,
    parseKeywords,
    exportBundle,
    parseImportBundle,
    toIcs,
  };
})();

if (typeof window !== 'undefined') window.Forecast = Forecast;
if (typeof module !== 'undefined') module.exports = Forecast;
