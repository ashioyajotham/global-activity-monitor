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
    volume: 0.75,           // Adjustable chime volume [0.2, 1.0]
    desktopEnabled: false,  // Independent mute switch alongside Notification.permission
    desktopMode: 'always',  // 'always' | 'background'
    scope: 'all',           // 'all' | 'critical' | 'watched'
    forecastPings: true,    // Chime & banner on Forecast matches when armed
  });

  const DEFAULT_COOLDOWN_MS = 15000;
  const ALERT_FRESHNESS_MS = 4 * 60 * 60 * 1000;
  const SENSOR_ALERT_FRESHNESS_MS = 6 * 60 * 60 * 1000;
  const MAX_LOCAL_ALERTS = 30;
  const MAX_WATCHLIST = 50;

  function clampVolume(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n)) return DEFAULT_PREFS.volume;
    return Math.round(Math.max(0.2, Math.min(1.0, n)) * 100) / 100;
  }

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
        volume: clampVolume(parsed.volume),
        desktopEnabled: Boolean(parsed.desktopEnabled),
        desktopMode: parsed.desktopMode === 'background' ? 'background' : 'always',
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
      volume: clampVolume(prefs?.volume),
      desktopEnabled: Boolean(prefs?.desktopEnabled),
      desktopMode: prefs?.desktopMode === 'background' ? 'background' : 'always',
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
    const nowMs = Date.parse(now);
    const alerts = [];
    for (const act of Array.isArray(nextActivities) ? nextActivities : []) {
      if (!act?.id) continue;
      const match = findWatchMatchForActivity(act, watchlist);
      if (!match) continue;

      // Freshness gate: never fire live Watchlist alerts for late-indexed stale articles (> 4h news / > 6h sensor)
      if (act.newestEvidenceAt && Number.isFinite(nowMs)) {
        const limitMs = act.confidence === 'authoritative' ? SENSOR_ALERT_FRESHNESS_MS : ALERT_FRESHNESS_MS;
        const ageMs = nowMs - Date.parse(act.newestEvidenceAt);
        if (Number.isFinite(ageMs) && ageMs > limitMs) continue;
      }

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

  function scheduleTone(ctx, { freq, startOffset, duration, type = 'sine', peakGain = 0.34, overtone = true }) {
    const t0 = ctx.currentTime + startOffset;
    const sustainEnd = t0 + Math.min(0.055, duration * 0.28);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);

    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(peakGain, t0 + 0.014);
    gain.gain.setValueAtTime(peakGain * 0.9, sustainEnd);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + duration + 0.025);

    if (overtone) {
      const harm = ctx.createOscillator();
      const hGain = ctx.createGain();
      harm.type = 'sine';
      harm.frequency.setValueAtTime(freq * 2, t0);
      hGain.gain.setValueAtTime(0.0001, t0);
      hGain.gain.exponentialRampToValueAtTime(peakGain * 0.22, t0 + 0.014);
      hGain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration * 0.75);
      harm.connect(hGain);
      hGain.connect(ctx.destination);
      harm.start(t0);
      harm.stop(t0 + duration + 0.02);
    }
  }

  function playPing(tier = 'soft', { enabled = false, force = false, volume = DEFAULT_PREFS.volume } = {}) {
    if (!force && !enabled) return false;
    try {
      const ctx = getAudioContext();
      if (!ctx) return false;
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        ctx.resume().catch(() => {});
      }
      const vol = clampVolume(volume);
      if (tier === 'urgent') {
        // Crisp two-tone watch-floor escalation radar chime (A5 -> D6)
        scheduleTone(ctx, { freq: 880, startOffset: 0, duration: 0.19, type: 'triangle', peakGain: 0.36 * vol });
        scheduleTone(ctx, { freq: 1174.66, startOffset: 0.13, duration: 0.28, type: 'sine', peakGain: 0.42 * vol });
      } else if (tier === 'forecast') {
        // Distinct rising fifth forecast chime (E5 -> B5)
        scheduleTone(ctx, { freq: 659.25, startOffset: 0, duration: 0.16, type: 'sine', peakGain: 0.30 * vol });
        scheduleTone(ctx, { freq: 987.77, startOffset: 0.11, duration: 0.25, type: 'sine', peakGain: 0.34 * vol });
      } else {
        // Clear single sonar ping (E5)
        scheduleTone(ctx, { freq: 659.25, startOffset: 0, duration: 0.26, type: 'sine', peakGain: 0.34 * vol });
      }
      return true;
    } catch {
      return false;
    }
  }

  // ── Background Tab Title & Cross-Browser (Safari-Safe PNG) Dynamic Favicon ─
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

  function buildFaviconPngDataUri({ unreadCount = 0, urgent = false } = {}) {
    if (typeof document === 'undefined') return buildFaviconDataUri({ unreadCount, urgent });
    try {
      const size = 64;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) return buildFaviconDataUri({ unreadCount, urgent });
      const r = 14;
      ctx.fillStyle = '#0d1015';
      ctx.beginPath();
      ctx.moveTo(r, 0);
      ctx.lineTo(size - r, 0);
      ctx.quadraticCurveTo(size, 0, size, r);
      ctx.lineTo(size, size - r);
      ctx.quadraticCurveTo(size, size, size - r, size);
      ctx.lineTo(r, size);
      ctx.quadraticCurveTo(0, size, 0, size - r);
      ctx.lineTo(0, r);
      ctx.quadraticCurveTo(0, 0, r, 0);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = '#2d384b';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.arc(32, 32, 21, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(56, 189, 248, 0.58)';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(32, 32, 11, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = '#22c55e';
      ctx.beginPath();
      ctx.arc(32, 32, 5.4, 0, Math.PI * 2);
      ctx.fill();

      if ((Number(unreadCount) || 0) > 0) {
        ctx.fillStyle = urgent ? '#ef4444' : '#f59e0b';
        ctx.strokeStyle = '#080a0d';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(48, 16, 13, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      return canvas.toDataURL('image/png');
    } catch {
      return buildFaviconDataUri({ unreadCount, urgent });
    }
  }

  const _notifIconCache = new Map();
  function renderNotificationIconDataUri(kind = 'escalation') {
    const bucket = kind === 'forecast' ? 'forecast'
      : kind === 'new-critical' ? 'critical'
      : kind === 'front-promoted' ? 'front'
      : kind === 'watched' ? 'watched'
      : 'escalation';
    if (_notifIconCache.has(bucket)) return _notifIconCache.get(bucket);
    const fallback = './assets/apple-touch-icon.png';
    if (typeof document === 'undefined') return fallback;
    try {
      const size = 128;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) return fallback;

      const accent = bucket === 'forecast' ? '#38bdf8'
        : bucket === 'critical' ? '#ef4444'
        : bucket === 'front' ? '#f97316'
        : '#f59e0b';

      ctx.fillStyle = '#0d1015';
      ctx.fillRect(0, 0, size, size);

      // Subtle radar rings
      ctx.strokeStyle = '#2d384b';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(64, 64, 48, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = accent;
      ctx.lineWidth = 5;
      if (bucket === 'forecast') {
        // Forecast crosshair emblem
        ctx.beginPath();
        ctx.arc(64, 64, 28, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(64, 24); ctx.lineTo(64, 44);
        ctx.moveTo(64, 84); ctx.lineTo(64, 104);
        ctx.moveTo(24, 64); ctx.lineTo(44, 64);
        ctx.moveTo(84, 64); ctx.lineTo(104, 64);
        ctx.stroke();
        ctx.fillStyle = accent;
        ctx.beginPath();
        ctx.arc(64, 64, 7, 0, Math.PI * 2);
        ctx.fill();
      } else if (bucket === 'watched') {
        // Watched target ring + inner dot
        ctx.beginPath();
        ctx.arc(64, 64, 28, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = accent;
        ctx.beginPath();
        ctx.arc(64, 64, 12, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // Escalation / Critical / Front alert triangle
        ctx.fillStyle = accent;
        ctx.beginPath();
        ctx.moveTo(64, 30);
        ctx.lineTo(96, 88);
        ctx.lineTo(32, 88);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#0d1015';
        ctx.fillRect(60, 49, 8, 20);
        ctx.fillRect(60, 74, 8, 7);
      }

      const uri = canvas.toDataURL('image/png');
      _notifIconCache.set(bucket, uri);
      return uri;
    } catch {
      return fallback;
    }
  }

  function formatDesktopNotification(alert) {
    const a = normalizeAlert(alert) || {};
    const delta = formatAlertDelta(a);
    const titleText = a.eventTitle || a.name || 'Situation update';
    if (a.kind === 'forecast') {
      const isDue = a.forecastReason === 'due';
      const head = isDue ? 'GAM · FORECAST DUE' : 'GAM · FORECAST UPDATE';
      const detail = isDue
        ? `Ready to resolve: ${titleText}`
        : a.latestHeadline
          ? `${titleText} — ${a.latestHeadline}`
          : `${titleText} (${delta})`;
      return { title: head, body: detail, kind: 'forecast', tag: a.id };
    }
    if (a.kind === 'new-critical') {
      return {
        title: `GAM · CRITICAL (${delta})`,
        body: [titleText, a.region, a.type].filter(Boolean).join(' · '),
        kind: 'new-critical',
        tag: a.id,
      };
    }
    if (a.kind === 'front-promoted') {
      const isRetal = a.frontKind === 'retaliation';
      return {
        title: isRetal ? 'GAM · RETALIATORY FRONT' : 'GAM · COUNTER-OFFENSIVE FRONT',
        body: [a.storylineLabel || a.name, titleText].filter(Boolean).join(' — '),
        kind: 'front-promoted',
        tag: a.id,
      };
    }
    if (a.kind === 'watched') {
      return {
        title: `GAM · WATCHED${a.watchLabel ? ' (' + a.watchLabel + ')' : ''}`,
        body: [titleText, delta].filter(Boolean).join(' · '),
        kind: 'watched',
        tag: a.id,
      };
    }
    return {
      title: `GAM · ESCALATION (${delta})`,
      body: [titleText, a.region, a.type].filter(Boolean).join(' · '),
      kind: 'escalation',
      tag: a.id,
    };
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
        badge: '◎ FORECAST UPDATE',
        cssClass: 'kind-watched',
        toastClass: 'toast-watched',
        prefix: 'FORECAST',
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
    ALERT_FRESHNESS_MS,
    SENSOR_ALERT_FRESHNESS_MS,
    clampVolume,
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
    buildFaviconPngDataUri,
    renderNotificationIconDataUri,
    formatDesktopNotification,
    parseDeepLink,
    buildDeepLinkUrl,
    describeAlertKind,
    formatAlertDelta,
  };
})();

if (typeof window !== 'undefined') window.Notifications = Notifications;
if (typeof module !== 'undefined') module.exports = Notifications;
