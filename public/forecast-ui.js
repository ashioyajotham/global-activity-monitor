'use strict';
(() => {
  const prefix = 'gam:forecast:v1:';
  const historyKey = id => 'gam:reports:v1:' + id;
  const dialog = document.getElementById('forecastDialog');
  const body = dialog.querySelector('.fc-body');
  const message = dialog.querySelector('[role=status]');
  const trigger = document.getElementById('forecastBtn');

  const now = () => new Date().toISOString();
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
  const formatDate = iso => {
    try { return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }); }
    catch { return String(iso || '—'); }
  };
  const fmt3 = v => (Math.round((Number(v) + (Number(v) < 0 ? -1e-12 : 1e-12)) * 1000) / 1000).toFixed(3);
  const countdown = (deadline, at) => {
    const ms = Date.parse(deadline) - Date.parse(at);
    if (!Number.isFinite(ms) || ms <= 0) return 'DUE';
    const hrs = Math.ceil(ms / 3600000);
    if (hrs < 48) return `${hrs}h left`;
    return `${Math.ceil(hrs / 24)}d left`;
  };
  const safeHref = raw => {
    try {
      const u = new URL(raw);
      return (u.protocol === 'https:' || u.protocol === 'http:') ? u.href : null;
    } catch { return null; }
  };

  function read(id) {
    const raw = localStorage.getItem(prefix + id);
    return raw ? Forecast.normalizeRecord(JSON.parse(raw)) : null;
  }
  function rows() {
    return Object.keys(localStorage)
      .filter(k => k.startsWith(prefix))
      .map(k => { try { return Forecast.normalizeRecord(JSON.parse(localStorage.getItem(k))); } catch { return null; } })
      .filter(Boolean);
  }
  function save(row) { localStorage.setItem(prefix + row.id, JSON.stringify(row)); }
  function remove(id) {
    localStorage.removeItem(prefix + id);
    localStorage.removeItem(historyKey(id));
  }
  function reports(r) {
    try { return JSON.parse(localStorage.getItem(historyKey(r.id)) || '[]'); } catch { return []; }
  }

  let feed = [], wire = [], context = null, storyFilter = null, pendingDeleteId = null;
  let observedOnce = false;
  const notifiedDueIds = new Set();

  function attempt(fn) {
    message.textContent = '';
    try { fn(); } catch (err) {
      message.textContent = err instanceof DOMException
        ? 'Browser storage unavailable or full. No changes saved.'
        : (err?.message || 'Action failed.');
    }
  }
  function show(html) {
    body.innerHTML = html;
    dialog.scrollTop = 0;
  }

  function linkedToStory(r) {
    if (!storyFilter) return true;
    return r.snapshot?.storyline?.id === storyFilter.id
      || (storyFilter.key && r.snapshot?.storyline?.key === storyFilter.key)
      || r.watch?.id === storyFilter.id
      || reports(r).some(s => s.storyId === storyFilter.id);
  }

  function unreadReportsCount(r) {
    if (r.resolution) return 0;
    const list = reports(r);
    if (!r.reviewed) return list.length;
    return list.filter(s => s.seenAt > r.reviewed).length;
  }

  function sourceItem(s) {
    const title = escape(s.title);
    const href = safeHref(s.url);
    const age = s.publishedAt ? `<small>${escape(formatDate(s.publishedAt))}</small> ` : '';
    return href
      ? `<li>${age}<a href="${escape(href)}" target="_blank" rel="noopener noreferrer">${title}</a></li>`
      : `<li>${age}${title}</li>`;
  }

  function updateTriggerButton(all, at) {
    const dueCount = all.filter(r => Forecast.status(r, at) === 'due').length;
    const unreadCount = all.filter(r => !r.resolution && unreadReportsCount(r) > 0).length;
    const attention = all.filter(r => Forecast.status(r, at) === 'due' || unreadReportsCount(r) > 0).length;
    if (dueCount > 0) trigger.textContent = `Forecasts · ${dueCount} due`;
    else if (unreadCount > 0) trigger.textContent = `Forecasts · ${unreadCount}`;
    else trigger.textContent = 'Forecasts';
    trigger.classList.toggle('fc-alert', attention > 0);
    trigger.title = dueCount
      ? `${dueCount} forecast(s) past deadline and ready to resolve`
      : unreadCount
        ? `${unreadCount} forecast(s) with new dated reports`
        : 'Personal OSINT Forecast & Calibration Ledger';
  }

  window.observeForecastWire = items => {
    wire = (Array.isArray(items) ? items : []).map(s => ({
      id: 'wire-' + s.id,
      region: 'Live Wire',
      type: s.category,
      topArticles: [{ id: s.id, title: s.title, url: s.url || s.link, publishedAt: s.pubDate || s.publishedAt }],
    }));
    window.observeForecasts(feed);
  };

  window.observeForecasts = activities => {
    feed = Array.isArray(activities) ? activities : [];
    try {
      const at = now(), all = rows();
      let changed = false;
      const signalEvents = [];

      for (const r of all) {
        if (r.resolution) continue;
        const old = reports(r);
        const next = Forecast.collect(r, feed.concat(wire), at, old);
        if (next !== old) {
          localStorage.setItem(historyKey(r.id), JSON.stringify(next));
          if (next.length > old.length) {
            changed = true;
            const addedCount = next.length - old.length;
            const latestNew = next[0]?.title || '';
            signalEvents.push({ reason: 'evidence', count: addedCount, question: r.question, latestHeadline: latestNew });
          }
        }
        const nextTraj = Forecast.updateTrajectory(r, feed, at);
        if (nextTraj !== r.trajectory) {
          save({ ...r, trajectory: nextTraj });
          changed = true;
        }
        if (Forecast.status(r, at) === 'due' && !notifiedDueIds.has(r.id)) {
          notifiedDueIds.add(r.id);
          if (observedOnce) signalEvents.push({ reason: 'due', count: 1, question: r.question, latestHeadline: '' });
        }
      }

      if (signalEvents.length && observedOnce) {
        const primary = signalEvents[0];
        const totalUpdates = signalEvents.reduce((sum, ev) => sum + (ev.count || 1), 0);
        window.GAMNotify?.onForecastSignal?.({
          count: totalUpdates,
          question: primary.question,
          reason: primary.reason,
          latestHeadline: primary.latestHeadline,
        });
      }
      if (feed.length > 0) observedOnce = true;

      if (changed && dialog.open && body.querySelector('[data-forecast-log]')) {
        const scroll = dialog.scrollTop;
        renderLog(false);
        dialog.scrollTop = scroll;
      }
      updateTriggerButton(rows(), at);
    } catch {
      trigger.title = 'Forecast tracking unavailable. Check browser storage.';
    }
  };

  function trajectoryChip(r) {
    const tr = r.trajectory;
    if (!tr || tr.startScore == null) return '';
    const latest = tr.latestScore != null ? tr.latestScore.toFixed(1) : tr.startScore.toFixed(1);
    const peak = tr.peakScore != null && tr.peakScore > Math.max(tr.startScore, tr.latestScore ?? 0)
      ? ` (peak ${tr.peakScore.toFixed(1)})` : '';
    const cooled = tr.active === false ? ' · cooled' : '';
    return `<span class="fc-traj">${tr.startScore.toFixed(1)} → ${latest}/10${escape(peak)}${escape(cooled)}</span>`;
  }

  function postMortemStrip(r) {
    const brier = Forecast.score(r);
    if (brier == null) return '';
    const skillPct = Math.round(Forecast.skillScore(brier) * 100);
    const skillText = skillPct >= 0 ? `+${skillPct}% vs coin flip` : `${skillPct}% vs coin flip`;
    const delta = Forecast.revisionDelta(r);
    const finalBrier = Forecast.latestScore(r);
    const revLine = delta != null
      ? `<div class="fc-rev-delta ${delta >= 0 ? 'good' : 'warn'}">Opening ${fmt3(brier)} → Final ${fmt3(finalBrier)} · ${delta >= 0 ? `Updates helped (+${fmt3(delta)})` : `Updates overreacted (${fmt3(delta)})`}</div>`
      : '';
    return `<div class="fc-postmortem">
      <div class="fc-row">
        <span>Opening Brier <strong>${fmt3(brier)}</strong></span>
        <span class="${skillPct >= 0 ? 'fc-good' : 'fc-warn'}">${escape(skillText)}</span>
      </div>
      ${revLine}
    </div>`;
  }

  function renderCard(r, at) {
    const st = Forecast.status(r, at);
    const openProb = r.probability != null ? Math.round(r.probability * 100) : null;
    const latestP = Forecast.latestProbability(r);
    const latestPct = latestP != null ? Math.round(latestP * 100) : null;
    const revised = openProb != null && latestPct != null && latestPct !== openProb;
    const reps = reports(r);
    const unread = unreadReportsCount(r);
    const brier = Forecast.score(r);
    const linkLabel = r.watch?.label || r.snapshot?.storyline?.label || r.snapshot?.region || null;

    const probBadge = openProb != null
      ? `<b>${openProb}% YES${revised ? ` <span class="fc-arrow">→ ${latestPct}%</span>` : ''}</b>`
      : `<b class="fc-muted">Legacy · Unscored</b>`;

    const statusBadge = st === 'due'
      ? `<span class="fc-badge fc-badge-due">DUE · Ready to resolve</span>`
      : st === 'open'
        ? `<span class="fc-badge">${escape(countdown(r.deadline, at))}</span>`
        : `<span class="fc-badge fc-badge-${st}">${escape(st.toUpperCase())}${brier != null ? ' · ' + brier.toFixed(3) : ''}</span>`;

    const isConfirmingDel = pendingDeleteId === r.id;
    const deleteControls = isConfirmingDel
      ? `<span class="fc-del-confirm"><span>Delete?</span><button type="button" class="mini-btn fc-danger" data-fc="del-yes-${escape(r.id)}">Confirm</button><button type="button" class="mini-btn" data-fc="del-no">Cancel</button></span>`
      : `<button type="button" class="mini-btn fc-del-btn" data-fc="del-ask-${escape(r.id)}" title="Delete forecast">Delete</button>`;

    return `<article class="fc-card fc-card-${escape(st)}">
      <div class="fc-row">
        ${probBadge}
        ${statusBadge}
      </div>
      <h3>${escape(r.question)}</h3>
      <div class="fc-meta-line">
        ${linkLabel ? `<span class="fc-link-pill">${escape(linkLabel)}</span>` : ''}
        ${trajectoryChip(r)}
        <span>Deadline · ${escape(formatDate(r.deadline))}</span>
      </div>
      ${!r.resolution && unread > 0 ? `<div class="fc-unread-note">${unread} new dated report${unread === 1 ? '' : 's'} in window</div>` : ''}
      ${r.resolution ? postMortemStrip(r) : ''}
      ${r.resolution?.note ? `<p class="fc-res-note">${escape(r.resolution.note)}</p>` : ''}
      <div class="fc-card-actions">
        <div class="fc-action-group">
          <button type="button" class="mini-btn" data-fc="evidence-${escape(r.id)}">Evidence (${reps.length})</button>
          ${!r.resolution ? `<button type="button" class="mini-btn" data-fc="revise-${escape(r.id)}">${openProb == null ? 'Set %' : 'Update %'}</button>` : ''}
          ${!r.resolution ? `<button type="button" class="mini-btn ${st === 'due' ? 'fc-primary' : ''}" data-fc="resolve-${escape(r.id)}">Resolve</button>` : ''}
          ${!r.resolution ? `<button type="button" class="mini-btn" data-fc="ics-${escape(r.id)}" title="Download offline calendar reminder (.ics) for deadline">Cal .ics</button>` : ''}
        </div>
        ${deleteControls}
      </div>
    </article>`;
  }

  function renderLog(scan = true, { keepPendingDelete = false } = {}) {
    if (!keepPendingDelete) pendingDeleteId = null;
    if (scan) window.observeForecasts(feed);
    const all = rows().filter(linkedToStory);
    const at = now();
    const stats = Forecast.summary(all, at);
    const order = { due: 0, open: 1, yes: 2, no: 2, void: 2 };
    all.sort((a, b) => {
      const oa = order[Forecast.status(a, at)], ob = order[Forecast.status(b, at)];
      if (oa !== ob) return oa - ob;
      const ua = unreadReportsCount(a) > 0 ? 0 : 1, ub = unreadReportsCount(b) > 0 ? 0 : 1;
      if (oa === 1 && ua !== ub) return ua - ub;
      return a.deadline.localeCompare(b.deadline);
    });

    const skillText = stats.skill != null
      ? `${stats.skill >= 0 ? '+' : ''}${Math.round(stats.skill * 100)}% vs coin flip`
      : '0.00 perfect · 0.25 coin flip';

    const cal = Forecast.calibration(all);
    const calHtml = stats.n >= 3 && cal.length
      ? `<details class="fc-cal">
          <summary>Calibration (${stats.n} scored)</summary>
          <div class="fc-cal-table">
            <div class="fc-cal-head"><span>Bucket</span><span>Predicted</span><span>Actual Yes</span><span>Count</span></div>
            ${cal.map(b => `<div class="fc-cal-row"><span>${b.label}</span><span>${b.avgPredictedPct}%</span><span>${b.actualYesPct}%</span><span>${b.yes}/${b.total}</span></div>`).join('')}
          </div>
        </details>`
      : '';

    show(`
      ${storyFilter ? `<div class="fc-row fc-filter-bar"><b>Storyline · ${escape(storyFilter.label)}</b><button type="button" class="mini-btn" data-fc="all">Show all</button></div>` : ''}
      <div class="fc-stats" data-forecast-log>
        <div><span>Open</span><strong>${stats.open}</strong></div>
        <div><span>Due</span><strong class="${stats.due ? 'fc-due-num' : ''}">${stats.due}</strong></div>
        <div><span>Resolved</span><strong>${stats.resolved}</strong></div>
        <div><span>Mean Brier</span><strong>${stats.brier != null ? stats.brier.toFixed(3) : '—'}</strong><small>${escape(skillText)}</small></div>
      </div>
      ${calHtml}
      <div class="fc-toolbar">
        <button type="button" class="icon-pill fc-primary" data-fc="new">+ New Forecast</button>
        <div class="fc-action-group">
          ${all.length ? '<button type="button" class="mini-btn" data-fc="export">Export JSON</button>' : ''}
          <button type="button" class="mini-btn" data-fc="import">Import JSON</button>
          <input type="file" id="fcImportFile" accept=".json,application/json" class="hidden" />
        </div>
      </div>
      ${all.length
        ? all.map(r => renderCard(r, at)).join('')
        : `<div class="empty-state">${storyFilter ? 'No forecasts linked to this storyline yet.' : 'No forecasts yet. Lock a falsifiable probability bet to track live evidence and score your calibration.'}</div>`}
    `);

    const fileInput = body.querySelector('#fcImportFile');
    if (fileInput) {
      fileInput.onchange = async () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        const text = await file.text();
        attempt(() => {
          const imported = Forecast.parseImportBundle(text);
          for (const { record, reports: reps } of imported) {
            save(record);
            if (reps.length) localStorage.setItem(historyKey(record.id), JSON.stringify(reps));
          }
          window.observeForecasts(feed);
          renderLog(false);
          message.textContent = `Imported ${imported.length} forecast${imported.length === 1 ? '' : 's'}.`;
        });
      };
    }
  }

  function deadlineForHorizon(key) {
    const hours = { '24h': 24, '48h': 48, '7d': 168, '14d': 336, '30d': 720 }[key] || 168;
    return new Date(Date.now() + hours * 3600000).toISOString();
  }

  function toLocalInputValue(iso) {
    const d = new Date(iso);
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function renderCompose(preset = {}) {
    const initPct = preset.pct ?? 50;
    const initHorizon = preset.horizon || '7d';
    const st = Forecast.stakes(initPct / 100);
    const storyChoices = new Map();
    for (const a of feed) {
      if (a.storyline?.id) storyChoices.set(a.storyline.id, { id: a.storyline.id, key: a.storyline.key || '', label: a.storyline.label });
    }
    const defaultWatchId = context?.storyline?.id || '';
    const defaultCustom = toLocalInputValue(deadlineForHorizon('7d'));

    show(`<form id="fc-create" class="fc-form">
      ${context ? `<div class="fc-context-pill">
        <span>Linked · <strong>${escape(context.storyline?.label || context.region || 'Dossier')}</strong>${context.severity != null ? ` · ${context.severity.toFixed(1)}/10` : ''}</span>
        <small>${escape(context.headline || '')}</small>
      </div>` : ''}

      <label>Forecast Question
        <textarea name="question" rows="2" maxlength="300" required placeholder="Will a ceasefire hold in the theater through next week?">${escape(preset.question || '')}</textarea>
      </label>

      <div class="fc-prob-box">
        <div class="fc-row">
          <label for="fcProbRange" class="fc-inline-label">Your Odds</label>
          <strong id="fcProbReadout" class="fc-prob-num">${initPct}% YES</strong>
        </div>
        <input id="fcProbRange" name="probability" type="range" min="0" max="100" step="1" value="${initPct}" />
        <div class="fc-preset-row">
          ${[10, 25, 50, 75, 90].map(p => `<button type="button" class="mini-btn" data-set-prob="${p}">${p}%</button>`).join('')}
        </div>
        <div id="fcStakesLine" class="fc-stakes-line">If Yes: <strong>${st.ifYes.toFixed(3)}</strong> Brier · If No: <strong>${st.ifNo.toFixed(3)}</strong> Brier <span class="mono-muted">(0.250 = coin flip)</span></div>
      </div>

      <div class="fc-horizon-box">
        <span class="fc-inline-label">Deadline</span>
        <div class="fc-preset-row" id="fcHorizonPills" role="group" aria-label="Forecast horizon">
          ${['24h', '48h', '7d', '14d', '30d', 'custom'].map(h =>
            `<button type="button" class="mini-btn ${initHorizon === h ? 'active' : ''}" data-horizon="${h}">${h === 'custom' ? 'Custom' : h}</button>`
          ).join('')}
        </div>
        <input type="hidden" name="horizon" value="${initHorizon}" />
        <input id="fcCustomDeadline" name="customDeadline" type="datetime-local" value="${defaultCustom}" class="${initHorizon === 'custom' ? '' : 'hidden'}" />
      </div>

      ${!context && storyChoices.size ? `<label>Link Storyline (optional)
        <select name="watchStory">
          <option value="">Automatic topic matching</option>
          ${[...storyChoices.values()].map(s => `<option value="${escape(s.id)}" data-key="${escape(s.key)}" ${s.id === defaultWatchId ? 'selected' : ''}>${escape(s.label)}</option>`).join('')}
        </select>
      </label>` : ''}

      <details class="fc-optional">
        <summary>Resolution criteria &amp; watch keywords (optional)</summary>
        <label>What counts as Yes?
          <textarea name="criteria" rows="2" maxlength="1200" placeholder="Optional note on what source/event resolves this Yes."></textarea>
        </label>
        <label>Extra watch keywords (comma-separated)
          <input name="keywords" type="text" maxlength="240" placeholder="e.g. ceasefire, Strait of Hormuz, talks" />
        </label>
      </details>

      <div class="fc-row">
        <button type="button" class="mini-btn" data-fc="log">Back</button>
        <button type="submit" class="icon-pill fc-primary">Lock Forecast</button>
      </div>
    </form>`);

    const range = body.querySelector('#fcProbRange');
    const readout = body.querySelector('#fcProbReadout');
    const stakesLine = body.querySelector('#fcStakesLine');
    const updateStakes = val => {
      const pct = Math.max(0, Math.min(100, Number(val) || 0));
      range.value = String(pct);
      readout.textContent = `${pct}% YES`;
      const s = Forecast.stakes(pct / 100);
      stakesLine.innerHTML = `If Yes: <strong>${s.ifYes.toFixed(3)}</strong> Brier · If No: <strong>${s.ifNo.toFixed(3)}</strong> Brier <span class="mono-muted">(0.250 = coin flip)</span>`;
    };
    range.oninput = () => updateStakes(range.value);
    for (const btn of body.querySelectorAll('[data-set-prob]')) {
      btn.onclick = () => updateStakes(btn.dataset.setProb);
    }

    const horizonInput = body.querySelector('input[name="horizon"]');
    const customInput = body.querySelector('#fcCustomDeadline');
    for (const btn of body.querySelectorAll('[data-horizon]')) {
      btn.onclick = () => {
        const h = btn.dataset.horizon;
        horizonInput.value = h;
        body.querySelectorAll('[data-horizon]').forEach(b => b.classList.toggle('active', b === btn));
        customInput.classList.toggle('hidden', h !== 'custom');
      };
    }
  }

  function renderEvidence(id) {
    const r = read(id);
    if (!r) return renderLog(false);
    const reps = reports(r);
    const openPct = r.probability != null ? Math.round(r.probability * 100) : null;
    const revHtml = (r.revisions || []).length
      ? `<div class="fc-section">
          <h4>Belief History</h4>
          <ul class="fc-timeline">
            <li><small>${escape(formatDate(r.created))}</small> · <strong>${openPct}% YES</strong> (Opening)</li>
            ${r.revisions.map(v => `<li><small>${escape(formatDate(v.at))}</small> · <strong>${Math.round(v.probability * 100)}% YES</strong>${v.note ? ' — ' + escape(v.note) : ''}</li>`).join('')}
          </ul>
        </div>`
      : '';

    show(`
      <h3>${escape(r.question)}</h3>
      <div class="fc-meta-line">
        <span>Locked ${escape(formatDate(r.created))}</span>
        <span>· Deadline ${escape(formatDate(r.deadline))}</span>
        ${trajectoryChip(r)}
      </div>
      ${r.criteria ? `<div class="fc-section"><h4>Criteria</h4><p>${escape(r.criteria)}</p></div>` : ''}
      ${r.resolution ? postMortemStrip(r) : ''}
      ${revHtml}
      <div class="fc-section">
        <h4>Post-Creation Evidence (${reps.length})</h4>
        ${reps.length
          ? `<ul class="fc-timeline">${reps.map(sourceItem).join('')}</ul>`
          : '<p class="fc-muted">No dated reports matched since this forecast was locked.</p>'}
      </div>
      ${(r.baseline || []).length ? `<details class="fc-optional">
        <summary>Day-0 baseline headlines (${r.baseline.length}, excluded from updates)</summary>
        <ul class="fc-timeline">${r.baseline.map(sourceItem).join('')}</ul>
      </details>` : ''}
      <div class="fc-row" style="margin-top:12px">
        <button type="button" class="mini-btn" data-fc="log">Back</button>
        <div class="fc-action-group">
          ${!r.resolution && unreadReportsCount(r) > 0 ? `<button type="button" class="mini-btn" data-fc="seen-${escape(id)}">Mark reviewed</button>` : ''}
          ${!r.resolution ? `<button type="button" class="mini-btn" data-fc="revise-${escape(id)}">Update %</button>` : ''}
          ${!r.resolution ? `<button type="button" class="mini-btn fc-primary" data-fc="resolve-${escape(id)}">Resolve</button>` : ''}
        </div>
      </div>
    `);
    body.dataset.reviewAt = now();
  }

  function renderRevise(id) {
    const r = read(id);
    if (!r || r.resolution) return renderLog(false);
    const curP = Forecast.latestProbability(r);
    const curPct = curP != null ? Math.round(curP * 100) : 50;
    const isLegacyAssign = r.probability == null;
    show(`<form id="fc-revise" data-id="${escape(id)}" class="fc-form">
      <h3>${escape(r.question)}</h3>
      <p class="fc-muted">${isLegacyAssign ? 'Assign opening odds to score this legacy record.' : `Opening odds locked at ${Math.round(r.probability * 100)}% YES. Updates track revision accuracy without altering your opening Brier score.`}</p>
      <div class="fc-prob-box">
        <div class="fc-row">
          <label for="fcRevRange" class="fc-inline-label">Updated Odds</label>
          <strong id="fcRevReadout" class="fc-prob-num">${curPct}% YES</strong>
        </div>
        <input id="fcRevRange" name="probability" type="range" min="0" max="100" step="1" value="${curPct}" />
        <div class="fc-preset-row">
          ${[10, 25, 50, 75, 90].map(p => `<button type="button" class="mini-btn" data-set-prob="${p}">${p}%</button>`).join('')}
        </div>
      </div>
      ${isLegacyAssign ? '' : `<label>What changed? (optional)<input name="note" type="text" maxlength="400" placeholder="e.g. Second strike wave reported" /></label>`}
      <div class="fc-row">
        <button type="button" class="mini-btn" data-fc="log">Cancel</button>
        <button type="submit" class="icon-pill fc-primary">Save Update</button>
      </div>
    </form>`);
    const range = body.querySelector('#fcRevRange');
    const readout = body.querySelector('#fcRevReadout');
    const setP = v => { range.value = String(v); readout.textContent = `${v}% YES`; };
    range.oninput = () => setP(range.value);
    for (const btn of body.querySelectorAll('[data-set-prob]')) btn.onclick = () => setP(btn.dataset.setProb);
  }

  function renderResolve(id) {
    const r = read(id);
    if (!r || r.resolution) return renderLog(false);
    const reps = reports(r);
    const openPct = r.probability != null ? Math.round(r.probability * 100) : null;
    const st = openPct != null ? Forecast.stakes(r.probability) : null;
    const early = Forecast.status(r, now()) === 'open';

    show(`<form id="fc-resolve" data-id="${escape(id)}" class="fc-form">
      <h3>${escape(r.question)}</h3>
      <div class="fc-meta-line">
        ${openPct != null ? `<span>Opening <strong>${openPct}% YES</strong></span>` : '<span>Unscored legacy</span>'}
        ${st ? `<span>· If Yes ${st.ifYes.toFixed(3)} · If No ${st.ifNo.toFixed(3)}</span>` : ''}
        ${trajectoryChip(r)}
      </div>
      ${early ? '<p class="fc-muted">Resolving early before deadline — allowed when real-world events decisively settle or void the question.</p>' : ''}
      <div class="fc-section">
        <h4>Window Evidence Recap (${reps.length} report${reps.length === 1 ? '' : 's'})</h4>
        ${reps.length
          ? `<ul class="fc-timeline">${reps.slice(0, 8).map(sourceItem).join('')}</ul>`
          : '<p class="fc-muted">No matching reports appeared in the live feed during this window.</p>'}
      </div>
      <div class="fc-outcome-group" role="radiogroup" aria-label="Resolution outcome">
        <label class="fc-outcome-opt"><input type="radio" name="outcome" value="yes" required /><span><strong>Yes</strong> · Occurred</span></label>
        <label class="fc-outcome-opt"><input type="radio" name="outcome" value="no" required /><span><strong>No</strong> · Did not occur</span></label>
        <label class="fc-outcome-opt"><input type="radio" name="outcome" value="void" required /><span><strong>Void</strong> · Ambiguous</span></label>
      </div>
      <label>Note or source URL (optional)
        <textarea name="note" rows="2" maxlength="1200" placeholder="Optional source link or 1-line summary."></textarea>
      </label>
      <div class="fc-row">
        <button type="button" class="mini-btn" data-fc="log">Cancel</button>
        <button type="submit" class="icon-pill fc-primary">Record Outcome</button>
      </div>
    </form>`);
  }

  function open(snapshot) {
    storyFilter = null;
    context = snapshot || null;
    pendingDeleteId = null;
    dialog.showModal();
    attempt(() => (context || !rows().length) ? renderCompose() : renderLog());
  }

  trigger.onclick = () => open(null);
  dialog.querySelector('.fc-close').onclick = () => dialog.close();
  dialog.addEventListener('close', () => { body.replaceChildren(); context = null; pendingDeleteId = null; });
  dialog.addEventListener('keydown', e => e.stopPropagation());

  body.addEventListener('click', e => attempt(() => {
    const btn = e.target.closest('[data-fc]');
    if (!btn) return;
    const action = btn.dataset.fc;
    if (action === 'all') { storyFilter = null; renderLog(); }
    else if (action === 'log') renderLog(false);
    else if (action === 'new') { context = null; renderCompose(); }
    else if (action === 'import') body.querySelector('#fcImportFile')?.click();
    else if (action === 'export') {
      const list = rows().filter(linkedToStory);
      const map = Object.fromEntries(list.map(r => [r.id, reports(r)]));
      const bundle = Forecast.exportBundle(list, map);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' }));
      link.download = 'gam-forecasts.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } else if (action.startsWith('evidence-')) renderEvidence(action.slice(9));
    else if (action.startsWith('revise-')) renderRevise(action.slice(7));
    else if (action.startsWith('resolve-')) renderResolve(action.slice(8));
    else if (action.startsWith('ics-')) {
      const rec = read(action.slice(4));
      if (!rec) return;
      const ics = Forecast.toIcs(rec, { pageUrl: location.href.split('?')[0] });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar;charset=utf-8' }));
      link.download = `gam-forecast-${String(rec.id).slice(0, 12)}.ics`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      message.textContent = 'Calendar reminder (.ics) downloaded.';
    } else if (action.startsWith('seen-')) {
      const rec = read(action.slice(5));
      if (rec) save({ ...rec, reviewed: body.dataset.reviewAt || now() });
      window.observeForecasts(feed);
      renderLog(false);
    } else if (action.startsWith('del-ask-')) {
      pendingDeleteId = action.slice(8);
      renderLog(false, { keepPendingDelete: true });
    } else if (action === 'del-no') {
      pendingDeleteId = null;
      renderLog(false);
    } else if (action.startsWith('del-yes-')) {
      remove(action.slice(8));
      pendingDeleteId = null;
      updateTriggerButton(rows(), now());
      renderLog(false);
    }
  }));

  body.addEventListener('submit', e => {
    e.preventDefault();
    attempt(() => {
      const form = e.target;
      const data = Object.fromEntries(new FormData(form));
      if (form.id === 'fc-create') {
        const deadline = data.horizon === 'custom'
          ? new Date(data.customDeadline).toISOString()
          : deadlineForHorizon(data.horizon);
        let watch = null;
        if (form.elements.watchStory && form.elements.watchStory.value) {
          const opt = form.elements.watchStory.selectedOptions[0];
          watch = { id: opt.value, key: opt.dataset.key || null, label: opt.textContent };
        }
        const id = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
        const record = Forecast.create({
          question: data.question,
          probability: Number(data.probability) / 100,
          deadline,
          criteria: data.criteria,
          keywords: data.keywords,
          watch,
          snapshot: context,
        }, now(), id, feed.concat(wire));
        save(record);
        context = null;
        window.observeForecasts(feed);
        renderLog(false);
        message.textContent = 'Forecast locked — watching live feed for dated evidence.';
      } else if (form.id === 'fc-revise') {
        const rec = read(form.dataset.id);
        if (!rec) return;
        save(Forecast.revise(rec, Number(data.probability) / 100, data.note, now()));
        renderLog(false);
        message.textContent = 'Probability updated.';
      } else if (form.id === 'fc-resolve') {
        const rec = read(form.dataset.id);
        if (!rec) return;
        save(Forecast.resolve(rec, data.outcome, data.note, now()));
        updateTriggerButton(rows(), now());
        renderLog(false);
        message.textContent = 'Outcome recorded.';
      }
    });
  });

  window.openForecast = open;
  window.openStoryForecasts = story => {
    storyFilter = story;
    context = null;
    pendingDeleteId = null;
    dialog.showModal();
    attempt(() => renderLog());
  };
})();
