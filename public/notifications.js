'use strict';

// Pure keyless Watch-Floor Notification Engine shared by browser UI and Node unit tests.
const Notifications = (() => {
  const STORAGE_KEYS = {
    prefs: 'gam:notif:prefs:v1',
    watchlist: 'gam:notif:watchlist:v1',
    localAlerts: 'gam:notif:localAlerts:v1',
    lastSeenAt: 'gam:notif:lastSeenAt:v1',
  };

  const DEFAULT_PREFS = Object.freeze({
    soundEnabled: false,    // Always OFF until user explicitly arms audio
    desktopEnabled: false,  // Independent mute switch alongside Notification.permission
    scope: 'all',           // 'all' | 'critical' | 'watched'
    forecastPings: true,    // Soft chime on Ask GAM matches when soundEnabled is ON
  });

  const DEFAULT_COOLDOWN_MS = 15000;
  const MAX_LOCAL_ALERTS = 30;
  const MAX_WATCHLIST = 50;

  function safeStorageGet(storage, key) {
    try { return storage ? storage.getItem(key) : null; } catch { return null; }
  }

  function safeStorageSet(storage, key, value) {
    try { if (storage) storage.setItem(key, value); return true; } catch { return false; }
  }

  function resolveStorage(storage) {
    if (storage !== undefined) return storage;
    try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; }
  }

  // ── Preferences ────────────────────────────────────────────────────────────
  function loadPrefs(storage) {
    const store = resolveStorage(storage);
    try {
      const raw = safeStorageGet(store, STORAGE_KEYS.prefs);
      if (!raw) return { ...DEFAULT_PREFS };
      const parsed = JSON.parse(raw);
      return {
        soundEnabled: Boolean(parsed.soundEnabled),
        desktopEnabled: Boolean(parsed.desktopEnabled),
        scope: ['all', 'critical', 'watched'].includes(parsed.scope) ? parsed.scope : 'all',
        forecastPings: parsed.forecastPings !== false,
      };
    } catch {
      return { ...DEFAULT_PREFS };
    }
  }

  function savePrefs(prefs, storage) {
    const clean = {
      soundEnabled: Boolean(prefs?.soundEnabled),
      desktopEnabled: Boolean(prefs?.desktopEnabled),
      scope: ['all', 'critical', 'watched'].includes(prefs?.scope) ? prefs.scope : 'all',
      forecastPings: prefs?.forecastPings !== false,
    };
    safeStorageSet(resolveStorage(storage), STORAGE_KEYS.prefs, JSON.stringify(clean));
    return clean;
  }

  // ── Watchlist (Storylines & Countries) ─────────────────────────────────────
  function watchEntryKey(kind, idOrKey) {
    return `${kind}:${String(idOrKey || '').trim()}`;
  }

  function loadWatchlist(storage) {
    const store = resolveStorage(storage);
    try {
      const raw = safeStorageGet(store, STORAGE_KEYS.watchlist);
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list)
        ? list.filter(w => w && (w.kind === 'story' || w.kind === 'country') && (w.key || w.id))
        : [];
    } catch {
      return [];
    }
  }

  function saveWatchlist(list, storage) {
    const clean = (Array.isArray(list) ? list : []).slice(0, MAX_WATCHLIST);
    safeStorageSet(resolveStorage(storage), STORAGE_KEYS.watchlist, JSON.stringify(clean));
    return clean;
  }

  function isWatched(watchlist, { kind, key, id, code } = {}) {
    if (!Array.isArray(watchlist) || !watchlist.length) return false;
    if (kind === 'country') {
      const cc = String(code || key || id || '').toUpperCase();
      return Boolean(cc) && watchlist.some(w => w.kind === 'country' && w.code === cc);
    }
    if (kind === 'story') {
      return watchlist.some(w => w.kind === 'story' && (
        (id && w.id && w.id === id) || (key && w.key && w.key === key)
      ));
    }
    return false;
  }

  function toggleWatch(watchlist, item) {
    const list = Array.isArray(watchlist) ? [...watchlist] : [];
    if (!item || (item.kind !== 'story' && item.kind !== 'country')) return { list, watched: false };
    if (item.kind === 'country') {
      const code = String(item.code || item.key || '').toUpperCase();
      if (!code) return { list, watched: false };
      const idx = list.findIndex(w => w.kind === 'country' && w.code === code);
      if (idx >= 0) {
        list.splice(idx, 1);
        return { list, watched: false };
      }
      list.unshift({
        kind: 'country',
        code,
        key: watchEntryKey('country', code),
        label: String(item.label || code).trim(),
        addedAt: item.addedAt || new Date().toISOString(),
      });
      return { list: list.slice(0, MAX_WATCHLIST), watched: true };
    }

    const storyKey = String(item.storyKey || item.key || '').trim();
    const storyId = String(item.storyId || item.id || '').trim();
    if (!storyKey && !storyId) return { list, watched: false };
    const idx = list.findIndex(w => w.kind === 'story' && (
      (storyId && w.id === storyId) || (storyKey && w.key === storyKey)
    ));
    if (idx >= 0) {
      list.splice(idx, 1);
      return { list, watched: false };
    }
    list.unshift({
      kind: 'story',
      id: storyId || null,
      key: storyKey || storyId,
      label: String(item.label || storyKey || storyId).trim(),
      addedAt: item.addedAt || new Date().toISOString(),
    });
    return { list: list.slice(0, MAX_WATCHLIST), watched: true };
  }

  function findWatchMatchForActivity(act, watchlist) {
    if (!act || !Array.isArray(watchlist) || !watchlist.length) return null;
    if (act.storyline) {
      const sHit = watchlist.find(w => w.kind === 'story' && (
        (w.id && act.storyline.id && w.id === act.storyline.id)
        || (w.key && act.storyline.key && w.key === act.storyline.key)
      ));
      if (sHit) return sHit;
    }
    const cc = String(act.theater?.code || '').toUpperCase();
    if (cc) {
      const cHit = watchlist.find(w => w.kind === 'country' && w.code === cc);
      if (cHit) return cHit;
    }
    return null;
  }

  function findWatchMatchForAlert(alert, watchlist) {
    if (!alert || !Array.isArray(watchlist) || !watchlist.length) return null;
    if (alert.kind === 'watched') return { kind: alert.watchKind || 'story', label: alert.watchLabel || alert.name };
    if (alert.storylineId || alert.storylineKey) {
      const sHit = watchlist.find(w => w.kind === 'story' && (
        (w.id && alert.storylineId && w.id === alert.storylineId)
        || (w.key && alert.storylineKey && w.key === alert.storylineKey)
      ));
      if (sHit) return sHit;
    }
    const cc = String(alert.countryCode || '').toUpperCase();
    if (cc) {
      const cHit = watchlist.find(w => w.kind === 'country' && w.code === cc);
      if (cHit) return cHit;
    }
    return null;
  }

  // ── Alert Normalization, Merging & Filtering ───────────────────────────────
  function alertTime(alert) {
    return alert?.recordedAt || alert?.time || alert?.at || null;
  }

  function alertTimestampMs(alert) {
    const ms = Date.parse(alertTime(alert) || '');
    return Number.isFinite(ms) ? ms : 0;
  }

  function normalizeAlert(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const score = raw.score != null && Number.isFinite(Number(raw.score)) ? Number(raw.score) : null;
    const prev = raw.previousScore != null && Number.isFinite(Number(raw.previousScore)) ? Number(raw.previousScore) : null;
    const recordedAt = alertTime(raw);
    const kind = raw.kind || 'escalation';
    const id = raw.id || `legacy:${raw.situationId || raw.name || 'alert'}:${kind}:${score ?? 'x'}:${recordedAt || ''}`;
    return {
      ...raw,
      id,
      kind,
      score,
      previousScore: prev,
      recordedAt,
      time: raw.time || recordedAt,
      eventTitle: raw.eventTitle || raw.name || raw.title || 'Situation alert',
    };
  }

  function mergeAlerts(...lists) {
    const byId = new Map();
    for (const list of lists) {
      if (!Array.isArray(list)) continue;
      for (const raw of list) {
        const norm = normalizeAlert(raw);
        if (!norm) continue;
        if (!byId.has(norm.id)) byId.set(norm.id, norm);
        else {
          // Prefer server-enriched payload over a sparse duplicate if IDs collide
          const existing = byId.get(norm.id);
          if (existing.localOnly && !norm.localOnly) byId.set(norm.id, norm);
        }
      }
    }
    return [...byId.values()].sort((a, b) => alertTimestampMs(b) - alertTimestampMs(a));
  }

  function isUrgentAlert(alert) {
    if (!alert) return false;
    if (alert.kind === 'new-critical' || alert.kind === 'front-promoted') return true;
    return Number(alert.score) >= 7.5;
  }

  function alertPriorityTier(alert) {
    return isUrgentAlert(alert) ? 'urgent' : 'soft';
  }

  function matchesPrefs(alert, prefs, watchlist = []) {
    if (!alert) return false;
    const scope = prefs?.scope || 'all';
    if (scope === 'all') return true;
    if (scope === 'critical') return isUrgentAlert(alert);
    if (scope === 'watched') {
      return alert.kind === 'watched' || alert.kind === 'forecast' || Boolean(findWatchMatchForAlert(alert, watchlist));
    }
    return true;
  }

  function loadLocalAlerts(storage) {
    const store = resolveStorage(storage);
    try {
      const raw = safeStorageGet(store, STORAGE_KEYS.localAlerts);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.map(normalizeAlert).filter(Boolean).slice(0, MAX_LOCAL_ALERTS) : [];
    } catch {
      return [];
    }
  }

  function saveLocalAlerts(list, storage) {
    const clean = mergeAlerts(list).slice(0, MAX_LOCAL_ALERTS);
    safeStorageSet(resolveStorage(storage), STORAGE_KEYS.localAlerts, JSON.stringify(clean));
    return clean;
  }

  // ── Client-Side Watchlist Scan Diff Engine ─────────────────────────────────
  function snapshotActivityIndex(activities) {
    const idx = new Map();
    for (const a of Array.isArray(activities) ? activities : []) {
      if (!a?.id) continue;
      idx.set(a.id, {
        score: Number(a.score) || 0,
        evidenceState: a.evidenceState || 'developing',
        newestEvidenceAt: a.newestEvidenceAt || a.lastChecked || null,
        storylineKey: a.storyline?.key || null,
      });
    }
    return idx;
  }

  function diffWatchedActivities(prevIndex, nextActivities, watchlist, now = new Date().toISOString()) {
    if (!(prevIndex instanceof Map) || prevIndex.size === 0 || !Array.isArray(watchlist) || !watchlist.length) {
      return [];
    }
    const alerts = [];
    for (const act of Array.isArray(nextActivities) ? nextActivities : []) {
      if (!act?.id) continue;
      const match = findWatchMatchForActivity(act, watchlist);
      if (!match) continue;

      const prev = prevIndex.get(act.id);
      const score = Number(act.score) || 0;
      const confirmed = act.evidenceState === 'confirmed' || act.confidence === 'authoritative';
      let reason = null;
      let previousScore = null;

      if (!prev && confirmed) {
        reason = 'new-confirmed';
      } else if (prev && prev.evidenceState !== 'confirmed' && confirmed) {
        reason = 'newly-confirmed';
        previousScore = prev.score > 0 ? prev.score : null;
      } else if (prev && score >= 4.5 && score - prev.score >= 1.0) {
        reason = 'score-jump';
        previousScore = prev.score > 0 ? prev.score : null;
      }

      if (!reason) continue;
      const watchTag = match.kind === 'story' ? (match.label || act.storyline?.label || 'Watched storyline') : (match.label || act.theater?.name || match.code);
      alerts.push(normalizeAlert({
        id: `watch:${act.id}:${reason}:${score.toFixed(1)}`,
        kind: 'watched',
        localOnly: true,
        watchKind: match.kind,
        watchLabel: watchTag,
        watchReason: reason,
        situationId: act.id,
        name: act.region || act.name || watchTag,
        eventTitle: act.eventTitle || act.headline || act.name || watchTag,
        region: act.region || null,
        countryCode: act.theater?.code || null,
        storylineId: act.storyline?.id || null,
        storylineKey: act.storyline?.key || null,
        storylineLabel: act.storyline?.label || null,
        type: act.type || 'Update',
        previousScore,
        score: score || null,
        recordedAt: now,
        time: now,
      }));
    }
    return alerts;
  }

  // ── "While You Were Away" Catch-Up Digest ──────────────────────────────────
  function formatAwayDuration(ms) {
    if (!Number.isFinite(ms) || ms < 60000) return '<1m';
    const mins = Math.floor(ms / 60000);
    if (mins < 60) return `${mins}m`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 48) return `${hrs}h`;
    return `${Math.floor(hrs / 24)}d`;
  }

  function loadLastSeenAt(storage) {
    return safeStorageGet(resolveStorage(storage), STORAGE_KEYS.lastSeenAt);
  }

  function saveLastSeenAt(iso, storage) {
    if (!iso) return false;
    return safeStorageSet(resolveStorage(storage), STORAGE_KEYS.lastSeenAt, String(iso));
  }

  function computeCatchUp(alerts, lastSeenAt, now = new Date().toISOString()) {
    const nowMs = Date.parse(now);
    const seenMs = lastSeenAt ? Date.parse(lastSeenAt) : NaN;
    if (!Number.isFinite(seenMs)) {
      return { firstVisit: true, missed: [], unseenIds: new Set(), urgentCount: 0, awayMs: 0, awayLabel: '' };
    }
    const missed = (Array.isArray(alerts) ? alerts : []).filter(a => alertTimestampMs(a) > seenMs);
    const awayMs = Math.max(0, (Number.isFinite(nowMs) ? nowMs : Date.now()) - seenMs);
    const unseenIds = new Set(missed.map(a => a.id));
    const urgentCount = missed.filter(isUrgentAlert).length;
    return {
      firstVisit: false,
      missed,
      unseenIds,
      urgentCount,
      awayMs,
      awayLabel: formatAwayDuration(awayMs),
    };
  }

  // ── Anti-Spam Priority Cooldown ────────────────────────────────────────────
  function createCooldownTracker(cooldownMs = DEFAULT_COOLDOWN_MS) {
    let lastPingAt = -Infinity;
    let lastTier = null;
    return {
      shouldPing(tier, nowMs = Date.now()) {
        const normalizedTier = tier === 'urgent' ? 'urgent' : 'soft';
        const elapsed = nowMs - lastPingAt;
        if (elapsed >= cooldownMs) {
          lastPingAt = nowMs;
          lastTier = normalizedTier;
          return true;
        }
        // Urgent alert may break through once over a recent soft ping
        if (normalizedTier === 'urgent' && lastTier === 'soft') {
          lastPingAt = nowMs;
          lastTier = 'urgent';
          return true;
        }
        return false;
      },
      reset() {
        lastPingAt = -Infinity;
        lastTier = null;
      },
    };
  }

  // ── Synthesized Web Audio Radar Chime (Zero MP3/WAV Assets) ────────────────
  let audioCtx = null;

  function getAudioContext() {
    if (typeof window === 'undefined') return null;
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return null;
    if (!audioCtx) audioCtx = new Ctor();
    return audioCtx;
  }

  function unlockAudio() {
    try {
      const ctx = getAudioContext();
      if (!ctx) return false;
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        ctx.resume().catch(() => {});
      }
      return true;
    } catch {
      return false;
    }
  }

  function scheduleTone(ctx, { freq, startOffset, duration, type = 'sine', peakGain = 0.11 }) {
    const t0 = ctx.currentTime + startOffset;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);

    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(peakGain, t0 + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + duration + 0.02);
  }

  function playPing(tier = 'soft', { enabled = false, force = false } = {}) {
    if (!force && !enabled) return false;
    try {
      const ctx = getAudioContext();
      if (!ctx) return false;
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        ctx.resume().catch(() => {});
      }
      if (tier === 'urgent') {
        // Crisp two-tone watch-floor radar chime (A5 -> D6)
        scheduleTone(ctx, { freq: 880, startOffset: 0, duration: 0.15, type: 'triangle', peakGain: 0.11 });
        scheduleTone(ctx, { freq: 1174.66, startOffset: 0.12, duration: 0.24, type: 'sine', peakGain: 0.12 });
      } else {
        // Subtle single sonar ping (E5)
        scheduleTone(ctx, { freq: 659.25, startOffset: 0, duration: 0.24, type: 'sine', peakGain: 0.095 });
      }
      return true;
    } catch {
      return false;
    }
  }

  // ── Background Tab Title & Dynamic SVG Favicon Badge ───────────────────────
  function formatTabTitle(baseTitle, unreadCount = 0) {
    const cleanBase = String(baseTitle || 'Global Activity Monitor — OSINT Watch Floor');
    const n = Number(unreadCount) || 0;
    return n > 0 ? `(${n > 99 ? '99+' : n}) ▲ ${cleanBase}` : cleanBase;
  }

  function buildFaviconDataUri({ unreadCount = 0, urgent = false } = {}) {
    const hasBadge = (Number(unreadCount) || 0) > 0;
    const badgeColor = urgent ? '#ef4444' : '#f59e0b';
    const badgeMarkup = hasBadge
      ? `<circle cx="24" cy="8" r="6.5" fill="${badgeColor}" stroke="#080a0d" stroke-width="2"/>`
      : '';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">`
      + `<rect width="32" height="32" rx="7" fill="#0d1015"/>`
      + `<circle cx="16" cy="16" r="10.5" fill="none" stroke="#2d384b" stroke-width="1.6"/>`
      + `<circle cx="16" cy="16" r="5.5" fill="none" stroke="#38bdf8" stroke-opacity="0.55" stroke-width="1.2"/>`
      + `<circle cx="16" cy="16" r="2.6" fill="#22c55e"/>`
      + badgeMarkup
      + `</svg>`;
    return `data:image/svg+xml,${encodeURIComponent(svg)}`;
  }

  // ── Deep-Link Parsing & Construction (?sit=<id> / ?story=<id>) ─────────────
  function parseDeepLink(search = '') {
    try {
      const params = new URLSearchParams(String(search || ''));
      const sitId = (params.get('sit') || '').trim() || null;
      const storyId = (params.get('story') || '').trim() || null;
      return { sitId, storyId };
    } catch {
      return { sitId: null, storyId: null };
    }
  }

  function buildDeepLinkUrl(locationHref, sitId) {
    try {
      const url = new URL(String(locationHref || 'http://localhost/'));
      if (sitId) {
        url.searchParams.set('sit', String(sitId));
        url.searchParams.delete('story');
      } else {
        url.searchParams.delete('sit');
      }
      return url.href;
    } catch {
      return sitId ? `?sit=${encodeURIComponent(sitId)}` : '';
    }
  }

  // ── Presentation Metadata Helpers ──────────────────────────────────────────
  function describeAlertKind(alert) {
    const k = alert?.kind || 'escalation';
    if (k === 'new-critical') {
      return {
        badge: alert?.authoritative ? '◆ VERIFIED CRITICAL' : '◆ NEW CRITICAL',
        cssClass: 'kind-critical',
        toastClass: 'toast-critical',
        prefix: 'CRITICAL',
      };
    }
    if (k === 'front-promoted') {
      const isRetal = alert?.frontKind === 'retaliation';
      return {
        badge: isRetal ? '⚡ RETALIATORY FRONT' : '⚔ COUNTER-OFFENSIVE',
        cssClass: 'kind-front',
        toastClass: 'toast-front',
        prefix: isRetal ? 'RETALIATORY FRONT' : 'FRONT PROMOTED',
      };
    }
    if (k === 'watched') {
      return {
        badge: `🔔 WATCHED${alert?.watchLabel ? ' · ' + alert.watchLabel : ''}`,
        cssClass: 'kind-watched',
        toastClass: 'toast-watched',
        prefix: 'WATCHED',
      };
    }
    if (k === 'forecast') {
      return {
        badge: '◎ ASK GAM SIGNAL',
        cssClass: 'kind-watched',
        toastClass: 'toast-watched',
        prefix: 'FORECAST SIGNAL',
      };
    }
    return {
      badge: '▲ ESCALATION',
      cssClass: isUrgentAlert(alert) ? 'kind-critical' : 'kind-escalation',
      toastClass: isUrgentAlert(alert) ? 'toast-critical' : 'toast-escalation',
      prefix: 'ESCALATION',
    };
  }

  function formatAlertDelta(alert) {
    if (!alert) return '—';
    if (alert.kind === 'front-promoted') {
      return alert.score != null ? `Front · ${alert.score.toFixed(1)}/10` : 'New Front';
    }
    if (alert.kind === 'forecast') {
      return alert.count ? `${alert.count} update${alert.count === 1 ? '' : 's'}` : 'New report';
    }
    if (alert.previousScore != null && alert.score != null) {
      return `${alert.previousScore.toFixed(1)} → ${alert.score.toFixed(1)}/10`;
    }
    if (alert.score != null) return `${alert.score.toFixed(1)}/10`;
    return '—';
  }

  return {
    STORAGE_KEYS,
    DEFAULT_PREFS,
    DEFAULT_COOLDOWN_MS,
    loadPrefs,
    savePrefs,
    loadWatchlist,
    saveWatchlist,
    isWatched,
    toggleWatch,
    findWatchMatchForActivity,
    findWatchMatchForAlert,
    alertTime,
    alertTimestampMs,
    normalizeAlert,
    mergeAlerts,
    isUrgentAlert,
    alertPriorityTier,
    matchesPrefs,
    loadLocalAlerts,
    saveLocalAlerts,
    snapshotActivityIndex,
    diffWatchedActivities,
    formatAwayDuration,
    loadLastSeenAt,
    saveLastSeenAt,
    computeCatchUp,
    createCooldownTracker,
    unlockAudio,
    playPing,
    formatTabTitle,
    buildFaviconDataUri,
    parseDeepLink,
    buildDeepLinkUrl,
    describeAlertKind,
    formatAlertDelta,
  };
})();

if (typeof window !== 'undefined') window.Notifications = Notifications;
if (typeof module !== 'undefined') module.exports = Notifications;
