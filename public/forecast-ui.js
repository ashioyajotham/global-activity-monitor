'use strict';
(() => {
  const prefix = 'gam:forecast:v1:';
  const dialog = document.getElementById('forecastDialog');
  const body = dialog.querySelector('.fc-body');
  const message = dialog.querySelector('[role=status]');
  const now = () => new Date().toISOString();
  const date = timestamp => new Date(timestamp).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
  const read = id => JSON.parse(localStorage.getItem(prefix + id));
  const rows = () => Object.keys(localStorage).filter(k => k.startsWith(prefix)).map(k => read(k.slice(prefix.length)));
  const save = row => localStorage.setItem(prefix + row.id, JSON.stringify(row));
  const button = (action, title) => `<button type="button" class="icon-pill" data-fc="${action}">${title}</button>`;
  let context = null, storyFilter = null;
  function attempt(fn) {
    message.textContent = '';
    try { fn(); } catch (err) {
      message.textContent = err instanceof DOMException ? 'Browser storage unavailable or full. No changes saved.' : err.message;
    }
  }
  function show(html) {
    body.innerHTML = html;
    dialog.scrollTop = 0;
  }
  function sourceItem(source) {
    const title = escape(source.title);
    try {
      const url = new URL(source.url);
      if (['https:', 'http:'].includes(url.protocol))
        return `<li><a href="${escape(url.href)}" target="_blank" rel="noopener noreferrer">${title}</a></li>`;
    } catch {}
    return `<li>${title}</li>`;
  }
  let feed = [], wire = [];
  const trigger = document.getElementById('forecastBtn');
  const historyKey = id => 'gam:reports:v1:' + id;
  const reports = r => JSON.parse(localStorage.getItem(historyKey(r.id)) || '[]');
  const linked = r => !storyFilter || r.snapshot?.storyline?.id === storyFilter.id ||
    r.watch?.id === storyFilter.id || reports(r).some(s => s.storyId === storyFilter.id);
  function pending(r) {
    if (r.resolution) return false;
    const items = reports(r);
    if (!r.indicators?.length) return items.some(s => !r.reviewed || s.seenAt > r.reviewed);
    return Forecast.assessment(r,items,now()).steps.some(({ report }) => !r.reviewed || report.seenAt > r.reviewed);
  }
  window.observeForecastWire = items => {
    wire = items.map(s => ({ id: 'wire-' + s.id, region:'Live Wire', type:s.category,
      topArticles:[{ id:s.id, title:s.title, url:s.url, publishedAt:s.pubDate || s.publishedAt }] }));
    window.observeForecasts(feed);
  };
  window.observeForecasts = activities => {
    feed = activities;
    try {
      const at = now(), all = rows();
      let changed = false;
      for (const r of all) {
        if (r.resolution) continue;
        const old = reports(r);
        const next = Forecast.collect(r, r.indicators?.length ? feed.concat(wire) : feed, at, old);
        if (next !== old && next.some(item => !old.includes(item))) changed = true;
        if (next !== old) localStorage.setItem(historyKey(r.id), JSON.stringify(next));
      }
      if (changed && dialog.open && body.querySelector('.fc-stats')) {
        const scroll = dialog.scrollTop;
        log(false);
        dialog.scrollTop = scroll;
      } else if (changed && dialog.open) {
        message.textContent = 'New reports available. Reopen the forecast to review them.';
      }
      const n = all.filter(r => pending(r) || Forecast.status(r,at) === 'due').length;
      trigger.textContent = n ? 'Forecasts · ' + n : 'Forecasts';
      trigger.classList.toggle('fc-alert', n > 0);
      trigger.title = n ? 'Forecasts with new reports or a deadline to review' : 'Forecast log';
    } catch { trigger.title = 'Forecast tracking unavailable. Check browser storage.'; }
  };

  const headings = { toward:'Early signs', away:'Counterevidence', outcome:'Possible outcome', uncertain:'Check wording' };

  function fields(r = {}) {
    const examples = { toward:'AI + benchmark record', away:'AI + replication failed', outcome:'AGI + independently verified' };
    return `<details class="fc-signals" ${r.indicators?.length ? '' : 'open'}>
      <summary>Signals to follow</summary>
      <p>One headline pattern per line. Join required phrases with +. Include the subject on each line to avoid unrelated matches. These checks also search the Live Wire.</p>
      ${Object.entries(examples).map(([kind,example]) =>
        `<label>${headings[kind]}<textarea name="${kind}" rows="2" placeholder="${example}">${escape((r.indicators || [])
          .filter(i => i.kind === kind).map(i => i.label).join('\n'))}</textarea></label>`).join('')}
      <p>Changing signals rechecks retained headlines. Your original criteria and odds stay locked.</p></details>`;
  }

  function outlook(r, detailed = false) {
    const items = reports(r);
    const { label, steps, due } = Forecast.assessment(r,items,now());
    const last = steps.at(-1);
    const earlier = r.reviewed && items.filter(s => s.seenAt <= r.reviewed);
    const before = earlier && Forecast.assessment(r,earlier,r.reviewed).label;
    const shift = before && before !== label && last && last.report.seenAt > r.reviewed;
    const next = due ? 'Check what happened before the deadline. Missing coverage leaves the outcome unknown.' :
      !r.indicators?.length ? 'Add signals to distinguish early signs from the outcome.' :
      !steps.length ? 'No tracked milestone in the available headlines.' :
      'Headline matches need verification against the original criteria.';
    return `<strong>${escape(label)}</strong>
      ${shift ? `<p>At last review · ${escape(before)}</p>` : ''}
      ${last ? `<p>${headings[last.kind]} · ${escape(last.label)}</p>${detailed ? '' : `<p>${escape(last.report.title)}</p>`}` : ''}
      <p>${escape(next)}</p>
      ${detailed ? `<ol class="fc-timeline">${steps.map(({kind,label,report}) =>
        `<li><small>${escape(date(report.seenAt))} · ${headings[kind]}</small><br>${escape(label)}
        <ul>${sourceItem(report)}</ul></li>`).join('')}</ol>` : ''}`;
  }

  function guidance(r) {
    const items = reports(r);
    const original = Math.round(r.probability * 100);
    const yes = ((1-r.probability)**2).toFixed(3), no = (r.probability**2).toFixed(3);
    const question = /\binva(?:de|sion)\b/i.test(r.question);
    const strike = items.some(s => /\b(?:air)?strikes?\b|\bbombardment\b/i.test(s.title));
    return `<div class="fc-watch"><strong>${original}% Yes · if Yes ${yes} · if No ${no}</strong>
      <p>${question && strike ? 'Coverage mentions strikes. Check whether your original criteria count an air raid or require troops to enter the territory. A strike alone does not establish a ground invasion.' :
      'Check that the reported event occurred inside your forecast window. A report may describe a plan, denial or earlier event.'}</p>
      <p>Only an observed Yes can close early. After the deadline choose No if it did not happen, or Void if the outcome is unclear.</p></div>`;
  }

  function replay(r) {
    const entries = [
      { at:r.created, title:'Forecast locked · ' + Math.round(r.probability*100) + '% Yes' },
      ...(r.revisions || []).map(v => ({ at:v.at, title:Math.round(v.probability*100) + '% Yes · ' + v.reason })),
      ...reports(r).map(s => ({ at:s.seenAt, title:'Seen · ' + s.title })),
    ];
    if (r.resolution) entries.push({ at:r.resolution.at, title:'Resolved · ' + r.resolution.outcome });
    return `<details><summary>Replay by observation time</summary><ol class="fc-timeline">${entries
      .sort((a,b) => Date.parse(a.at)-Date.parse(b.at)).map(e =>
        `<li><small>${escape(date(e.at))}</small><br>${escape(e.title)}</li>`).join('')}</ol></details>`;
  }

  function timeline(r) {
    const items = reports(r);
    const revisions = r.revisions || [];
    return (items.length ? `<h4>Related reports · newest first</h4>
      <p>Check the action and event date against your criteria. A storyline match alone cannot settle the question.</p>
      <ol class="fc-timeline">${items.map(s => `<li><small>${escape(date(s.publishedAt))} · ${escape(s.label)} · ${escape(s.category)}</small>
        <ul>${sourceItem(s)}</ul></li>`).join('')}</ol>` : '') +
      (revisions.length ? '<h4>Probability history</h4>' + revisions.map(v =>
        `<p>${escape(date(v.at))} · ${Math.round(v.probability*100)}% · ${escape(v.reason)}</p>`).join('') : '');
  }

  function review(id) {
    const r = read(id);
    const items = reports(r);
    const choices = new Map(feed.map(a => [a.storyline?.id || a.id, a.storyline?.label || a.region + ' · ' + a.type]));
    if (r.watch) choices.set(r.watch.id, r.watch.label);
    show(`<h3>${escape(r.question)}</h3><p>Deadline · ${escape(date(r.deadline))}</p>
      <div class="fc-watch">${outlook(r,true)}</div>
      <h4>Original criteria</h4><p>${escape(r.criteria)}</p>
      ${items.length ? `<details><summary>All related reports · ${items.length}</summary>${timeline(r)}</details>` : '<p>No dated reports matched yet.</p>'}
      <form id="fc-watch" data-id="${escape(id)}"><label>Track a specific story or incident
      <select name="story"><option value="">Automatic matching</option>
      ${[...choices].map(([key,label]) => `<option value="${escape(key)}" ${key === r.watch?.id ? 'selected' : ''}>${escape(label)}</option>`).join('')}</select></label>
      ${fields(r)}<button class="icon-pill">Save tracking</button></form>
      <details><summary>Scoring and final outcome</summary>${guidance(r)}${button('decision-'+escape(id),'Record outcome with evidence')}</details>
      <div class="fc-row">${button('log','Back')}${button('seen-'+escape(id),'Mark reviewed')}</div>`);
    body.dataset.reviewAt = now();
  }

  function revision(id) {
    const r = read(id);
    show(`<form id="fc-revise" data-id="${escape(id)}"><h3>${escape(r.question)}</h3>
      <p>Original forecast · ${Math.round(r.probability*100)}% Yes. Only the original is scored.</p>
      <label>Updated probability (%)<input name="probability" type="number" min="0" max="100" required></label>
      <label>What changed?<textarea name="reason" maxlength="1200" required></textarea></label>
      <div class="fc-row">${button('log','Cancel')}<button class="icon-pill fc-primary">Save revision</button></div></form>`);
  }

  function describe(r) {
    const s = r.snapshot;
    const horizon = (Date.parse(r.deadline) - Date.parse(r.created)) / 3600000;
    return `<p>Logged ${escape(date(r.created))} · ${horizon >= 48 ? (horizon / 24).toFixed(1) + ' days' : horizon >= 1 ? horizon.toFixed(1) + ' hours' : Math.ceil(horizon * 60) + ' min'}</p>
      <h4>Resolution criteria</h4><p>${escape(r.criteria)}</p>
      ${s ? `<h4>Original dossier · ${escape(s.region)}</h4><p>${escape(s.category)} · ${escape(s.verification)} · ${escape(s.severity)}/10</p>
        <p>${escape(s.headline)}</p><p>${s.sources.length} sources at capture</p><ul>${s.sources.map(sourceItem).join('')}</ul>` : ''}
      ${s?.storyline ? `<h4>Story at capture · ${escape(s.storyline.label)}</h4><ul>${s.storyline.developments.map(d => `<li>${escape(d.category)} · ${escape(d.headline)}</li>`).join('')}</ul>` : ''}
      ${timeline(r)}${replay(r)}
      ${r.resolution ? `<h4>Decision · ${escape(date(r.resolution.at))}</h4><p>${escape(r.resolution.evidence)}</p>` : ''}`;
  }
  function card(r, at) {
    const state = Forecast.status(r, at), score = Forecast.score(r);
    return `<article class="fc-card">
      <div class="fc-row"><b>${Math.round(r.probability * 100)}% YES</b>
      <span class="fc-state ${state === 'due' ? 'audit-diff' : ''}">${escape(state)}${score == null ? '' : ' · Brier ' + score.toFixed(3)}</span></div>
      <h3>${escape(r.question)}</h3><div class="fc-row"><span>Deadline · ${escape(date(r.deadline))}</span>
      </div>
      ${r.revisions?.length ? `<p>Latest estimate · ${Math.round(r.revisions.at(-1).probability*100)}% Yes</p>` : ''}
      ${r.resolution ? '' : `<div class="fc-watch">${outlook(r)}
        ${pending(r) ? '<small>New reports since last review</small>' : ''}
        <p>${escape(r.watch?.label || r.snapshot?.storyline?.label || 'Automatic matching')} · ${reports(r).length} related reports</p>
        ${reports(r).length && !r.indicators?.length ? `<p>${escape(reports(r)[0].title)}</p>` : ''}
        <div class="fc-row">${button('review-'+escape(r.id),'Evidence & tracking')}${state === 'open' ? button('revise-'+escape(r.id),'Revise estimate') : ''}</div></div>`}
      <details><summary>Criteria and evidence</summary>${describe(r)}</details></article>`;
  }
  function log(scan = true) {
    if (scan) window.observeForecasts(feed);
    const all = rows().filter(linked), at = now(), stats = Forecast.summary(all, at);
    const order = { due: 0, open: 1, yes: 2, no: 2, void: 2 };
    all.sort((a,b) => order[Forecast.status(a,at)] - order[Forecast.status(b,at)] || a.deadline.localeCompare(b.deadline));
    show(`${storyFilter ? `<div class="fc-row"><b>${escape(storyFilter.label)}</b>${button('all','All forecasts')}</div>` : ''}<div class="fc-stats">${[['Open',stats.open],['Due',stats.due],['Scored',stats.n],['Mean Brier',stats.brier?.toFixed(3) ?? '—']]
      .map(([k,v]) => `<div>${k}<strong>${v}</strong></div>`).join('')}</div>
      <p>Watching dossiers and Live Wire while this page is open. Signals reflect headline matches. Only the original probability is scored.</p>
      ${stats.n ? `<details><summary>Calibration · ${stats.n} scored</summary>${Forecast.calibration(all).map(b =>
        `<p>${b.pct}% forecasts · ${b.yes} of ${b.total} occurred (${Math.round(100*b.yes/b.total)}%)</p>`).join('')}</details>` : ''}
      <p>Lower Brier is better. Only resolved Yes and No count. Voided · ${stats.void}</p>
      <div class="fc-row">${storyFilter ? '' : button('new','New forecast')}${all.length ? button('export','Export JSON') : ''}</div>
      ${all.map(r => card(r,at)).join('') || (storyFilter ? '<p>No linked forecasts. Create one from a dossier in this storyline.</p>' : '<p>Start from a dossier to capture its sources, or enter a standalone question.</p>')}`);
  }
  function compose() {
    show(`<form id="fc-create">
      ${context ? `<div class="fc-card"><b>${escape(context.region)} · ${escape(context.category)}</b><p>${escape(context.headline)}</p></div>` : ''}
      ${context?.storyline ? `<p>Linked to ${escape(context.storyline.label)} · ${context.storyline.developments.length} developments</p>` : ''}
      <label>Yes or no question<input name="question" required maxlength="300" placeholder="Will the government formally adopt the policy?"></label>
      <div class="fc-fields"><label>Probability of Yes (%)<input name="probability" type="number" required min="0" max="100" step="1" placeholder="0–100"></label>
      <label>Deadline · ${escape(Intl.DateTimeFormat().resolvedOptions().timeZone)}<input name="deadline" type="datetime-local" required></label></div>
      <label>Resolution criteria<textarea name="criteria" required maxlength="1200" rows="4" placeholder="Specify what counts, which sources qualify and how to handle ambiguity."></textarea></label>
      ${fields()}
      <p>Saving locks the question, probability, deadline and criteria. Your probability is independent of GAM severity.</p>
      <div class="fc-row">${button('log','Back to log')}<button class="icon-pill fc-primary">Lock forecast</button></div>
    </form>`);
  }
  function resolution(id) {
    const record = read(id);
    const early = Forecast.status(record, now()) === 'open';
    show(`<form id="fc-resolve" data-id="${escape(id)}"><h3>${escape(record.question)}</h3>
      <p>Deadline · ${escape(date(record.deadline))}</p>${describe(record)}${guidance(record)}
      <label>Outcome<select name="outcome" required><option value="">Choose outcome</option>
        <option value="yes">Yes · occurred by deadline</option>
        ${early ? '' : '<option value="no">No · did not occur by deadline</option><option value="void">Void · cannot determine</option>'}</select></label>
      <label>Evidence or reason<textarea name="evidence" required maxlength="1200" rows="3" placeholder="Cite the dated source or explain why the outcome is unresolved."></textarea></label>
      <p>${early ? 'Before the deadline you can only record an observed Yes. ' : ''}This decision is final.</p>
      <div class="fc-row">${button('log','Cancel')}<button class="icon-pill fc-primary">Save outcome</button></div></form>`);
  }
  function open(snapshot) {
    storyFilter = null;
    context = snapshot;
    dialog.showModal();
    attempt(snapshot ? compose : log);
  }
  document.getElementById('forecastBtn').onclick = () => open(null);
  dialog.querySelector('.fc-close').onclick = () => dialog.close();
  dialog.addEventListener('close', () => { body.replaceChildren(); context = null; });
  dialog.addEventListener('keydown', e => e.stopPropagation());
  body.addEventListener('click', e => attempt(() => {
    const action = e.target.closest('[data-fc]')?.dataset.fc;
    if (action === 'all') { storyFilter = null; log(); }
    if (action === 'log') log();
    if (action === 'new') { context = null; compose(); }
    if (action?.startsWith('review-')) review(action.slice(7));
    if (action?.startsWith('revise-')) revision(action.slice(7));
    if (action?.startsWith('seen-')) {
      save({ ...read(action.slice(5)), reviewed: body.dataset.reviewAt });
      log();
    }
    if (action?.startsWith('decision-')) resolution(action.slice(9));
    if (action === 'export') {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(rows().filter(linked).map(r => ({ ...r, reports: reports(r) })), null, 2)], { type: 'application/json' }));
      a.download = 'gam-forecasts.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }
  }));
  body.addEventListener('submit', e => {
    e.preventDefault();
    attempt(() => {
      const form = e.target, data = Object.fromEntries(new FormData(form));
      if (form.id === 'fc-create') {
        const id = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
        save(Forecast.create({ ...data, probability: Number(data.probability) / 100, snapshot: context }, now(), id));
      } else if (form.id === 'fc-watch') {
        const r = read(form.dataset.id);
        if (r.resolution) throw Error('Forecast already resolved.');
        save({ ...r, reviewed: null, indicators: Forecast.indicators(data), watch: data.story ? { id: data.story, label: form.elements.story.selectedOptions[0].textContent } : null });
      } else if (form.id === 'fc-revise') {
        save(Forecast.revise(read(form.dataset.id), Number(data.probability)/100, data.reason, now()));
      } else save(Forecast.resolve(read(form.dataset.id), data.outcome, data.evidence, now()));
      log();
    });
  });
  window.openStoryForecasts = story => {
    storyFilter = story;
    dialog.showModal();
    attempt(log);
  };
  window.openForecast = open;
})();
