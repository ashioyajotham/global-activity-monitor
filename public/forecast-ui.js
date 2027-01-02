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
  let feed = [], wire = [], forecastObservedOnce = false;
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
      const changedQuestions = [];
      for (const r of all) {
        if (r.resolution) continue;
        const old = reports(r);
        const next = Forecast.collect(r, r.mode === 'ask' || r.indicators?.length ? feed.concat(wire) : feed, at, old);
        if (next !== old && next.some(item => !old.includes(item))) {
          changed = true;
          changedQuestions.push(r.question);
        }
        if (next !== old) localStorage.setItem(historyKey(r.id), JSON.stringify(next));
      }
      if (changed && forecastObservedOnce) {
        window.GAMNotify?.onForecastSignal?.({ count: changedQuestions.length, question: changedQuestions[0] || '' });
      }
      if (Array.isArray(activities) && activities.length > 0) forecastObservedOnce = true;
      if (changed && dialog.open && body.querySelector('[data-forecast-log]')) {
        const scroll = dialog.scrollTop;
        log(false);
        dialog.scrollTop = scroll;
      } else if (changed && dialog.open) {
        message.textContent = 'New reports available. Reopen the forecast to review them.';
      }
      const n = all.filter(r => pending(r) || Forecast.status(r,at) === 'due').length;
      trigger.textContent = n ? 'Ask GAM · ' + n : 'Ask GAM';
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
      <p>Changing signals rechecks retained headlines. Your original criteria stay locked.</p></details>`;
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
    if (r.mode === 'ask') return '<p>Only record a Yes if supported by dated evidence. This question carries no numeric prediction.</p>';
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
      { at:r.created, title:r.mode === 'ask' ? 'Question asked' : 'Forecast locked · ' + Math.round(r.probability*100) + '% Yes' },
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
      ${analysis(r)}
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
      <div class="fc-row"><b>${r.mode === 'ask' ? 'GAM assessment' : Math.round(r.probability * 100) + '% YES · original'}</b>
      <span class="fc-state ${state === 'due' ? 'audit-diff' : ''}">${escape(state)}${score == null ? '' : ' · Brier ' + score.toFixed(3)}</span></div>
      <h3>${escape(r.question)}</h3><div class="fc-row"><span>Deadline · ${escape(date(r.deadline))}</span>
      </div>
      ${r.revisions?.length ? `<p>Latest estimate · ${Math.round(r.revisions.at(-1).probability*100)}% Yes</p>` : ''}
      ${r.resolution ? '' : `<div class="fc-watch">${r.mode === 'ask' ? `<p>${escape(Forecast.brief(r,reports(r)).summary)}</p>` : ''}${outlook(r)}
        ${pending(r) ? '<small>New reports since last review</small>' : ''}
        <p>${escape(r.watch?.label || r.snapshot?.storyline?.label || 'Automatic matching')} · ${reports(r).length} related reports</p>
        ${reports(r).length && !r.indicators?.length ? `<p>${escape(reports(r)[0].title)}</p>` : ''}
        <div class="fc-row">${button('review-'+escape(r.id),'Evidence & tracking')}${state === 'open' && r.mode !== 'ask' ? button('revise-'+escape(r.id),'Revise estimate') : ''}</div></div>`}
      <details><summary>Criteria and evidence</summary>${describe(r)}</details></article>`;
  }
  function log(scan = true) {
    if (scan) window.observeForecasts(feed);
    const all = rows().filter(linked), at = now(), stats = Forecast.summary(all, at);
    const order = { due: 0, open: 1, yes: 2, no: 2, void: 2 };
    all.sort((a,b) => order[Forecast.status(a,at)] - order[Forecast.status(b,at)] || a.deadline.localeCompare(b.deadline));
    show(`${storyFilter ? `<div class="fc-row"><b>${escape(storyFilter.label)}</b>${button('all','All forecasts')}</div>` : ''}
      <div class="fc-row">${storyFilter ? '' : button('new','Ask another question')}${all.length ? button('export','Export JSON') : ''}</div>
      <p data-forecast-log>${stats.open} open · ${stats.due} due · Watching incoming headlines while GAM is open.</p>
      ${stats.n ? `<details><summary>Original estimates · ${stats.n} scored · mean Brier ${stats.brier.toFixed(3)}</summary>
        ${Forecast.calibration(all).map(b => `<p>${b.pct}% forecasts · ${b.yes} of ${b.total} occurred</p>`).join('')}
        <p>Only original numeric predictions count. Lower Brier is better.</p></details>` : ''}

      ${all.map(r => card(r,at)).join('') || (storyFilter ? '<p>No linked forecasts. Create one from a dossier in this storyline.</p>' : '<p>Ask a question to start tracking developments.</p>')}`);
  }
  function analysis(r) {
    const updates = reports(r);
    const { summary,watch,findings } = Forecast.brief(r,updates);
    return `<div class="fc-watch"><strong>GAM assessment</strong><p>${escape(summary)}</p>
      <p>${escape(watch)}</p><small>Probability unavailable · no validated base rate</small></div>
      <h4>Evidence behind the assessment</h4>
      ${findings.map(({label,report}) => `<div class="fc-watch"><small>${escape(label)} · ${updates.includes(report) ? 'Since tracking' : 'Already reported'} · ${escape(date(report.publishedAt))}</small>
        <ul>${sourceItem(report)}</ul></div>`).join('') || '<p>No matching reports in the available feed.</p>'}
      ${r.baseline?.length ? `<details><summary>At the time of asking · ${r.baseline.length} reports</summary><ul>${r.baseline.map(sourceItem).join('')}</ul></details>` : ''}`;
  }

  function compose(input = {}) {
    draft = null;
    show(`<form id="fc-create">
      ${context ? `<div class="fc-card"><b>${escape(context.region)} · ${escape(context.category)}</b><p>${escape(context.headline)}</p></div>` : ''}
      <label>What do you want to know?<textarea name="question" rows="3" maxlength="300" required placeholder="Will the US invade Cuba by January 3?">${escape(input.question)}</textarea></label>
      <label>Deadline override · ${escape(Intl.DateTimeFormat().resolvedOptions().timeZone)}<input name="deadline" type="datetime-local" value="${escape(input.deadline)}"></label>
      <p>Include a date or a window such as “within 48 hours”. Otherwise GAM uses seven days. Check the deadline before tracking.</p>
      <details><summary>Define what counts (optional)</summary>
      <label>Outcome criteria<textarea name="criteria" maxlength="1200" rows="3">${escape(input.criteria)}</textarea></label></details>
      <div class="fc-row">${button('log','Tracked questions')}<button class="icon-pill fc-primary">Ask GAM</button></div>
    </form>`);
  }

  let draft = null;
  function preview(input) {
    const id = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
    const r = Forecast.ask({ ...input, snapshot:context },now(),id,feed.concat(wire));
    draft = { r,input };
    show(`<h3>${escape(r.question)}</h3><p>Through ${escape(date(r.deadline))} · ${escape(Intl.DateTimeFormat().resolvedOptions().timeZone)}</p>
      ${analysis(r)}
      <p>Uses headlines from the current dossiers and Live Wire. Tracking starts from this assessment and runs while GAM is open.</p>
      <div class="fc-row">${button('edit','Edit question')}<button type="button" data-fc="track" class="icon-pill fc-primary">Track this question</button></div>`);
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
    attempt(() => snapshot || !rows().length ? compose() : log());
  }
  document.getElementById('forecastBtn').onclick = () => open(null);
  dialog.querySelector('.fc-close').onclick = () => dialog.close();
  dialog.addEventListener('close', () => { body.replaceChildren(); context = null; draft = null; });
  dialog.addEventListener('keydown', e => e.stopPropagation());
  body.addEventListener('click', e => attempt(() => {
    const action = e.target.closest('[data-fc]')?.dataset.fc;
    if (action === 'edit' && draft) compose(draft.input);
    if (action === 'track' && draft) {
      if (draft.r.deadline <= now()) throw Error('The deadline passed. Edit the question.');
      const id = draft.r.id;
      save(draft.r);
      draft = null;
      window.observeForecasts(feed);
      review(id);
    }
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
        return preview(data);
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
