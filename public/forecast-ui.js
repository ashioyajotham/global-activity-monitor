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
  function describe(r) {
    const s = r.snapshot;
    const horizon = (Date.parse(r.deadline) - Date.parse(r.created)) / 3600000;
    return `<p>Logged ${escape(date(r.created))} · ${horizon >= 48 ? (horizon / 24).toFixed(1) + ' days' : horizon >= 1 ? horizon.toFixed(1) + ' hours' : Math.ceil(horizon * 60) + ' min'}</p>
      <h4>Resolution criteria</h4><p>${escape(r.criteria)}</p>
      ${s ? `<h4>Original dossier · ${escape(s.region)}</h4><p>${escape(s.category)} · ${escape(s.verification)} · ${escape(s.severity)}/10</p>
        <p>${escape(s.headline)}</p><p>${s.sources.length} sources at capture</p><ul>${s.sources.map(sourceItem).join('')}</ul>` : ''}
      ${s?.storyline ? `<h4>Story at capture · ${escape(s.storyline.label)}</h4><ul>${s.storyline.developments.map(d => `<li>${escape(d.category)} · ${escape(d.headline)}</li>`).join('')}</ul>` : ''}
      ${r.resolution ? `<h4>Decision · ${escape(date(r.resolution.at))}</h4><p>${escape(r.resolution.evidence)}</p>` : ''}`;
  }
  function card(r, at) {
    const state = Forecast.status(r, at), score = Forecast.score(r);
    return `<article class="fc-card">
      <div class="fc-row"><b>${Math.round(r.probability * 100)}% YES</b>
      <span class="fc-state ${state === 'due' ? 'audit-diff' : ''}">${escape(state)}${score == null ? '' : ' · Brier ' + score.toFixed(3)}</span></div>
      <h3>${escape(r.question)}</h3><div class="fc-row"><span>Deadline · ${escape(date(r.deadline))}</span>
      ${r.resolution ? '' : button('resolve-' + escape(r.id), 'Resolve')}</div>
      <details><summary>Criteria and evidence</summary>${describe(r)}</details></article>`;
  }
  function log() {
    const all = rows().filter(r => !storyFilter || r.snapshot?.storyline?.id === storyFilter.id), at = now(), stats = Forecast.summary(all, at);
    const order = { due: 0, open: 1, yes: 2, no: 2, void: 2 };
    all.sort((a,b) => order[Forecast.status(a,at)] - order[Forecast.status(b,at)] || a.deadline.localeCompare(b.deadline));
    show(`${storyFilter ? `<div class="fc-row"><b>${escape(storyFilter.label)}</b>${button('all','All forecasts')}</div>` : ''}<div class="fc-stats">${[['Open',stats.open],['Due',stats.due],['Scored',stats.n],['Mean Brier',stats.brier?.toFixed(3) ?? '—']]
      .map(([k,v]) => `<div>${k}<strong>${v}</strong></div>`).join('')}</div>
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
      <p>Saving locks the question, probability, deadline and criteria. Your probability is independent of GAM severity.</p>
      <div class="fc-row">${button('log','Back to log')}<button class="icon-pill fc-primary">Lock forecast</button></div>
    </form>`);
  }
  function resolution(id) {
    const record = read(id);
    const early = Forecast.status(record, now()) === 'open';
    show(`<form id="fc-resolve" data-id="${escape(id)}"><h3>${escape(record.question)}</h3>
      <p>Deadline · ${escape(date(record.deadline))}</p>${describe(record)}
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
    if (action?.startsWith('resolve-')) resolution(action.slice(8));
    if (action === 'export') {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(rows().filter(r => !storyFilter || r.snapshot?.storyline?.id === storyFilter.id), null, 2)], { type: 'application/json' }));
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
