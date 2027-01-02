'use strict';

(function () {
  // ── Dual-Mode Transport Configuration ──────────────────────────────────────
  const CONFIGURED_API = (typeof window.MONITOR_API_URL === 'string' ? window.MONITOR_API_URL : '').replace(/\/+$/, '');
  const IS_GITHUB_PAGES = location.hostname.endsWith('github.io') || location.protocol === 'file:';
  const API_BASE = CONFIGURED_API || (IS_GITHUB_PAGES ? '' : location.origin);
  let useStaticSnapshot = IS_GITHUB_PAGES && !CONFIGURED_API;
  let ws = null;
  let wsConnected = false;
  let wsRetryMs = 3000;
  let wsRetryTimer = null;

  function apiUrl(endpoint, snapshot = useStaticSnapshot) {
    if (snapshot) {
      if (endpoint === '/api/activities') return './data/activities.json';
      if (endpoint === '/api/news') return './data/news.json';
      if (endpoint === '/api/escalations') return './data/escalations.json';
      if (endpoint === '/api/health') return './data/health.json';
      return null;
    }
    return API_BASE ? `${API_BASE}${endpoint}` : endpoint;
  }

  function wsUrl() {
    if (!API_BASE) return null;
    try {
      const u = new URL(API_BASE);
      u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
      u.pathname = '/ws';
      return u.href;
    } catch { return null; }
  }

  // ── Constants & Helpers ────────────────────────────────────────────────────
  const CATEGORIES = [
    'Armed Conflict',
    'Terrorism & Insurgency',
    'Military Operations',
    'Geopolitical Tension',
    'Diplomacy', 'Policy',
    'Civil Unrest',
    'Humanitarian Crisis',
    'Disaster',
  ];

  const KINSHIP = {
    'KIN:KINETIC': new Set(['Armed Conflict', 'Terrorism & Insurgency', 'Military Operations']),
    'KIN:STATECRAFT': new Set(['Geopolitical Tension', 'Diplomacy', 'Policy', 'Civil Unrest']),
    'KIN:CRISIS': new Set(['Humanitarian Crisis', 'Disaster']),
  };

  const THEATERS = [
    { id: 'global', label: 'Global', center: null, k: 1 },
    { id: 'mena', label: 'Middle East', center: [44, 28], k: 3.8 },
    { id: 'europe', label: 'Europe', center: [22, 50], k: 3.4 },
    { id: 'africa', label: 'Africa', center: [20, 6], k: 2.5 },
    { id: 'apac', label: 'Asia-Pacific', center: [110, 18], k: 2.4 },
    { id: 'americas', label: 'Americas', center: [-78, 12], k: 2.1 },
  ];

  const PRECISION_LABELS = {
    'verified-sensor': 'Verified Sensor',
    'verified-agency': 'Verified Agency',
    'geonames-city': 'City Precision',
    'subnational-theater': 'Subnational Theater',
    'maritime-theater': 'Maritime Theater',
    'place-candidate': 'Geocoded Place',
    'country-approximate': 'Country Centroid',
    unknown: 'Location Uncertain',
  };

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
  }

  function safeUrl(value) {
    try {
      const u = new URL(value);
      return (u.protocol === 'https:' || u.protocol === 'http:') ? u.href : '#';
    } catch { return '#'; }
  }

  function sevColor(score) {
    const n = Number(score) || 0;
    if (n >= 7.5) return 'var(--crit)';
    if (n >= 4.5) return 'var(--elev)';
    return 'var(--mon)';
  }

  function statusBucket(act) {
    if (act.evidenceState !== 'confirmed') return 'developing';
    if ((act.score || 0) >= 7.5) return 'critical';
    if ((act.score || 0) >= 4.5) return 'elevated';
    return 'monitoring';
  }

  function relativeTime(iso) {
    if (!iso) return '—';
    const ms = Date.now() - Date.parse(iso);
    if (!Number.isFinite(ms)) return '—';
    if (ms < 60000) return 'now';
    const mins = Math.floor(ms / 60000);
    if (mins < 60) return `${mins}m`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 48) return `${hrs}h`;
    return `${Math.floor(hrs / 24)}d`;
  }

  function formatRelativeAgo(iso, fallback = '—') {
    const r = relativeTime(iso);
    if (r === '—') return fallback;
    return r === 'now' ? 'just now' : `${r} ago`;
  }

  function haversineKm(lat1, lng1, lat2, lng2) {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLng = (lng2 - lng1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) ** 2 +
      Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function formatCoords(lat, lng) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return 'Unpinned';
    const ns = lat >= 0 ? 'N' : 'S';
    const ew = lng >= 0 ? 'E' : 'W';
    return `${Math.abs(lat).toFixed(2)}°${ns}, ${Math.abs(lng).toFixed(2)}°${ew}`;
  }

  // ── Application State ──────────────────────────────────────────────────────
  const LAYOUT_KEY = 'gam:ui:layout:v1';
  function loadLayoutPrefs() {
    try {
      const raw = JSON.parse(localStorage.getItem(LAYOUT_KEY) || '{}');
      return { leftCollapsed: Boolean(raw.leftCollapsed), rightCollapsed: Boolean(raw.rightCollapsed) };
    } catch {
      return { leftCollapsed: false, rightCollapsed: false };
    }
  }
  const initialLayout = loadLayoutPrefs();
  const Notif = typeof Notifications !== 'undefined' ? Notifications : window.Notifications;
  const SitrepApi = typeof Sitrep !== 'undefined' ? Sitrep : window.Sitrep;
  const IS_DEBUG_MODE = new URLSearchParams(location.search).get('debug') === '1';
  const BASE_TITLE = document.title || 'Global Activity Monitor — OSINT Watch Floor';
  const alertCooldown = Notif.createCooldownTracker();
  const state = {
    activities: [],
    news: [],
    escalations: [],
    localAlerts: Notif.loadLocalAlerts(),
    notifPrefs: Notif.loadPrefs(),
    watchlist: Notif.loadWatchlist(),
    unseenAlertIds: new Set(),
    bgUnreadCount: 0,
    bgUnreadUrgent: false,
    catchUp: null,
    initialEscalationsHandled: false,
    ackPendingClose: false,
    prevActivityIndex: null,
    pendingDeepLink: Notif.parseDeepLink(location.search),
    envelope: null,
    evidenceTab: 'ALL', // Default ALL per user preference
    incidentScope: 'all', // 'all' | 'standalone' | 'site' (used in Incidents view)
    statusFilter: null,
    category: 'ALL',
    search: '',
    selectedId: null,
    selectedStoryId: null,
    dossierMode: 'incident', // 'incident' | 'sitrep'
    sitrepFilter: null, // { kind, label, incidentIds: Set<string> } | null
    adsbCache: new Map(), // `${storyId}:${radiusKm}` -> { fetchedAtMs, data }
    adsbRadiusKm: 550,
    adsbPlotOnMap: false,
    adsbLoadingKey: null,
    rightTab: 'wire',
    wireFilter: 'all',
    mobileTab: 'situations',
    theater: 'global',
    leftCollapsed: initialLayout.leftCollapsed,
    rightCollapsed: initialLayout.rightCollapsed,
    spiderClusterKey: null,
    trendCache: new Map(),
  };

  // ── DOM References ─────────────────────────────────────────────────────────
  const el = {
    appFavicon: document.getElementById('appFavicon'),
    workspace: document.getElementById('workspace'),
    statusBeacon: document.getElementById('statusBeacon'),
    topCounters: document.getElementById('topCounters'),
    telemetryBtn: document.getElementById('telemetryBtn'),
    modeDot: document.getElementById('modeDot'),
    modeLabel: document.getElementById('modeLabel'),
    telemetryPopover: document.getElementById('telemetryPopover'),
    telVersion: document.getElementById('telVersion'),
    telemetryBody: document.getElementById('telemetryBody'),
    telemetrySources: document.getElementById('telemetrySources'),
    alertBtn: document.getElementById('alertBtn'),
    soundQuickBtn: document.getElementById('soundQuickBtn'),
    alertCount: document.getElementById('alertCount'),
    escalationTickerText: document.getElementById('escalationTickerText'),
    toastStack: document.getElementById('toastStack'),
    alertPopover: document.getElementById('alertPopover'),
    alertList: document.getElementById('alertList'),
    markAllReadBtn: document.getElementById('markAllReadBtn'),
    soundToggleBtn: document.getElementById('soundToggleBtn'),
    soundVolumeSlider: document.getElementById('soundVolumeSlider'),
    soundVolumeVal: document.getElementById('soundVolumeVal'),
    testPingBtn: document.getElementById('testPingBtn'),
    notifToggleBtn: document.getElementById('notifToggleBtn'),
    desktopModeBtn: document.getElementById('desktopModeBtn'),
    forecastPingBtn: document.getElementById('forecastPingBtn'),
    alertScopeBar: document.getElementById('alertScopeBar'),
    watchlistBar: document.getElementById('watchlistBar'),
    catchUpBanner: document.getElementById('catchUpBanner'),
    utcClock: document.getElementById('utcClock'),
    incidentScopeBar: document.getElementById('incidentScopeBar'),
    evidenceTabs: document.getElementById('evidenceTabs'),
    searchInput: document.getElementById('searchInput'),
    categorySelect: document.getElementById('categorySelect'),
    situationList: document.getElementById('situationList'),
    collapseLeftBtn: document.getElementById('collapseLeftBtn'),
    reopenLeftBtn: document.getElementById('reopenLeftBtn'),
    reopenRightBtn: document.getElementById('reopenRightBtn'),
    reopenDossierDot: document.getElementById('reopenDossierDot'),
    mapStage: document.getElementById('mapStage'),
    theaterBar: document.getElementById('theaterBar'),
    worldSvg: document.getElementById('worldSvg'),
    mapTooltip: document.getElementById('mapTooltip'),
    zoomInBtn: document.getElementById('zoomInBtn'),
    zoomOutBtn: document.getElementById('zoomOutBtn'),
    zoomResetBtn: document.getElementById('zoomResetBtn'),
    intelRail: document.getElementById('intelRail'),
    mobileWireToggle: document.getElementById('mobileWireToggle'),
    closeTabletRail: document.getElementById('closeTabletRail'),
    tabDossier: document.getElementById('tabDossier'),
    tabDossierLabel: document.getElementById('tabDossierLabel'),
    tabWire: document.getElementById('tabWire'),
    dossierIndicator: document.getElementById('dossierIndicator'),
    wireCountBadge: document.getElementById('wireCountBadge'),
    dossierView: document.getElementById('dossierView'),
    wireView: document.getElementById('wireView'),
    wireFilterAll: document.getElementById('wireFilterAll'),
    wireFilterLinked: document.getElementById('wireFilterLinked'),
    wireList: document.getElementById('wireList'),
    mobileTabs: document.getElementById('mobileTabs'),
    mSitCount: document.getElementById('mSitCount'),
    mWireCount: document.getElementById('mWireCount'),
  };

  // ── D3 Map Engine (ResizeObserver fitExtent + Screen-Space Clustering) ────
  let mapW = 800, mapH = 440;
  let projection = d3.geoNaturalEarth1();
  let pathGen = d3.geoPath(projection);
  let zoomTransform = d3.zoomIdentity;
  let spiderOpenedTransform = null;
  let worldFeatures = null;
  let worldBorders = null;
  let mapReady = false;

  const svg = d3.select('#worldSvg');
  const viewportG = d3.select('#mapViewport');
  const aircraftG = d3.select('#aircraftLayer');
  const pinsG = d3.select('#pinsLayer');

  const zoomBehavior = d3.zoom()
    .scaleExtent([1, 8])
    .on('zoom', event => {
      zoomTransform = event.transform;
      viewportG.attr('transform', zoomTransform.toString());
      // Only collapse spiderfy on an intentional zoom or >14px pan — NEVER on 1-2px trackpad click jitter!
      if (event.sourceEvent && state.spiderClusterKey && spiderOpenedTransform) {
        const scaleChanged = Math.abs(zoomTransform.k - spiderOpenedTransform.k) > 0.02;
        const pannedFar = Math.hypot(zoomTransform.x - spiderOpenedTransform.x, zoomTransform.y - spiderOpenedTransform.y) > 14;
        if (scaleChanged || pannedFar) {
          state.spiderClusterKey = null;
          spiderOpenedTransform = null;
        }
      }
      renderPins();
    });

  svg.call(zoomBehavior);

  svg.on('click', event => {
    if (!event.target.closest('[data-pin],[data-cluster],[data-spider-close]') && state.spiderClusterKey) {
      state.spiderClusterKey = null;
      spiderOpenedTransform = null;
      renderPins();
    }
  });

  function resizeMap() {
    const rect = el.mapStage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    mapW = Math.max(320, Math.round(rect.width));
    mapH = Math.max(220, Math.round(rect.height));
    svg.attr('viewBox', `0 0 ${mapW} ${mapH}`);
    projection = d3.geoNaturalEarth1().fitExtent([[14, 44], [mapW - 14, mapH - 42]], { type: 'Sphere' });
    pathGen = d3.geoPath(projection);
    zoomBehavior.translateExtent([[0, 0], [mapW, mapH]]);
    if (mapReady) {
      drawBaseMap();
      renderPins();
    }
  }

  function drawBaseMap() {
    d3.select('#spherePath').datum({ type: 'Sphere' }).attr('d', pathGen);
    d3.select('#graticulePath').datum(d3.geoGraticule10()).attr('d', pathGen);
    if (worldFeatures) {
      d3.select('#countriesLayer')
        .selectAll('path.country-path')
        .data(worldFeatures)
        .join('path')
        .attr('class', 'country-path')
        .attr('d', pathGen);
    }
    if (worldBorders) {
      d3.select('#bordersPath').datum(worldBorders).attr('d', pathGen);
    }
  }

  async function initMap() {
    resizeMap();
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(() => resizeMap()).observe(el.mapStage);
    } else {
      window.addEventListener('resize', resizeMap);
    }

    let topo = null;
    try {
      topo = await d3.json('./assets/world-110m.json');
    } catch {
      try {
        topo = await d3.json('https://cdn.jsdelivr.net/npm/world-atlas@2/countries-110m.json');
      } catch (err) {
        console.warn('[map] Failed to load world topology:', err);
      }
    }
    if (topo && topo.objects && topo.objects.countries) {
      const fc = topojson.feature(topo, topo.objects.countries);
      worldFeatures = fc.features.filter(f => String(f.id) !== '010' && String(f.id) !== '10');
      worldBorders = topojson.mesh(topo, topo.objects.countries, (a, b) => a !== b);
      mapReady = true;
      drawBaseMap();
      renderPins();
    }
  }

  function zoomToLonLat(lng, lat, k = 3.8) {
    const pt = projection([lng, lat]);
    if (!pt) return;
    const clampedK = Math.max(1, Math.min(8, k));
    const tx = mapW / 2 - pt[0] * clampedK;
    const ty = mapH / 2 - pt[1] * clampedK;
    const t = d3.zoomIdentity.translate(tx, ty).scale(clampedK);
    svg.transition().duration(360).ease(d3.easeCubicOut).call(zoomBehavior.transform, t);
  }

  function fitTheaterBounds(bounds) {
    if (!bounds || !mapReady) return;
    const sw = projection([bounds.minLng, bounds.minLat]);
    const ne = projection([bounds.maxLng, bounds.maxLat]);
    if (!sw || !ne) return;
    const dx = Math.abs(ne[0] - sw[0]);
    const dy = Math.abs(ne[1] - sw[1]);
    const cx = (sw[0] + ne[0]) / 2;
    const cy = (sw[1] + ne[1]) / 2;
    let k = 3.8;
    if (dx > 6 || dy > 6) {
      k = Math.min((mapW * 0.68) / Math.max(dx, 24), (mapH * 0.64) / Math.max(dy, 24));
      k = Math.max(2.1, Math.min(5.2, k));
    }
    const tx = mapW / 2 - cx * k;
    const ty = mapH / 2 - cy * k;
    state.theater = 'custom';
    renderTheaterBar();
    svg.transition().duration(360).ease(d3.easeCubicOut).call(zoomBehavior.transform, d3.zoomIdentity.translate(tx, ty).scale(k));
  }

  function resetZoom() {
    state.theater = 'global';
    state.spiderClusterKey = null;
    renderTheaterBar();
    svg.transition().duration(320).ease(d3.easeCubicOut).call(zoomBehavior.transform, d3.zoomIdentity);
  }

  // ── Filtering & Selection ──────────────────────────────────────────────────
  function visibleQueue() {
    const queue = state.evidenceTab === 'PENDING' ? 'pending' : state.evidenceTab === 'WATCH' ? 'watch' : 'active';
    return state.activities.filter(a => (a.visibility || 'active') === queue);
  }

  function getFilteredActivities() {
    return visibleQueue().filter(act => {
      if (state.evidenceTab === 'CONFIRMED' && act.evidenceState !== 'confirmed') return false;
      if (state.evidenceTab === 'DEVELOPING' && act.evidenceState === 'confirmed') return false;
      if (state.statusFilter && statusBucket(act) !== state.statusFilter) return false;
      if (state.category !== 'ALL') {
        if (KINSHIP[state.category]) {
          if (!KINSHIP[state.category].has(act.type)) return false;
        } else if (act.type !== state.category) {
          return false;
        }
      }
      if (state.search) {
        const q = state.search.toLowerCase();
        const hay = `${act.theater?.name || ""} ${act.storyline?.label || ""} ${act.eventTitle || ''} ${act.region || ''} ${act.name || ''} ${act.type || ''} ${act.brief || act.description || ''} ${(act.parties || []).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function selectSituation(id, { focusMap = false, openDrawer = true, updateUrl = true } = {}) {
    const act = state.activities.find(a => a.id === id);
    if (!act) return;
    if (!visibleQueue().includes(act)) {
      state.evidenceTab = act.visibility === 'pending' ? 'PENDING' : act.visibility === 'watch' ? 'WATCH' : 'ALL';
      state.statusFilter = null;
      renderLeftControls();
      renderTopBar();
    }
    if (viewMode.value === 'incident' && state.incidentScope !== 'all' && !filterByIncidentScope([act]).length) {
      state.incidentScope = 'all';
    }
    state.selectedId = act.id;
    state.selectedStoryId = act.storyline?.id || null;
    state.dossierMode = 'incident';
    state.sitrepFilter = null;
    state.rightTab = 'dossier';
    if (updateUrl && typeof history !== 'undefined' && typeof history.replaceState === 'function') {
      try {
        history.replaceState(null, '', Notif.buildDeepLinkUrl(location.href, act.id));
      } catch { /* ignore file:// or restricted origin */ }
    }
    if (window.innerWidth <= 899) {
      setMobileTab('dossier');
    } else if (openDrawer) {
      setRightCollapsed(false);
    }
    if (focusMap && Number.isFinite(act.lat) && Number.isFinite(act.lng)) {
      state.theater = 'custom';
      renderTheaterBar();
      zoomToLonLat(act.lng, act.lat, Math.max(zoomTransform.k, 3.6));
    }
    renderSituationList();
    renderPins();
    renderRightRail();
    loadTrendIfAvailable(act);
  }

  function isKineticStoryId(storyId) {
    if (!storyId || !SitrepApi) return false;
    const members = state.activities.filter(a => a.storyline?.id === storyId);
    return SitrepApi.isKineticStoryline(members);
  }

  function selectStorySitrep(storyId, { focusMap = true, openDrawer = true } = {}) {
    if (!storyId || !SitrepApi) return;
    const members = state.activities.filter(a => a.storyline?.id === storyId);
    if (!members.length) return;
    const lead = members.find(a => a.id === a.storyline?.leadId) || members[0];
    if (!SitrepApi.isKineticStoryline(members)) {
      selectSituation(lead.id, { focusMap, openDrawer });
      return;
    }
    const switchingStory = state.selectedStoryId !== storyId;
    if (switchingStory) {
      state.adsbPlotOnMap = false;
      state.sitrepFilter = null;
    }
    state.selectedStoryId = storyId;
    if (!state.selectedId || !members.some(m => m.id === state.selectedId)) {
      state.selectedId = lead.id;
    }
    state.dossierMode = 'sitrep';
    state.rightTab = 'dossier';
    if (window.innerWidth <= 899) {
      setMobileTab('dossier');
    } else if (openDrawer) {
      setRightCollapsed(false);
    }
    const sitrep = SitrepApi.buildTheaterSitrep(storyId, state.activities, { now: state.envelope?.lastFetch || new Date().toISOString() });
    if (focusMap && sitrep?.bounds) {
      fitTheaterBounds(sitrep.bounds);
    }
    renderSituationList();
    renderPins();
    renderRightRail();
    if (sitrep) loadAdsbForSitrep(sitrep);
  }

  // ── Rendering: Zone 1 (Top Command Bar & Telemetry) ────────────────────────
  function renderTopBar() {
    const counts = { critical: 0, elevated: 0, monitoring: 0, developing: 0 };
    for (const a of visibleQueue()) counts[statusBucket(a)]++;

    const defs = [
      { key: 'critical', label: `${counts.critical} Critical`, color: 'var(--crit)' },
      { key: 'elevated', label: `${counts.elevated} Elevated`, color: 'var(--elev)' },
      { key: 'monitoring', label: `${counts.monitoring} Monitoring`, color: 'var(--mon)' },
      { key: 'developing', label: `${counts.developing} Developing`, color: 'var(--text-3)' },
    ];
    el.topCounters.innerHTML = defs.map(d => `
      <button type="button" class="counter-pill ${state.statusFilter === d.key ? 'active' : ''}" data-status="${d.key}">
        <span class="counter-dot" style="background:${d.color}"></span>
        <span>${d.label}</span>
      </button>
    `).join('');

    // Mode pill & beacon
    const env = state.envelope;
    const src = useStaticSnapshot ? 'snapshot' : (env?.source || 'bootstrap');
    let label = 'CONNECTING';
    let dotClass = '';
    if (useStaticSnapshot) {
      label = wsConnected ? 'SNAPSHOT · SYNCING' : `SNAPSHOT · ${relativeTime(env?.lastFetch)}`;
      dotClass = 'snapshot';
    } else if (src === 'live' && env?.health?.preliminary) {
      label = 'PRELIMINARY';
      dotClass = 'partial';
    } else if (src === 'live') {
      label = wsConnected ? 'LIVE · WS' : 'LIVE · POLL';
      dotClass = '';
    } else if (src === 'bootstrap') {
      label = 'WARMING UP';
      dotClass = 'partial';
    } else if (src === 'stale' || src === 'partial') {
      label = `${src.toUpperCase()} · ${relativeTime(env?.lastFetch)}`;
      dotClass = src;
    } else if (src === 'failed') {
      label = 'DEGRADED';
      dotClass = 'failed';
    }
    el.modeLabel.textContent = label;
    el.modeDot.className = `mode-dot ${dotClass}`;
    el.statusBeacon.className = `beacon ${dotClass}`;

    // Telemetry popover details
    el.telVersion.textContent = env?.pipelineVersion || 'evidence-v1';
    const p = env?.health?.providers || {};
    const triage = env?.health?.triage || {};
    const rssStr = p.rss ? `${p.rss.ok}/${p.rss.total} OK` : '—';
    const crisisStr = p.crisis ? `${p.crisis.ok}/${p.crisis.total} OK` : '—';
    const gdeltStr = p.gdelt ? `${p.gdelt.ok}/${p.gdelt.total} OK` : '—';
    const transportStr = useStaticSnapshot
      ? './data/*.json (Pages Snapshot)'
      : wsConnected ? `WebSocket (${API_BASE || location.origin})` : `REST Poll (${API_BASE || location.origin})`;
    const classifierStr = env?.classifier || (triage.enabled ? `hybrid:${triage.model}` : 'rules');

    const offlineInfo = env?.health?.offlineAlerts || null;
    const offlineChannels = Array.isArray(offlineInfo?.channels) && offlineInfo.channels.length
      ? `${offlineInfo.channels.join(' · ')} · Atom`
      : 'Atom RSS';
    const atomHref = useStaticSnapshot ? './alerts.xml' : (apiUrl('/api/alerts.xml', false) || './alerts.xml');

    el.telemetryBody.innerHTML = `
      <dt>Transport</dt><dd>${escapeHtml(transportStr)}</dd>
      <dt>Last Scan</dt><dd>${escapeHtml(formatRelativeAgo(env?.lastFetch))}</dd>
      <dt>News &amp; OSINT</dt><dd>${escapeHtml(rssStr)}</dd>
      <dt>Crisis Agencies</dt><dd>${escapeHtml(crisisStr)}</dd>
      <dt>GDELT Doc</dt><dd>${escapeHtml(gdeltStr)}</dd>
      ${env?.health?.cacheSince ? `<dt>Cache tracked since</dt><dd>${escapeHtml(env.health.cacheSince)}</dd>` : ''}
      <dt>Classifier</dt><dd>${escapeHtml(classifierStr)}</dd>
      <dt>Offline Alerts</dt><dd>${escapeHtml(offlineChannels)} · <a class="wire-link" href="${escapeHtml(atomHref)}" target="_blank" rel="noopener noreferrer">alerts.xml ↗</a></dd>
      ${IS_DEBUG_MODE ? auditTelemetry(env?.health?.audit, triage) : ''}
      <dt>Situations</dt><dd>${state.activities.length} total</dd>
    `;
    renderTelemetrySources(env);

    // Top-Center Escalation Ticker, Watchlist Chips, Catch-Up Digest & Popover
    renderAlertCenter();
  }

  function renderTelemetrySources(env) {
    if (!el.telemetrySources) return;
    const feeds = Array.isArray(env?.health?.news?.feedDetails) ? env.health.news.feedDetails : [];
    const rawSources = Array.isArray(env?.health?.sources) ? env.health.sources : [];
    const agencies = rawSources.filter(s => s.id?.startsWith('crisis:')).map(s => ({
      name: s.id.replace(/^crisis:/, '').toUpperCase(),
      region: 'Crisis Agencies',
      kind: 'agency',
      status: s.status || 'ok',
      count: s.count ?? 0,
    }));
    const gdelt = rawSources.filter(s => s.id?.startsWith('doc:') || s.id?.startsWith('geo:')).map(s => ({
      name: s.id.replace(/^(?:doc|geo):/, 'GDELT '),
      region: 'Open-Web Discovery',
      kind: 'web',
      status: s.status || 'ok',
      count: s.count ?? 0,
    }));
    const all = [...feeds, ...agencies, ...gdelt];
    if (!all.length) { el.telemetrySources.innerHTML = ''; return; }
    const okN = all.filter(s => ['ok', 'not-modified', 'cached-cadence'].includes(s.status)).length;
    const byRegion = new Map();
    for (const s of all) {
      const reg = s.region || 'Other';
      if (!byRegion.has(reg)) byRegion.set(reg, []);
      byRegion.get(reg).push(s);
    }
    const wasOpen = el.telemetrySources.querySelector('details')?.open;
    el.telemetrySources.innerHTML = `
      <details class="telemetry-sources" ${wasOpen ? 'open' : ''}>
        <summary>Active Sources (${okN}/${all.length} OK)</summary>
        <div class="telemetry-source-groups">
          ${[...byRegion.entries()].map(([reg, list]) => `
            <div class="tel-src-group">
              <div class="tel-src-region">${escapeHtml(reg)}</div>
              ${list.map(s => {
                const dot = ['ok', 'not-modified', 'cached-cadence'].includes(s.status) ? 'ok'
                  : s.status === 'cached-fallback' || s.status === 'rate-limited' ? 'warn' : 'fail';
                const countStr = s.status === 'failed' ? 'err' : s.status === 'rate-limited' ? '429' : String(s.count ?? 0);
                return `<div class="tel-src-row">
                  <span class="tel-src-name"><i class="tel-dot ${dot}"></i>${escapeHtml(s.name)}</span>
                  <span class="tel-src-meta">${s.kind === 'osint' ? '<em class="tel-osint">OSINT</em> ' : ''}${escapeHtml(countStr)}</span>
                </div>`;
              }).join('')}
            </div>`).join('')}
        </div>
      </details>`;
  }

  function getAllAlerts() {
    return Notif.mergeAlerts(state.escalations, state.localAlerts).slice(0, 60);
  }

  function getVisibleAlerts() {
    return getAllAlerts().filter(a => Notif.matchesPrefs(a, state.notifPrefs, state.watchlist));
  }

  function speakerSvgMarkup(on) {
    return on
      ? '<polygon points="2.5,6 5.5,6 9,3 9,13 5.5,10 2.5,10" fill="currentColor" stroke="none"/><path d="M11.3 5.3a3.6 3.6 0 0 1 0 5.4"/><path d="M13.3 3.4a6.2 6.2 0 0 1 0 9.2"/>'
      : '<polygon points="2.5,6 5.5,6 9,3 9,13 5.5,10 2.5,10" fill="currentColor" stroke="none"/><line x1="11.2" y1="5.8" x2="14.5" y2="10.2"/><line x1="14.5" y1="5.8" x2="11.2" y2="10.2"/>';
  }

  function syncNotificationControls() {
    const soundOn = state.notifPrefs.soundEnabled;
    if (el.soundQuickBtn) {
      el.soundQuickBtn.classList.toggle('armed', soundOn);
      el.soundQuickBtn.setAttribute('aria-pressed', String(soundOn));
      el.soundQuickBtn.title = soundOn
        ? 'Watch-floor sound armed — click to mute'
        : 'Watch-floor sound off — click to arm audio';
      const svgEl = el.soundQuickBtn.querySelector('svg');
      if (svgEl) svgEl.innerHTML = speakerSvgMarkup(soundOn);
    }
    if (el.soundToggleBtn) {
      el.soundToggleBtn.textContent = soundOn ? 'Sound: On' : 'Sound: Off';
      el.soundToggleBtn.classList.toggle('active', soundOn);
      el.soundToggleBtn.setAttribute('aria-pressed', String(soundOn));
    }
    const volPct = Math.round((state.notifPrefs.volume ?? 0.75) * 100);
    if (el.soundVolumeSlider) el.soundVolumeSlider.value = String(volPct);
    if (el.soundVolumeVal) el.soundVolumeVal.textContent = `${volPct}%`;
    if (el.forecastPingBtn) {
      const fp = state.notifPrefs.forecastPings;
      el.forecastPingBtn.classList.toggle('active', fp);
      el.forecastPingBtn.setAttribute('aria-pressed', String(fp));
    }
    if (el.notifToggleBtn) {
      if (typeof Notification === 'undefined') {
        el.notifToggleBtn.classList.add('hidden');
        el.desktopModeBtn?.classList.add('hidden');
      } else {
        el.notifToggleBtn.classList.remove('hidden');
        const denied = Notification.permission === 'denied';
        const desktopOn = state.notifPrefs.desktopEnabled && Notification.permission === 'granted';
        el.notifToggleBtn.textContent = denied ? 'Desktop: Blocked' : desktopOn ? 'Desktop: On' : 'Desktop: Off';
        el.notifToggleBtn.classList.toggle('active', desktopOn);
        el.notifToggleBtn.setAttribute('aria-pressed', String(desktopOn));
        el.notifToggleBtn.disabled = denied;
        if (el.desktopModeBtn) {
          el.desktopModeBtn.classList.toggle('hidden', !desktopOn);
          const isAlways = state.notifPrefs.desktopMode !== 'background';
          el.desktopModeBtn.textContent = isAlways ? 'Slide: Always' : 'Slide: Bg only';
          el.desktopModeBtn.classList.toggle('active', isAlways);
        }
      }
    }
    if (el.alertScopeBar) {
      el.alertScopeBar.querySelectorAll('[data-alert-scope]').forEach(btn => {
        const active = btn.getAttribute('data-alert-scope') === state.notifPrefs.scope;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
    }
    if (el.markAllReadBtn) {
      el.markAllReadBtn.classList.toggle('hidden', state.unseenAlertIds.size === 0);
    }
  }

  function renderAlertCenter() {
    syncNotificationControls();
    const visible = getVisibleAlerts();
    const unseenVisible = visible.filter(a => state.unseenAlertIds.has(a.id));
    const hasUrgentUnseen = unseenVisible.some(Notif.isUrgentAlert);
    const badgeCount = unseenVisible.length > 0 ? unseenVisible.length : visible.length;

    el.alertCount.textContent = String(badgeCount);
    el.alertBtn.classList.toggle('has-alerts', visible.length > 0);
    el.alertBtn.classList.toggle('has-unread', unseenVisible.length > 0);
    el.alertBtn.classList.toggle('has-urgent', hasUrgentUnseen);

    // Watchlist chip strip
    if (el.watchlistBar) {
      if (!state.watchlist.length) {
        el.watchlistBar.innerHTML = '<div class="watchlist-hint">Watch any storyline or country (☆) for targeted alerts.</div>';
      } else {
        const watchedCountries = [...new Set(state.watchlist.filter(w => w.kind === 'country' && w.code).map(w => w.code))];
        el.watchlistBar.innerHTML = `
          <div class="watchlist-head">
            <span class="watchlist-label" style="margin:0">Watching (${state.watchlist.length})</span>
            ${watchedCountries.length ? `<button type="button" id="copyWatchEnvBtn" class="mini-btn" data-watch-env="ALERT_WATCH_COUNTRIES=${escapeHtml(watchedCountries.join(','))}" title="Copy ALERT_WATCH_COUNTRIES for Phase 2 offline push">Copy env</button>` : ''}
          </div>
          <div class="watchlist-chips">${state.watchlist.map(w => `
            <span class="watch-chip">
              <span>${w.kind === 'story' ? '◆' : '◎'} ${escapeHtml(w.label)}</span>
              <button type="button" class="watch-chip-remove" data-unwatch-kind="${escapeHtml(w.kind)}" data-unwatch-key="${escapeHtml(w.kind === 'country' ? w.code : (w.key || w.id || ''))}" aria-label="Stop watching ${escapeHtml(w.label)}">×</button>
            </span>`).join('')}</div>`;
      }
    }

    // "While You Were Away" Catch-Up Banner
    if (el.catchUpBanner) {
      if (state.catchUp && state.catchUp.missed.length > 0 && state.unseenAlertIds.size > 0) {
        const c = state.catchUp;
        el.catchUpBanner.classList.remove('hidden');
        el.catchUpBanner.innerHTML = `<span>While you were away (${escapeHtml(c.awayLabel)})</span><strong>${c.missed.length} new${c.urgentCount ? ` · ${c.urgentCount} critical` : ''}</strong>`;
      } else {
        el.catchUpBanner.classList.add('hidden');
        el.catchUpBanner.innerHTML = '';
      }
    }

    if (!visible.length) {
      const emptyMsg = state.notifPrefs.scope === 'watched'
        ? (state.watchlist.length ? 'No alerts yet for your watched storylines or countries.' : 'Watch a storyline or country (☆) to see targeted alerts here.')
        : state.notifPrefs.scope === 'critical'
          ? 'No critical (≥7.5) alerts or promoted fronts in the current window.'
          : 'No watch-floor alerts in the current window.';
      el.escalationTickerText.textContent = state.notifPrefs.scope === 'watched'
        ? 'No watched alerts'
        : state.notifPrefs.scope === 'critical'
          ? 'No critical alerts'
          : 'No active alerts';
      el.alertList.innerHTML = `<div class="empty-state">${emptyMsg}</div>`;
      return;
    }

    const latest = unseenVisible[0] || visible[0];
    const delta = Notif.formatAlertDelta(latest);
    const age = relativeTime(Notif.alertTime(latest));
    const agePart = age !== '—' ? ` · ${age}` : '';
    const leadTitle = latest.eventTitle || latest.name || latest.title || 'Alert';
    const prefix = unseenVisible.length > 0 ? `${unseenVisible.length} new · ` : '';
    el.escalationTickerText.textContent = `${prefix}${leadTitle} · ${delta}${agePart}`;

    el.alertList.innerHTML = visible.slice(0, 20).map(al => {
      const meta = Notif.describeAlertKind(al);
      const dStr = Notif.formatAlertDelta(al);
      const aStr = formatRelativeAgo(Notif.alertTime(al), 'Confirmed');
      const isNew = state.unseenAlertIds.has(al.id);
      const watchedHit = al.kind !== 'watched' && Notif.findWatchMatchForAlert(al, state.watchlist);
      const subParts = [];
      if (al.parentStoryLabel) subParts.push(`Split from ${al.parentStoryLabel}`);
      else if (al.storylineLabel && al.storylineLabel !== al.eventTitle) subParts.push(al.storylineLabel);
      if (al.type) subParts.push(al.type);
      return `
        <button type="button" class="alert-item ${meta.cssClass} ${isNew ? 'is-new' : ''}" data-alert-sit="${escapeHtml(al.situationId || '')}" data-alert-kind="${escapeHtml(al.kind || 'escalation')}">
          <div class="alert-item-top">
            <span class="alert-kind-pill ${meta.cssClass}">${escapeHtml(meta.badge)}</span>
            <span class="alert-item-right">
              ${isNew ? '<span class="alert-new-pill">NEW</span>' : ''}
              <span style="color:${sevColor(al.score)}">${escapeHtml(dStr)}</span>
              <span class="mono-muted">${escapeHtml(aStr)}</span>
            </span>
          </div>
          <div class="alert-item-title">${escapeHtml(al.eventTitle || al.name || 'Situation alert')}</div>
          ${(subParts.length || watchedHit) ? `<div class="alert-item-sub">${watchedHit ? '<span class="alert-watched-tag">WATCHED</span>' : ''}${escapeHtml(subParts.join(' · '))}</div>` : ''}
        </button>`;
    }).join('');
  }

  // ── Rendering: Zone 2 (Left Situation Feed) ────────────────────────────────
  function renderLeftControls() {
    const pool = visibleQueue();
    const total = pool.length;
    const active = state.activities.filter(a => !a.visibility || a.visibility === 'active');
    const conf = active.filter(a => a.evidenceState === 'confirmed').length;
    el.mSitCount.textContent = String(active.length);

    const tabs = [
      { id: 'ALL', label: 'Active', count: active.length },
      { id: 'CONFIRMED', label: 'Conf', count: conf },
      { id: 'DEVELOPING', label: 'Dev', count: active.length - conf },
      { id: 'WATCH', label: 'Watch', count: state.activities.filter(a => a.visibility === 'watch').length },
      { id: 'PENDING', label: 'Pending', count: state.activities.filter(a => a.visibility === 'pending').length },
    ];
    el.evidenceTabs.innerHTML = tabs.map(t => `
      <button type="button" role="tab" aria-selected="${state.evidenceTab === t.id}" class="seg-tab ${state.evidenceTab === t.id ? 'active' : ''}" data-evtab="${t.id}">
        ${t.label}<br><strong>${t.count}</strong>
      </button>
    `).join('');

    // Rebuild category select with live counts while keeping selection
    const byCat = {};
    for (const a of pool) byCat[a.type] = (byCat[a.type] || 0) + 1;
    const kinCount = k => pool.filter(a => KINSHIP[k].has(a.type)).length;
    const prev = state.category;
    el.categorySelect.innerHTML = `
      <option value="ALL">All Categories (${total})</option>
      <optgroup label="Kinship Groups">
        <option value="KIN:KINETIC">Kinetic &amp; Security (${kinCount('KIN:KINETIC')})</option>
        <option value="KIN:STATECRAFT">Statecraft &amp; Tension (${kinCount('KIN:STATECRAFT')})</option>
        <option value="KIN:CRISIS">Crisis &amp; Disaster (${kinCount('KIN:CRISIS')})</option>
      </optgroup>
      <optgroup label="OSINT Categories">
        ${CATEGORIES.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)} (${byCat[c] || 0})</option>`).join('')}
      </optgroup>
    `;
    el.categorySelect.value = prev;
  }

  // Filters apply to incidents first. A hidden lead must never reappear via a group.
  const viewMode = document.getElementById('storyMode');
  const expanded = new Set();
  const TOPIC_STOP = new Set([
    'the','a','an','in','on','of','to','and','for','with','at','as','by','is','are','was','were','be','after',
    'says','said','say','from','over','into','amid','that','this','its','it','has','have','had','will','new',
    'year','years','day','days','news','report','reports','live','updates','latest','hit','hits','near','across',
  ]);
  function topicTokens(text, excludeStr = '') {
    const exclude = new Set((String(excludeStr).toLowerCase().match(/[a-z0-9]+/g) || []));
    return new Set((String(text || '').toLowerCase().match(/[a-z0-9]+/g) || [])
      .filter(w => w.length > 2 && !TOPIC_STOP.has(w) && !exclude.has(w)));
  }
  function tokenCosine(a, b) {
    if (!a.size || !b.size) return 0;
    let hit = 0;
    for (const w of a) if (b.has(w)) hit++;
    return hit / Math.sqrt(a.size * b.size);
  }
  function groupCountryTopics(members, countryName = '') {
    const buckets = [];
    for (const item of members) {
      const text = item.headline || item.brief || '';
      const toks = topicTokens(text, countryName);
      const storyId = item.storyline?.id || null;
      const hit = buckets.find(b => {
        if (storyId && b.storyId) return storyId === b.storyId;
        if (storyId || b.storyId) return false;
        if (b.category !== item.type) return false;
        return b.items.some((other, idx) => {
          // If both incidents are in the same specific city, ignore the city name itself so two
          // unrelated events in one city (e.g. LA wildfire vs LA earthquake) never merge on location.
          if (item.region && other.region && item.region === other.region && item.region !== countryName) {
            const excl = `${countryName} ${item.region}`;
            return tokenCosine(topicTokens(text, excl), topicTokens(other.headline || other.brief || '', excl)) >= 0.18;
          }
          return tokenCosine(b.toks[idx], toks) >= 0.18;
        });
      });
      if (hit) {
        hit.items.push(item);
        hit.toks.push(toks);
      } else {
        buckets.push({
          id: storyId || item.id,
          storyId,
          category: item.type || 'Unclassified',
          storylineLabel: item.storyline?.label || null,
          items: [item],
          toks: [toks],
        });
      }
    }
    return buckets.map(b => {
      const top = b.items[0];
      const regions = [...new Set(b.items.map(x => x.region).filter(Boolean))];
      const label = b.storylineLabel
        ? `${b.storylineLabel}`
        : `${b.category}${regions.length === 1 && regions[0] !== countryName ? ' · ' + regions[0] : ''}`;
      return { id: b.id, category: b.category, label, storylineLabel: b.storylineLabel, items: b.items, topScore: Math.max(...b.items.map(x => x.rankScore || 0)) };
    }).sort((a, b) => b.topScore - a.topScore);
  }

  function storyKindBadge(story) {
    if (!story) return '';
    if (story.kind === 'counter-offensive') return '<span class="story-kind-badge kind-counter">⚔ COUNTER-OFFENSIVE FRONT</span>';
    if (story.kind === 'retaliation') return '<span class="story-kind-badge kind-counter">⚡ RETALIATORY FRONT</span>';
    if (story.kind === 'coalition') return '<span class="story-kind-badge kind-coalition">COALITION</span>';
    if (story.kind === 'actor') return '<span class="story-kind-badge kind-actor">ACTOR FRONT</span>';
    return '';
  }

  function isSiteSpecific(act) {
    if (!act || !Number.isFinite(act.lat) || !Number.isFinite(act.lng)) return false;
    const prec = act.locationPrecision || 'unknown';
    if (prec === 'unknown') return false;
    if (['geonames-city', 'subnational-theater', 'maritime-theater', 'place-candidate', 'verified-sensor'].includes(prec)) {
      return true;
    }
    const reg = String(act.region || '').trim().toLowerCase();
    const country = String(act.theater?.name || '').trim().toLowerCase();
    return Boolean(reg && country && reg !== country && !reg.includes('unverified') && !reg.includes('mentioned'));
  }

  function incidentTitle(act) {
    if (!act) return 'Unknown';
    if (act.eventTitle) return act.eventTitle;
    let t = String(act.headline || act.brief || act.region || act.name || 'Unknown')
      .replace(/^[^:]{0,80}\blive(?: updates?)?\s*:\s*(?=.{15})/i, '')
      .replace(/\s*[\(\[](?:videos?|watch|photos?)[\)\]]\s*$/gi, '')
      .trim();
    return t.length > 80 ? t.slice(0, 79).replace(/\s+\S*$/, '').trim() + '…' : t;
  }

  function formatGeoBadge(act) {
    if (!act) return { text: 'Location unverified', isSite: false };
    const isSite = isSiteSpecific(act);
    const region = (act.region || '').trim();
    const country = (act.theater?.name || '').trim();
    const isSensor = act.confidence === 'authoritative';
    const isMaritime = act.locationPrecision === 'maritime-theater';
    if (isSite && region) {
      const code = (act.theater?.code || '').trim();
      const needsCountry = country && !isMaritime && region.toLowerCase() !== country.toLowerCase() && !region.toLowerCase().includes(country.toLowerCase());
      const full = needsCountry ? `${region}, ${country}` : region;
      const place = (needsCountry && full.length > 22 && code) ? `${region}, ${code}` : full;
      return { text: `${isSensor ? '◆ ' : '◎ '}${place}`, isSite: true };
    }
    return { text: region || country || 'Location unverified', isSite: false };
  }

  function trimRedundantBrief(title, brief) {
    const cleanT = String(title || '').replace(/…$/, '').trim();
    let cleanB = String(brief || '').trim();
    if (!cleanB || !cleanT) return cleanB;
    const lowT = cleanT.toLowerCase(), lowB = cleanB.toLowerCase();
    if (lowB === lowT || (lowB.startsWith(lowT) && cleanB.length <= cleanT.length + 18)) return '';
    // If brief begins with the headline followed by a distinct second sentence, keep only the extra sentence
    const firstEnd = cleanB.search(/[.!?]\s+[A-Z]/);
    if (firstEnd > 15) {
      const leadSent = cleanB.slice(0, firstEnd + 1);
      const rest = cleanB.slice(firstEnd + 1).trim();
      if (tokenCosine(topicTokens(cleanT), topicTokens(leadSent)) >= 0.55) return rest;
    }
    if (tokenCosine(topicTokens(cleanT), topicTokens(cleanB)) >= 0.72 && cleanB.length <= cleanT.length + 32) return '';
    return cleanB;
  }

  function filterByIncidentScope(list) {
    const scope = state.incidentScope || 'all';
    if (scope === 'standalone') return list.filter(a => !a.storyline);
    if (scope === 'site') return list.filter(isSiteSpecific);
    return list;
  }

  function groupCards(list) {
    const mode = viewMode.value;
    const source = mode === 'incident' ? filterByIncidentScope(list) : list;
    const groups = new Map();
    for (const a of source) {
      if (mode === 'story') {
        if (!a.storyline) continue;
        const key = a.storyline.id;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(a);
      } else if (mode === 'country') {
        const code = a.theater?.code || (a.locationKey && a.locationKey.split(':')[0] !== 'OC' ? a.locationKey.split(':')[0] : null);
        const key = code ? 'country-' + code : 'incident-' + a.id;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(a);
      } else {
        groups.set('incident-' + a.id, [a]);
      }
    }
    return [...groups].map(([key, members]) => {
      const first = members[0];
      const lead = mode === 'story' ? members.find(a => a.id === first.storyline?.leadId) || first : first;
      const label = mode === 'country'
        ? (first.theater?.name || first.region || 'Unlocated')
        : mode === 'story'
          ? first.storyline?.label
          : incidentTitle(first);
      const topics = mode === 'country' ? groupCountryTopics(members, label || '') : null;
      return { key, members, lead, label, topics, story: mode === 'story' ? first.storyline : null };
    });
  }
  function related(act) {
    return act.storyline ? state.activities.filter(a => a.storyline?.id === act.storyline.id) : [act];
  }
  function renderStoryStep(a, selected, { showRole = false } = {}) {
    const role = a.storyline?.memberRole;
    const sub = a.storyline?.subTheater;
    const roleTag = showRole && role && role !== 'core'
      ? `<em class="role-tag role-${escapeHtml(role)}">${role === 'diplomatic' ? 'DIPLOMATIC' : 'SPILLOVER'}${sub ? ' · ' + escapeHtml(sub.toUpperCase()) : ''}</em>`
      : (showRole && sub ? `<em class="role-tag role-spillover">+ ${escapeHtml(sub.toUpperCase())}</em>` : '');
    return `<button type="button" class="story-step ${role && role !== 'core' ? 'step-spillover' : ''}" data-sit="${escapeHtml(a.id)}" aria-pressed="${a.id === selected}">
      <span>${roleTag}${escapeHtml(a.region || 'Unlocated')} · ${escapeHtml(relativeTime(a.newestEvidenceAt || a.lastChecked))} · ${escapeHtml(a.evidenceState)}</span>
      <strong>${escapeHtml(a.type)} · ${escapeHtml(a.score ?? '—')}</strong>
      ${escapeHtml(incidentTitle(a))}
    </button>`;
  }
  function timeline(members, selected, { groupRoles = false } = {}) {
    const byTime = arr => [...arr].sort((a, b) => Date.parse(b.newestEvidenceAt || 0) - Date.parse(a.newestEvidenceAt || 0));
    if (!groupRoles) {
      return byTime(members).map(a => renderStoryStep(a, selected)).join('');
    }
    const core = byTime(members.filter(a => !a.storyline?.memberRole || a.storyline.memberRole === 'core'));
    const spill = byTime(members.filter(a => a.storyline?.memberRole && a.storyline.memberRole !== 'core'));
    let html = '';
    if (core.length) {
      html += (spill.length ? `<div class="story-subhead">Core Front Developments (${core.length})</div>` : '')
        + core.map(a => renderStoryStep(a, selected, { showRole: true })).join('');
    }
    if (spill.length) {
      html += `<div class="story-subhead subhead-spillover">Spillover Sub-Theaters (${spill.length})</div>`
        + spill.map(a => renderStoryStep(a, selected, { showRole: true })).join('');
    }
    return html;
  }
  function renderCountryTopics(topics, selected) {
    return topics.map(t => `
      <div class="country-topic-group">
        <div class="story-subhead">${escapeHtml(t.label)} <span class="mono-muted">(${t.items.length})</span></div>
        ${timeline(t.items, selected)}
      </div>
    `).join('');
  }
  function storyPanel(act) {
    const story = act.storyline;
    if (!story) return '';
    const members = related(act);
    const coreN = members.filter(a => !a.storyline?.memberRole || a.storyline.memberRole === 'core').length;
    const spillN = members.length - coreN;
    const totalCount = story.count || members.length;
    const hiddenUnpinned = Math.max(0, totalCount - members.filter(m => !m.visibility || m.visibility === 'active').length);
    const fmtAgo = iso => typeof formatRelativeAgo === 'function' ? formatRelativeAgo(iso) : (relativeTime(iso) === 'now' ? 'just now' : `${relativeTime(iso)} ago`);
    const changes = story.previousType ? `Previously ${escapeHtml(story.previousType)} · ${escapeHtml(fmtAgo(story.changedAt))}` : '';
    const parentLead = story.parentStoryId
      ? state.activities.find(a => a.storyline?.id === story.parentStoryId && a.id === a.storyline.leadId) ||
        state.activities.find(a => a.storyline?.id === story.parentStoryId)
      : null;
    const childFronts = [];
    const seenChildIds = new Set();
    for (const a of state.activities) {
      if (a.storyline?.parentStoryId === story.id && !seenChildIds.has(a.storyline.id)) {
        seenChildIds.add(a.storyline.id);
        const lead = state.activities.find(x => x.storyline?.id === a.storyline.id && x.id === a.storyline.leadId) || a;
        childFronts.push({ story: a.storyline, lead });
      }
    }
    const storyWatched = typeof Notif !== 'undefined' && Notif.isWatched(state.watchlist, { kind: 'story', id: story.id, key: story.key });
    return `<section class="story-panel">
      <div class="story-panel-head">
        <div class="section-label">${escapeHtml(story.label)}</div>
        <div class="story-panel-actions">
          ${storyKindBadge(story)}
          <button type="button" class="watch-btn ${storyWatched ? 'watched' : ''}" data-watch-kind="story" data-watch-id="${escapeHtml(story.id || '')}" data-watch-key="${escapeHtml(story.key || '')}" data-watch-label="${escapeHtml(story.label || '')}" aria-pressed="${storyWatched}" title="${storyWatched ? 'Watching storyline — click to unwatch' : 'Watch storyline for alerts'}">${storyWatched ? '★ Watching' : '☆ Watch'}</button>
        </div>
      </div>
      <strong>Lead · ${escapeHtml(story.type)}</strong>
      <div class="mono-muted" style="margin:2px 0 4px">${coreN} core${spillN ? ` · ${spillN} spillover` : ''}${hiddenUnpinned ? ` (${hiddenUnpinned} unpinned)` : ''} · ${escapeHtml(story.reason)} · ${escapeHtml(fmtAgo(story.changedAt || story.since))}</div>
      ${changes ? `<div>${changes}</div>` : ''}
      ${story.pending ? `<div>Watching · ${escapeHtml(story.pending)}</div>` : ''}
      ${parentLead ? `<button type="button" class="story-rel-link" data-jump-sit="${escapeHtml(parentLead.id)}">↑ Parent Theater: ${escapeHtml(story.parentStoryLabel || parentLead.storyline?.label || 'Parent')}</button>` : ''}
      ${childFronts.length ? `<div class="story-child-fronts">
        <div class="story-subhead subhead-counter">Promoted Active Fronts (${childFronts.length})</div>
        ${childFronts.map(c => `<button type="button" class="story-rel-link rel-counter" data-jump-sit="${escapeHtml(c.lead.id)}">⚔ ${escapeHtml(c.story.label)} (${c.story.count}) →</button>`).join('')}
      </div>` : ''}
      ${members.length > 1 ? timeline(members, act.id, { groupRoles: true }) : ''}
      <button type="button" class="link-action" id="storyForecasts">Linked forecasts</button>
    </section>`;
  }
  viewMode.onchange = () => { state.incidentScope = 'all'; renderSituationList(); renderPins(); };

  function renderSituationList() {
    const mode = viewMode.value;
    const list = getFilteredActivities();
    const cards = groupCards(list);
    const standalone = list.filter(a => !a.storyline);
    const linkedCount = list.length - standalone.length;
    const countEl = document.getElementById('storyCount');
    if (el.incidentScopeBar) {
      el.incidentScopeBar.classList.toggle('hidden', mode !== 'incident');
      if (mode === 'incident') {
        const allN = list.length;
        const standN = standalone.length;
        const siteN = list.filter(isSiteSpecific).length;
        const scopes = [
          { id: 'all', label: `All ${allN}` },
          { id: 'standalone', label: `Standalone ${standN}` },
          { id: 'site', label: `Sites ${siteN}` },
        ];
        el.incidentScopeBar.innerHTML = scopes.map(sc => {
          const active = (state.incidentScope || 'all') === sc.id;
          return `<button type="button" class="scope-pill ${active ? 'active' : ''}" data-scope="${sc.id}" aria-pressed="${active}">${sc.label}</button>`;
        }).join('');
      }
    }
    if (mode === 'story') {
      countEl.textContent = `${cards.length} ${cards.length === 1 ? 'storyline' : 'storylines'} · ${linkedCount} linked`;
    } else if (mode === 'country') {
      countEl.textContent = `${cards.length} ${cards.length === 1 ? 'country' : 'countries'} · ${list.length} ${list.length === 1 ? 'incident' : 'incidents'}`;
    } else if (state.incidentScope === 'standalone') {
      countEl.textContent = `${cards.length} standalone · ${list.length} total`;
    } else if (state.incidentScope === 'site') {
      countEl.textContent = `${cards.length} site-specific · ${list.length} total`;
    } else {
      countEl.textContent = `${list.length} ${list.length === 1 ? 'incident' : 'incidents'}`;
    }

    if (!list.length) {
      el.situationList.innerHTML = `
        <div class="empty-state">
          No situations match the active filters.<br/>
          <button type="button" id="resetFiltersBtn" class="link-action" style="margin-top:8px">Reset filters</button>
        </div>`;
      return;
    }

    if (mode === 'incident' && !cards.length) {
      el.situationList.innerHTML = `
        <div class="empty-state">
          No ${state.incidentScope === 'site' ? 'site-specific' : 'standalone'} incidents match the active filters.<br/>
          <button type="button" id="resetScopeBtn" class="link-action" style="margin-top:8px">Show all ${list.length} incidents</button>
        </div>`;
      return;
    }

    if (mode === 'story' && !cards.length && standalone.length) {
      el.situationList.innerHTML = `
        <div class="empty-state">
          No multi-party storylines match the active filters.<br/>
          <button type="button" id="viewStandaloneBtn" class="link-action" style="margin-top:8px">View ${standalone.length} matching standalone ${standalone.length === 1 ? 'incident' : 'incidents'} →</button>
        </div>`;
      return;
    }

    const queueNote = state.evidenceTab === 'PENDING' ? 'Location unresolved. Awaiting more independent reporting.'
      : state.evidenceTab === 'WATCH' ? 'Location unresolved. Critical severity, multiple origins or agency reporting.' : '';

    const critStandalone = standalone.filter(a => (a.score || 0) >= 7.5);
    const standaloneBanner = mode === 'story' && standalone.length
      ? `<button type="button" id="viewStandaloneBtn" class="standalone-banner ${critStandalone.length ? 'has-crit' : ''}">
          <span>${critStandalone.length ? `⚠ ${critStandalone.length} critical · ` : ''}+ ${standalone.length} standalone ${standalone.length === 1 ? 'incident' : 'incidents'} in Incidents</span>
          <span>→</span>
        </button>`
      : '';

    el.situationList.innerHTML = (queueNote ? `<div class="queue-note">${queueNote}</div>` : '') + standaloneBanner + cards.map(({ key, members, lead: act, label, topics, story }) => {
      const selected = members.some(a => a.id === state.selectedId);
      const many = members.length > 1;
      const color = sevColor(act.score);
      const isDev = act.evidenceState !== 'confirmed';
      const isSensor = act.confidence === 'authoritative';
      const sig = act.signalBreakdown || {};
      const verLabel = isSensor
        ? '◆ VERIFIED AGENCY'
        : isDev
          ? `○ DEV · ${act.sourceDiversity || 1} src`
          : `● CONF · ${act.sourceDiversity || 2} src`;
      const momHtml = sig.isAnomalous
        ? `<span class="mom-tag mom-anomalous">⚡ SURGE ${(sig.surgeRatio || 3).toFixed(1)}×</span>`
        : sig.momentum === 'rising'
          ? '<span class="mom-tag mom-rising">↑ RISING</span>'
          : '';
      const scoreText = act.score != null ? Number(act.score).toFixed(1) : '—';
      const isIncidentMode = mode === 'incident';
      const displayTitle = label || act.region || act.name || 'Unknown';
      const rawBrief = act.brief || act.description || act.headline || '';
      const briefText = isIncidentMode ? trimRedundantBrief(displayTitle, rawBrief) : rawBrief;
      const geoBadge = isIncidentMode ? formatGeoBadge(act) : null;
      const coreN = story ? members.filter(m => !m.storyline?.memberRole || m.storyline.memberRole === 'core').length : 0;
      const spillN = story ? members.length - coreN : 0;
      const kindBadge = story ? storyKindBadge(story) : '';
      const parentLine = story?.parentStoryLabel
        ? `<div class="story-parent-note">Split from ${escapeHtml(story.parentStoryLabel)}</div>`
        : '';
      const hiddenInOtherQueues = story && story.count > members.length ? story.count - members.length : 0;
      const metaExtra = mode === 'story' && story
        ? `<span class="story-breakdown-pill">${coreN} core${spillN ? ` · ${spillN} spillover` : ''}${hiddenInOtherQueues ? ` (+${hiddenInOtherQueues} unpinned)` : ''}</span>`
        : mode === 'country' && topics && topics.length > 1
          ? `<span class="story-breakdown-pill">${topics.length} topics · ${members.length} reports</span>`
          : isIncidentMode && act.storyline
            ? `<span class="story-link-tag" role="button" tabindex="0" data-open-story="${escapeHtml(act.id)}" aria-label="Open storyline ${escapeHtml(act.storyline.label)}">↗ ${escapeHtml(act.storyline.label)}</span>`
            : '';

      const childrenSummary = mode === 'story'
        ? `${coreN} core${spillN ? ` · ${spillN} spillover` : ''} · ${members.length} developments`
        : mode === 'country' && topics
          ? `${topics.length} ${topics.length === 1 ? 'topic' : 'topics'} · ${members.length} developments`
          : `${members.length} developments · newest first`;

      let watchToggleHtml = '';
      if (mode === 'story' && story) {
        const watched = typeof Notif !== 'undefined' && Notif.isWatched(state.watchlist, { kind: 'story', id: story.id, key: story.key });
        watchToggleHtml = `<span class="watch-toggle ${watched ? 'watched' : ''}" role="button" tabindex="0" aria-pressed="${watched}" data-watch-kind="story" data-watch-id="${escapeHtml(story.id || '')}" data-watch-key="${escapeHtml(story.key || '')}" data-watch-label="${escapeHtml(story.label || displayTitle)}" title="${watched ? 'Watching storyline — click to unwatch' : 'Watch storyline for alerts'}">${watched ? '★' : '☆'}</span>`;
      } else if (mode === 'country' && act.theater?.code) {
        const watched = typeof Notif !== 'undefined' && Notif.isWatched(state.watchlist, { kind: 'country', code: act.theater.code });
        watchToggleHtml = `<span class="watch-toggle ${watched ? 'watched' : ''}" role="button" tabindex="0" aria-pressed="${watched}" data-watch-kind="country" data-watch-code="${escapeHtml(act.theater.code)}" data-watch-label="${escapeHtml(act.theater.name || displayTitle)}" title="${watched ? 'Watching country — click to unwatch' : 'Watch country for alerts'}">${watched ? '★' : '☆'}</span>`;
      }

      const isKineticStory = Boolean(mode === 'story' && story && SitrepApi?.isKineticStoryline(members));
      const sitrepPill = isKineticStory ? '<span class="sitrep-card-tag">SITREP</span>' : '';

      return `
        <button type="button" role="listitem" class="sit-card ${selected ? 'selected' : ''} ${isDev ? 'developing' : ''} ${story?.kind === 'counter-offensive' || story?.kind === 'retaliation' ? 'card-counter-front' : ''}" data-sit="${escapeHtml(act.id)}"${isKineticStory ? ` data-story-sitrep="${escapeHtml(story.id)}"` : ''} style="border-left-color:${selected || !isDev ? color : 'var(--border-strong)'}">
          <div class="sit-top ${isIncidentMode ? 'is-event' : ''}">
            <div class="sit-title-wrap">
              <span class="sev-pill" style="color:${color}">${scoreText}</span>
              <span class="sit-region ${isIncidentMode ? 'is-event-title' : ''}">${escapeHtml(displayTitle)}</span>
            </div>
            <span class="sit-top-right">
              ${watchToggleHtml}
              <span class="sit-age">${escapeHtml(relativeTime(act.newestEvidenceAt || act.lastChecked))}</span>
            </span>
          </div>
          ${(kindBadge || sitrepPill || parentLine) ? `<div class="story-badge-row">${kindBadge}${sitrepPill}${parentLine}</div>` : ''}
          <div class="sit-meta">
            <span class="sit-meta-left">${geoBadge ? `<span class="geo-tag ${geoBadge.isSite ? 'is-site' : ''}">${escapeHtml(geoBadge.text)}</span>` : ''}<span>${escapeHtml(act.type || 'Unclassified')}</span></span>
            ${metaExtra}
          </div>
          ${briefText ? `<p class="sit-brief">${escapeHtml(briefText)}</p>` : ''}
          <div class="sit-foot">
            <span>${many ? (mode === 'story' && act.storyline?.leadId === act.id ? 'Lead · ' : 'Top visible · ') : ''}${verLabel}</span>
            ${momHtml}
          </div>
        </button>
        ${many ? `<details class="story-children" data-story="${escapeHtml(key)}" ${expanded.has(key) ? 'open' : ''}>
          <summary>${escapeHtml(childrenSummary)}</summary>
          ${mode === 'country' && topics ? renderCountryTopics(topics, state.selectedId) : timeline(members, state.selectedId, { groupRoles: mode === 'story' })}
        </details>` : ''}
      `;
    }).join('');
    for (const d of el.situationList.querySelectorAll('[data-story]')) {
      d.ontoggle = () => {
        if (!d.isConnected) return;
        if (d.open) expanded.add(d.dataset.story); else expanded.delete(d.dataset.story);
      };
    }
  }

  // ── Rendering: Zone 3 (Theater Bar + Screen-Space Pins & Spiderfy) ────────
  function renderTheaterBar() {
    el.theaterBar.innerHTML = THEATERS.map(t => `
      <button type="button" class="theater-btn ${state.theater === t.id ? 'active' : ''}" data-theater="${t.id}">
        ${t.label}
      </button>
    `).join('');
  }

  function renderPins() {
    if (!mapReady) return;
    const baseList = viewMode.value === 'incident' ? filterByIncidentScope(getFilteredActivities()) : getFilteredActivities();
    const pinned = baseList.filter(a => Number.isFinite(a.lat) && Number.isFinite(a.lng));
    const sorted = [...pinned].sort((a, b) => (b.rankScore || 0) - (a.rankScore || 0));
    const selectedAct = state.activities.find(a => a.id === state.selectedId);
    const activeStoryId = selectedAct?.storyline?.id || null;

    // Greedy 18px screen-space clustering
    const clusters = [];
    for (const act of sorted) {
      const base = projection([act.lng, act.lat]);
      if (!base) continue;
      const [sx, sy] = zoomTransform.apply(base);
      const hit = clusters.find(c => Math.hypot(c.sx - sx, c.sy - sy) <= 18);
      if (hit) hit.items.push({ act, sx, sy });
      else clusters.push({ key: act.id, sx, sy, items: [{ act, sx, sy }] });
    }

    let html = '';
    for (const c of clusters) {
      if (c.items.length === 1) {
        html += buildPinSvg(c.items[0].act, c.sx, c.sy, false, -Math.PI / 2, activeStoryId);
      } else if (state.spiderClusterKey === c.key) {
        // Wide Radial Spiderfy Fan-Out with outward-aligned clickable labels + explicit × hub
        const n = c.items.length;
        const radius = Math.max(52, Math.min(96, 38 + n * 14));
        const cx = c.sx.toFixed(1), cy = c.sy.toFixed(1);
        const regionCounts = {};
        for (const entry of c.items) {
          const r = entry.act.region || '';
          regionCounts[r] = (regionCounts[r] || 0) + 1;
        }
        c.items.forEach((entry, idx) => {
          const angle = (-Math.PI / 2) + (2 * Math.PI * idx) / n;
          const fx = c.sx + Math.cos(angle) * radius;
          const fy = c.sy + Math.sin(angle) * radius;
          const dupRegion = regionCounts[entry.act.region || ''] > 1;
          let labelOverride = null;
          if (dupRegion) {
            const rawLbl = incidentTitle(entry.act);
            labelOverride = rawLbl.length <= 22 ? rawLbl : rawLbl.slice(0, 21).replace(/\s+\S*$/, '').trim() + '…';
          }
          html += `<line x1="${cx}" y1="${cy}" x2="${fx.toFixed(1)}" y2="${fy.toFixed(1)}" stroke="#94a3b8" stroke-opacity="0.6" stroke-width="1.2" stroke-dasharray="2 2" />`;
          html += buildPinSvg(entry.act, fx, fy, true, angle, activeStoryId, labelOverride);
        });
        html += `<g data-spider-close="1" role="button" aria-label="Collapse cluster" style="cursor:pointer">
          <circle cx="${cx}" cy="${cy}" r="11" fill="#12171f" stroke="#64748b" stroke-width="1.3" />
          <text x="${cx}" y="${(c.sy + 3.8).toFixed(1)}" text-anchor="middle" font-size="11" font-family="JetBrains Mono, monospace" font-weight="700" fill="#e6edf3">×</text>
        </g>`;
      } else {
        const maxScore = Math.max(...c.items.map(x => Number(x.act.score) || 0));
        const hasConfirmed = c.items.some(x => x.act.evidenceState === 'confirmed');
        const hasSel = c.items.some(x => x.act.id === state.selectedId);
        const inActiveStory = activeStoryId && c.items.some(x => x.act.storyline?.id === activeStoryId);
        const onlySpillover = inActiveStory && !c.items.some(x => x.act.storyline?.id === activeStoryId && (!x.act.storyline.memberRole || x.act.storyline.memberRole === 'core'));
        const dimmed = activeStoryId && !inActiveStory;
        const color = sevColor(maxScore);
        const shouldPulse = hasConfirmed && maxScore >= 7.5 && !dimmed;
        html += `<g class="map-cluster" data-cluster="${escapeHtml(c.key)}" role="button" aria-label="${c.items.length} co-located situations near ${escapeHtml(c.items[0].act.region || 'theater')}" style="cursor:pointer${dimmed ? ';opacity:0.28' : ''}">
          <circle cx="${c.sx.toFixed(1)}" cy="${c.sy.toFixed(1)}" r="15" fill="transparent" />
          ${shouldPulse ? `<circle cx="${c.sx.toFixed(1)}" cy="${c.sy.toFixed(1)}" r="10.5" fill="none" stroke="${color}" stroke-width="1.3" class="pulse-ring" />` : ''}
          ${hasSel ? `<circle cx="${c.sx.toFixed(1)}" cy="${c.sy.toFixed(1)}" r="14" fill="none" stroke="#e6edf3" stroke-width="1.4" stroke-dasharray="3 2" />`
            : inActiveStory ? `<circle cx="${c.sx.toFixed(1)}" cy="${c.sy.toFixed(1)}" r="13.5" fill="none" stroke="${onlySpillover ? '#f59e0b' : '#38bdf8'}" stroke-width="1.3" ${onlySpillover ? 'stroke-dasharray="2.5 2"' : ''} />` : ''}
          <circle cx="${c.sx.toFixed(1)}" cy="${c.sy.toFixed(1)}" r="10" fill="#12171f" stroke="${color}" stroke-width="2" />
          <text x="${c.sx.toFixed(1)}" y="${(c.sy + 3.8).toFixed(1)}" text-anchor="middle" font-size="11" font-family="JetBrains Mono, monospace" font-weight="700" fill="#e6edf3">${c.items.length > 9 ? '9+' : c.items.length}</text>
        </g>`;
      }
    }

    pinsG.html(html);
    pinsG.node()._clusters = clusters;
    renderAircraftOverlay();
  }

  function aircraftRoleColor(role) {
    if (role === 'ISR / AWACS' || role === 'UAV / Drone') return '#f59e0b';
    if (role === 'Combat / Strike') return '#ef4444';
    if (role === 'Tanker') return '#38bdf8';
    return '#7dd3fc';
  }

  function renderAircraftOverlay() {
    if (!aircraftG || !aircraftG.node()) return;
    if (!mapReady || state.dossierMode !== 'sitrep' || !state.adsbPlotOnMap || !state.selectedStoryId) {
      aircraftG.html('');
      aircraftG.node()._aircraft = [];
      return;
    }
    const cacheKey = `${state.selectedStoryId}:${state.adsbRadiusKm}`;
    const entry = state.adsbCache.get(cacheKey);
    const list = entry?.data?.available && Array.isArray(entry.data.aircraft) ? entry.data.aircraft : [];
    if (!list.length) {
      aircraftG.html('');
      aircraftG.node()._aircraft = [];
      return;
    }
    let html = '';
    for (const ac of list) {
      const base = projection([ac.lng, ac.lat]);
      if (!base) continue;
      const [sx, sy] = zoomTransform.apply(base);
      const col = aircraftRoleColor(ac.role);
      const rot = Number.isFinite(ac.track) ? ac.track : 0;
      html += `<g class="map-aircraft" data-aircraft="${escapeHtml(ac.hex)}" transform="translate(${sx.toFixed(1)},${sy.toFixed(1)})" role="button" aria-label="${escapeHtml(ac.callsign)} ${escapeHtml(ac.role)}" style="cursor:pointer">
        <circle r="11" fill="transparent" />
        <g transform="rotate(${rot})">
          <path d="M0,-6.5 L4.6,4.8 L0,2.4 L-4.6,4.8 Z" fill="${col}" fill-opacity="0.92" stroke="#080a0d" stroke-width="1" />
        </g>
      </g>`;
    }
    aircraftG.html(html);
    aircraftG.node()._aircraft = list;
  }

  function buildPinSvg(act, x, y, showLabel, rayAngle = -Math.PI / 2, activeStoryId = null, labelOverride = null) {
    const color = sevColor(act.score);
    const isDev = act.evidenceState !== 'confirmed';
    const isSensor = act.confidence === 'authoritative';
    const selected = act.id === state.selectedId;
    const inActiveStory = activeStoryId && act.storyline?.id === activeStoryId;
    const isSpilloverPin = inActiveStory && act.storyline?.memberRole && act.storyline.memberRole !== 'core';
    const dimmed = activeStoryId && !inActiveStory;
    const shouldPulse = !isDev && !dimmed && ((act.score || 0) >= 7.5 || act.signalBreakdown?.isAnomalous);
    const fx = x.toFixed(1), fy = y.toFixed(1);

    let shape;
    if (isSensor) {
      shape = `<polygon points="${fx},${(y - 6.5).toFixed(1)} ${(x + 6.5).toFixed(1)},${fy} ${fx},${(y + 6.5).toFixed(1)} ${(x - 6.5).toFixed(1)},${fy}" fill="${color}" stroke="#080a0d" stroke-width="1.3" />`;
    } else if (isDev) {
      shape = `<circle cx="${fx}" cy="${fy}" r="5.2" fill="#080a0d" stroke="${color}" stroke-width="2" />`;
    } else {
      shape = `<circle cx="${fx}" cy="${fy}" r="5.8" fill="${color}" stroke="#080a0d" stroke-width="1.3" />`;
    }

    const labelText = labelOverride || (act.region || '').slice(0, 18);
    let labelHtml = '';
    if (showLabel && labelText) {
      // Position label pill outward along the ray angle so neighboring spider pins never overlap!
      const cos = Math.cos(rayAngle);
      const sin = Math.sin(rayAngle);
      const boxW = Math.max(62, labelText.length * 6.8 + 14);
      let rx = -boxW / 2, ry = -24;
      if (cos > 0.35) { rx = 11; ry = -8.5; }
      else if (cos < -0.35) { rx = -(boxW + 11); ry = -8.5; }
      else if (sin > 0.35) { rx = -boxW / 2; ry = 11; }
      const tx = (rx + boxW / 2).toFixed(1);
      const ty = (ry + 11.5).toFixed(1);
      labelHtml = `<g transform="translate(${fx},${fy})">
        <rect x="${rx.toFixed(1)}" y="${ry.toFixed(1)}" width="${boxW.toFixed(1)}" height="17" rx="3.5" fill="#12171f" stroke="${selected ? '#e6edf3' : '#2d384b'}" stroke-width="${selected ? '1.3' : '0.9'}" />
        <text x="${tx}" y="${ty}" text-anchor="middle" font-size="10.5" font-family="JetBrains Mono, monospace" fill="#e6edf3">${escapeHtml(labelText)}</text>
      </g>`;
    }

    return `<g data-pin="${escapeHtml(act.id)}" role="button" aria-label="${escapeHtml(act.region || act.name || 'Situation')} ${escapeHtml(act.type || '')}" style="cursor:pointer${dimmed ? ';opacity:0.28' : ''}">
      <circle cx="${fx}" cy="${fy}" r="14" fill="transparent" />
      ${shouldPulse ? `<circle cx="${fx}" cy="${fy}" r="7.5" fill="none" stroke="${color}" stroke-width="1.4" class="pulse-ring" />` : ''}
      ${selected ? `<circle cx="${fx}" cy="${fy}" r="10.5" fill="none" stroke="#e6edf3" stroke-width="1.5" stroke-dasharray="3 2" />`
        : inActiveStory ? `<circle cx="${fx}" cy="${fy}" r="9.5" fill="none" stroke="${isSpilloverPin ? '#f59e0b' : '#38bdf8'}" stroke-width="1.35" ${isSpilloverPin ? 'stroke-dasharray="2.5 2"' : ''} />` : ''}
      ${shape}
      ${labelHtml}
    </g>`;
  }

  function handleClusterClick(clusterKey) {
    const clusters = pinsG.node()._clusters || [];
    const cluster = clusters.find(c => c.key === clusterKey);
    if (!cluster) return;

    // Compute geographic spread among cluster members
    let maxDistKm = 0;
    for (let i = 0; i < cluster.items.length; i++) {
      for (let j = i + 1; j < cluster.items.length; j++) {
        const a = cluster.items[i].act, b = cluster.items[j].act;
        maxDistKm = Math.max(maxDistKm, haversineKm(a.lat, a.lng, b.lat, b.lng));
      }
    }

    if (maxDistKm > 25 && zoomTransform.k < 5.0) {
      const avgLat = cluster.items.reduce((sum, x) => sum + x.act.lat, 0) / cluster.items.length;
      const avgLng = cluster.items.reduce((sum, x) => sum + x.act.lng, 0) / cluster.items.length;
      state.theater = 'custom';
      renderTheaterBar();
      zoomToLonLat(avgLng, avgLat, Math.min(5.8, Math.max(zoomTransform.k * 1.9, 3.8)));
    } else {
      const closing = state.spiderClusterKey === clusterKey;
      state.spiderClusterKey = closing ? null : clusterKey;
      spiderOpenedTransform = closing ? null : { k: zoomTransform.k, x: zoomTransform.x, y: zoomTransform.y };
      renderPins();
    }
  }

  // ── Rendering: Zone 4 (Right Tabbed Intel Rail: Dossier / SITREP <-> Live Wire) ──
  function renderRightRail() {
    const isDossier = state.rightTab === 'dossier';
    const showSitrep = state.dossierMode === 'sitrep' && isKineticStoryId(state.selectedStoryId);
    if (el.tabDossierLabel) {
      el.tabDossierLabel.textContent = showSitrep ? 'Theater SITREP' : 'Situation Dossier';
    }
    el.tabDossier.classList.toggle('active', isDossier);
    el.tabDossier.setAttribute('aria-selected', String(isDossier));
    el.tabWire.classList.toggle('active', !isDossier);
    el.tabWire.setAttribute('aria-selected', String(!isDossier));
    el.dossierIndicator.classList.toggle('hidden', !state.selectedId && !state.selectedStoryId);
    el.reopenDossierDot?.classList.toggle('hidden', !state.selectedId && !state.selectedStoryId);
    el.dossierView.classList.toggle('hidden', !isDossier);
    el.wireView.classList.toggle('hidden', isDossier);

    if (showSitrep) renderTheaterSitrep();
    else renderDossier();
    renderWire();
  }

  function auditTelemetry(a, triage) {
    if (!a) return '';
    const ratio = (n, total) => total ? `${n}/${total} · ${Math.round(100 * n / total)}%` : '—';
    const row = (k, v) => `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd>`;
    const rows = [
      row('Unique articles', a.total),
      row('Rules', ratio(a.rules, a.total)),
      row('Gemini', ratio(a.gemini, a.total)),
      row('Agency', a.agency),
      row('Relevant / uncertain', `${a.relevant} / ${a.uncertain}`),
      row('Excluded', a.irrelevant),
      row('Relevant without pin', a.unlocated),
      row('Disagreements', ratio(a.disagreements, a.compared)),
      row('Fallbacks', a.fallbacks),
    ];
    for (const [route, count] of Object.entries(a.routes || {})) rows.push(row(route, count));
    if (triage.enabled) {

      for (const [name, stats] of [['Triage', triage], ['Embedding', triage.embeddings]]) {
        if (stats?.callsToday == null) continue;
        rows.push(row(name + ' hits / misses', `${stats.cached ?? 0} / ${stats.misses ?? '—'}`),
          row(name + ' fresh', stats.triaged ?? stats.embedded ?? 0),
          row(name + ' attempts · UTC', `${stats.callsToday} / ${stats.dailyBudget ?? '—'}`),
          row(name + ' errors · scan', stats.errors ?? 0));
      }
    }
    return rows.join('');
  }

  function buildOsintPivots(act) {
    if (!act || !Number.isFinite(act.lat) || !Number.isFinite(act.lng)) return [];
    const lat = Number(act.lat), lng = Number(act.lng);
    const site = isSiteSpecific(act);
    const sensor = act.locationPrecision === 'verified-sensor';
    const maritime = act.locationPrecision === 'maritime-theater';
    const firmsZ = sensor ? 11 : site ? 10 : 6;
    const adsbZ = site ? 8 : 6;
    const marineZ = maritime ? 7 : site ? 10 : 6;
    const satZ = sensor ? 14 : site ? 13 : 7;
    const osmZ = sensor ? 13 : site ? 11 : 6;
    const lat5 = lat.toFixed(5), lng5 = lng.toFixed(5);
    const lat4 = lat.toFixed(4), lng4 = lng.toFixed(4);
    const satUrl = site
      ? `https://www.google.com/maps/place/${lat5},${lng5}/@${lat5},${lng5},${satZ}z/data=!3m1!1e3`
      : `https://www.google.com/maps/@${lat4},${lng4},${satZ}z/data=!3m1!1e3`;
    const osmUrl = site
      ? `https://www.openstreetmap.org/?mlat=${lat4}&mlon=${lng4}#map=${osmZ}/${lat4}/${lng4}`
      : `https://www.openstreetmap.org/#map=${osmZ}/${lat4}/${lng4}`;
    return [
      { label: 'NASA FIRMS', title: site ? '24h satellite thermal hotspots centered on exact pin coordinates' : '24h satellite thermal hotspots (country-wide area view)', url: `https://firms.modaps.eosdis.nasa.gov/map/#d:24hrs;@${lng4},${lat4},${firmsZ}.00z` },
      { label: 'ADS-B', title: 'Live airspace & military/diversion flights at coordinates', url: `https://globe.adsbexchange.com/?lat=${lat4}&lon=${lng4}&zoom=${adsbZ}` },
      { label: 'MarineTraffic', title: 'Live AIS vessel & chokepoint traffic at coordinates', url: `https://www.marinetraffic.com/en/ais/home/centerx:${lng4}/centery:${lat4}/zoom:${marineZ}` },
      { label: 'Google Sat', title: site ? 'Google Satellite imagery pinned at exact coordinates' : 'Google Satellite imagery (country-wide area view)', url: satUrl },
      { label: 'OSM Map', title: site ? 'OpenStreetMap terrain & infrastructure pinned at exact coordinates' : 'OpenStreetMap terrain & infrastructure (country-wide area view)', url: osmUrl },
    ];
  }

  function buildEvolutionMilestones(act, points = []) {
    const fmtAgo = iso => {
      const r = relativeTime(iso);
      return r === '—' ? '—' : r === 'now' ? 'just now' : `${r} ago`;
    };
    const milestones = [];
    const pts = Array.isArray(points) ? points.filter(p => p && p.recorded_at) : [];
    const isSensor = act.confidence === 'authoritative';
    if (pts.length >= 2) {
      const first = pts[0];
      const latest = pts[pts.length - 1];
      milestones.push({
        label: 'First seen',
        detail: `${Number(first.score || act.score || 0).toFixed(1)}/10`,
        age: fmtAgo(first.recorded_at),
        tone: 'base',
      });
      const firstConf = pts.find(p => p.evidenceState === 'confirmed');
      if (firstConf && firstConf !== first) {
        const origins = firstConf.sourceDiversity || act.sourceDiversity || 2;
        milestones.push({
          label: isSensor ? 'Verified agency' : 'Confirmed',
          detail: isSensor ? 'Sensor feed' : `${origins} origins`,
          age: fmtAgo(firstConf.recorded_at),
          tone: 'conf',
        });
      }
      let peak = first;
      for (const p of pts) if ((Number(p.score) || 0) > (Number(peak.score) || 0)) peak = p;
      if ((Number(peak.score) || 0) - (Number(first.score) || 0) >= 0.5 && peak !== latest) {
        milestones.push({
          label: 'Peak',
          detail: `${Number(peak.score).toFixed(1)}/10`,
          age: fmtAgo(peak.recorded_at),
          tone: 'peak',
        });
      }
      milestones.push({
        label: 'Latest',
        detail: `${Number(act.score ?? latest.score ?? 0).toFixed(1)}/10 · ${act.evidenceState === 'confirmed' ? (isSensor ? 'Agency' : `${act.sourceDiversity || 2} origins`) : 'Developing'}`,
        age: fmtAgo(act.newestEvidenceAt || latest.recorded_at),
        tone: 'now',
      });
      return milestones;
    }

    const dated = (act.topArticles || []).map(a => a.publishedAt).filter(Boolean).sort();
    const earliestAt = dated[0] || act.newestEvidenceAt || act.lastChecked;
    const latestAt = act.newestEvidenceAt || dated.at(-1) || act.lastChecked;
    milestones.push({
      label: 'First reported',
      detail: act.score != null ? `${Number(act.score).toFixed(1)}/10` : '—',
      age: earliestAt ? fmtAgo(earliestAt) : '—',
      tone: 'base',
    });
    milestones.push({
      label: isSensor ? 'Verified agency' : act.evidenceState === 'confirmed' ? 'Confirmed' : 'Developing',
      detail: isSensor ? 'Authoritative feed' : `${act.sourceDiversity || 1} independent origin${(act.sourceDiversity || 1) === 1 ? '' : 's'}`,
      age: latestAt ? fmtAgo(latestAt) : '—',
      tone: act.evidenceState === 'confirmed' ? 'conf' : 'now',
    });
    return milestones;
  }

  function renderEvolutionHtml(act, points = []) {
    const milestones = buildEvolutionMilestones(act, points);
    const surge = Number(act.signalBreakdown?.surgeRatio) || 0;
    const surgeHtml = surge >= 1.8
      ? `<span class="evo-surge ${act.signalBreakdown?.isAnomalous ? 'is-hot' : ''}">⚡ ${surge.toFixed(1)}× 30d country surge</span>`
      : '';
    return `
      <div class="evolution-box">
        <div class="evo-head">
          <span class="section-label" style="margin:0">Situation Evolution</span>
          ${surgeHtml}
        </div>
        <ol class="evo-list">
          ${milestones.map(m => `
            <li class="evo-step evo-${m.tone}">
              <span class="evo-label">${escapeHtml(m.label)}</span>
              <span class="evo-detail">${escapeHtml(m.detail)}</span>
              <span class="evo-age">${escapeHtml(m.age)}</span>
            </li>`).join('')}
        </ol>
      </div>`;
  }

  function coverageTagHtml(a) {
    if (a.sourceKind === 'agency') return '<span class="cov-tag tag-agency">Agency</span>';
    if (a.sourceKind === 'osint') return '<span class="cov-tag tag-osint">OSINT</span>';
    if (a.wireAgency) return `<span class="cov-tag tag-wire">via ${escapeHtml(a.wireAgency)}</span>`;
    if (a.syndicated) return '<span class="cov-tag tag-syn">Syndicated</span>';
    if (a.sourceKind === 'investigative') return '<span class="cov-tag tag-inv">Investigative</span>';
    return '<span class="cov-tag tag-orig">Original</span>';
  }

  const feedbackPrefix = 'gam:review:v1:';
  const reviewLabels = ['False positive', 'Wrong location', 'Wrong category', 'Severity too high', 'Duplicate', 'Missing context'];

  function debugInspectorPanel(act, articles) {
    if (!IS_DEBUG_MODE) return '';
    const key = feedbackPrefix + act.id;
    let label = '';
    try { label = JSON.parse(localStorage.getItem(key))?.label || ''; } catch {}
    const rows = articles.map(a => {
      const audit = a.audit || {};
      const c = a.classification || {};
      const diff = audit.gemini && audit.rules !== audit.gemini;
      return `<div class="debug-row">
        <div class="debug-row-head"><span>${escapeHtml(a.source || a.publisher)}</span><span>${escapeHtml((audit.engine || 'rules').toUpperCase())} · ${escapeHtml(c.score ?? '—')}/10</span></div>
        <div class="debug-row-meta">${escapeHtml([c.category, audit.route, a.sourceKind, a.origin ? 'origin:' + a.origin : ''].filter(Boolean).join(' · '))}</div>
        <div class="debug-row-meta">Pin: ${escapeHtml([audit.place, audit.locationSource, audit.precision, audit.locationReason].filter(Boolean).join(' · ') || 'unpinned')}</div>
        ${audit.gemini ? `<div class="debug-row-meta ${diff ? 'audit-diff' : ''}">Rules: ${escapeHtml(audit.rules)} | Gemini: ${escapeHtml(audit.gemini)}</div>` : ''}
      </div>`;
    }).join('');
    return `<details class="debug-panel" ${state.auditOpen === act.id ? 'open' : ''}>
      <summary>Developer Inspector (?debug=1)</summary>
      <div class="debug-meta">ID: ${escapeHtml(act.id)} · Version: ${escapeHtml(act.pipelineVersion || '—')} · Rank: ${escapeHtml(act.rankScore ?? '—')}</div>
      ${rows || '<p class="mono-muted">No audit telemetry in this snapshot.</p>'}
      <label for="auditLabel">Local QA Flag</label>
      <select id="auditLabel"><option value="">No flag</option>${reviewLabels.map(v => `<option ${v === label ? 'selected' : ''}>${v}</option>`).join('')}</select>
      <div class="debug-foot">
        <span id="auditNote" role="status">Saved locally only.</span>
        <button type="button" class="mini-btn" id="exportReview">Export flags</button>
      </div>
    </details>`;
  }

  function bindDebugInspector(act) {
    const panel = el.dossierView.querySelector('.debug-panel');
    if (!panel) return;
    panel.ontoggle = () => {
      if (panel.isConnected) state.auditOpen = panel.open ? act.id : null;
    };
    const note = panel.querySelector('#auditNote');
    panel.querySelector('select').onchange = e => {
      const label = e.target.value;
      try {
        const key = feedbackPrefix + act.id;
        if (!label) localStorage.removeItem(key);
        else localStorage.setItem(key, JSON.stringify({
          label, id: act.id, reviewedAt: new Date().toISOString(), version: act.pipelineVersion,
          headline: act.headline, region: act.region, score: act.score, category: act.type,
          sources: (act.topArticles || []).map(a => ({ id: a.id, title: a.title, audit: a.audit })),
        }));
        note.textContent = label ? 'Saved locally.' : 'Flag removed.';
      } catch { note.textContent = 'Storage unavailable.'; }
    };
    panel.querySelector('#exportReview').onclick = () => {
      try {
        const rows = Object.keys(localStorage).filter(k => k.startsWith(feedbackPrefix)).map(k => JSON.parse(localStorage.getItem(k)));
        if (!rows.length) { note.textContent = 'No flags saved.'; return; }
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([JSON.stringify(rows, null, 2)], { type: 'application/json' }));
        link.download = 'gam-reviews.json';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      } catch { note.textContent = 'Export unavailable.'; }
    };
  }

  async function copyTextToClipboard(text) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch { /* fallback below */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch { return false; }
  }

  function formatAltitude(ac) {
    if (!ac) return '—';
    if (ac.onGround) return 'GND';
    if (ac.altFt == null) return '—';
    if (ac.altFt >= 18000) return `FL${Math.round(ac.altFt / 100)}`;
    return `${ac.altFt.toLocaleString('en-US')} ft`;
  }

  function renderDossierModeBar(storyId, activeMode) {
    if (!storyId || !isKineticStoryId(storyId)) return '';
    return `
      <div class="dossier-mode-bar" role="tablist" aria-label="Dossier view mode">
        <button type="button" class="dossier-mode-btn ${activeMode === 'sitrep' ? 'active' : ''}" data-dmode="sitrep" data-dstory="${escapeHtml(storyId)}" role="tab" aria-selected="${activeMode === 'sitrep'}">Theater SITREP</button>
        <button type="button" class="dossier-mode-btn ${activeMode === 'incident' ? 'active' : ''}" data-dmode="incident" data-dstory="${escapeHtml(storyId)}" role="tab" aria-selected="${activeMode === 'incident'}">Incident Dossier</button>
      </div>`;
  }

  async function loadAdsbForSitrep(sitrep, { force = false } = {}) {
    if (!sitrep || !sitrep.anchors?.length) return;
    const radius = state.adsbRadiusKm || 550;
    const cacheKey = `${sitrep.storyId}:${radius}`;
    const cached = state.adsbCache.get(cacheKey);
    if (!force && cached && (Date.now() - cached.fetchedAtMs) < 45000) {
      updateAdsbSlot(sitrep);
      renderAircraftOverlay();
      return;
    }

    const baseUrl = apiUrl('/api/adsb/mil');
    if (!baseUrl) {
      state.adsbCache.set(cacheKey, {
        fetchedAtMs: Date.now(),
        data: { available: false, snapshotMode: true, radiusKm: radius, aircraft: [] },
      });
      updateAdsbSlot(sitrep);
      renderAircraftOverlay();
      return;
    }

    state.adsbLoadingKey = cacheKey;
    updateAdsbSlot(sitrep);
    const pts = sitrep.anchors.map(a => `${a.lat.toFixed(4)},${a.lng.toFixed(4)}`).join(';');
    const url = `${baseUrl}?points=${encodeURIComponent(pts)}&radiusKm=${radius}${force ? '&force=1' : ''}`;
    try {
      const data = await fetchJsonWithTimeout(url, 9500);
      state.adsbCache.set(cacheKey, {
        fetchedAtMs: Date.now(),
        data: data || { available: false, radiusKm: radius, aircraft: [], error: 'Live ADS-B proxy unreachable' },
      });
    } catch {
      state.adsbCache.set(cacheKey, {
        fetchedAtMs: Date.now(),
        data: { available: false, radiusKm: radius, aircraft: [], error: 'Live ADS-B request failed' },
      });
    } finally {
      if (state.adsbLoadingKey === cacheKey) state.adsbLoadingKey = null;
      if (state.dossierMode === 'sitrep' && state.selectedStoryId === sitrep.storyId) {
        updateAdsbSlot(sitrep);
        renderAircraftOverlay();
      }
    }
  }

  function renderAdsbCardHtml(sitrep) {
    const radius = state.adsbRadiusKm || 550;
    const cacheKey = `${sitrep.storyId}:${radius}`;
    const loading = state.adsbLoadingKey === cacheKey;
    const entry = state.adsbCache.get(cacheKey);
    const data = entry?.data || null;
    const b = sitrep.bounds;
    const fallbackUrl = b
      ? `https://globe.adsbexchange.com/?lat=${b.centerLat.toFixed(4)}&lon=${b.centerLng.toFixed(4)}&zoom=6`
      : 'https://globe.adsbexchange.com/';

    let bodyHtml = '';
    if (!sitrep.anchors?.length) {
      bodyHtml = '<div class="adsb-note">No pinned theater coordinates available for airspace radius scan.</div>';
    } else if (loading && !data) {
      bodyHtml = '<div class="adsb-note">Scanning live military ADS-B transponders…</div>';
    } else if (!data) {
      bodyHtml = '<div class="adsb-note">Loading live military airspace…</div>';
    } else if (data.snapshotMode) {
      bodyHtml = `<div class="adsb-note">Live ADS-B proxy requires the live API server. <a class="wire-link" href="${escapeHtml(fallbackUrl)}" target="_blank" rel="noopener noreferrer">Open ADS-B Exchange ↗</a></div>`;
    } else if (!data.available) {
      bodyHtml = `<div class="adsb-note">Upstream ADS-B feed temporarily unavailable. <a class="wire-link" href="${escapeHtml(fallbackUrl)}" target="_blank" rel="noopener noreferrer">Open ADS-B Exchange ↗</a></div>`;
    } else if (!data.aircraft?.length) {
      bodyHtml = `<div class="adsb-note">0 transponder-on military aircraft currently within ${data.radiusKm} km (${data.globalMilCount || 0} tracked globally via ${escapeHtml(data.provider || 'ADS-B')}).</div>`;
    } else {
      const rolePills = Object.entries(data.byRole || {})
        .map(([role, n]) => `<span class="adsb-role-pill" style="border-color:${aircraftRoleColor(role)}">${escapeHtml(role)} <strong>${n}</strong></span>`)
        .join('');
      const rows = data.aircraft.slice(0, 14).map(ac => {
        const sub = [ac.icaoType || 'MIL', ac.role, ac.operator || ac.desc].filter(Boolean).join(' · ');
        const metrics = `${formatAltitude(ac)} · ${ac.speedKt != null ? ac.speedKt + ' kt' : '—'}${ac.track != null ? ' · ' + ac.track + '°' : ''} · ${ac.distanceKm} km`;
        return `
          <a class="adsb-row" href="https://globe.adsbexchange.com/?icao=${encodeURIComponent(ac.hex)}" target="_blank" rel="noopener noreferrer" title="Inspect live track for ${escapeHtml(ac.callsign)} on ADS-B Exchange">
            <div class="adsb-row-top">
              <span class="adsb-callsign" style="color:${aircraftRoleColor(ac.role)}">${escapeHtml(ac.callsign)}</span>
              <span class="adsb-metrics">${escapeHtml(metrics)} ↗</span>
            </div>
            <div class="adsb-row-sub">${escapeHtml(sub)}</div>
          </a>`;
      }).join('');
      const moreNote = data.matchedCount > 14 ? `<div class="adsb-note">Showing 14 of ${data.matchedCount} within ${data.radiusKm} km · <a class="wire-link" href="${escapeHtml(fallbackUrl)}" target="_blank" rel="noopener noreferrer">View all on ADS-B ↗</a></div>` : '';
      bodyHtml = `
        <div class="adsb-role-pills">${rolePills}</div>
        <div class="adsb-list">${rows}</div>
        ${moreNote}
        <div class="adsb-meta-foot">Source: ${escapeHtml(data.provider || 'ADS-B')} · ${data.stale ? 'stale cache · ' : ''}${escapeHtml(formatRelativeAgo(data.fetchedAt))} · ${data.globalMilCount || 0} mil global</div>`;
    }

    const canPlot = Boolean(data?.available && data.aircraft?.length);
    return `
      <div class="sitrep-box adsb-box">
        <div class="adsb-head">
          <span class="section-label" style="margin:0">Live Military Airspace (ADS-B)</span>
          <div class="adsb-controls">
            ${[300, 550, 900].map(r => `<button type="button" class="mini-btn ${radius === r ? 'active' : ''}" data-adsb-radius="${r}">${r}km</button>`).join('')}
            <button type="button" class="mini-btn ${state.adsbPlotOnMap ? 'active' : ''}" id="adsbPlotBtn" ${canPlot ? '' : 'disabled'} aria-pressed="${state.adsbPlotOnMap}" title="Overlay live aircraft headings on the map">${state.adsbPlotOnMap ? 'On Map ✓' : 'Plot on map'}</button>
            <button type="button" class="mini-btn" id="adsbRefreshBtn" ${loading ? 'disabled' : ''} title="Refresh live military transponders">↻</button>
          </div>
        </div>
        <div class="adsb-caveat">Transponder-on airlift, tankers, ISR &amp; UAVs · combat sorties typically fly dark.</div>
        ${bodyHtml}
      </div>`;
  }

  function updateAdsbSlot(sitrep) {
    const slot = document.getElementById('sitrepAdsbSlot');
    if (!slot || !sitrep) return;
    slot.innerHTML = renderAdsbCardHtml(sitrep);
    bindAdsbControls(sitrep);
  }

  function bindAdsbControls(sitrep) {
    const slot = document.getElementById('sitrepAdsbSlot');
    if (!slot) return;
    for (const btn of slot.querySelectorAll('[data-adsb-radius]')) {
      btn.onclick = () => {
        const nextR = Number(btn.getAttribute('data-adsb-radius')) || 550;
        if (nextR === state.adsbRadiusKm) return;
        state.adsbRadiusKm = nextR;
        loadAdsbForSitrep(sitrep);
      };
    }
    const plotBtn = slot.querySelector('#adsbPlotBtn');
    if (plotBtn) {
      plotBtn.onclick = () => {
        state.adsbPlotOnMap = !state.adsbPlotOnMap;
        updateAdsbSlot(sitrep);
        renderAircraftOverlay();
      };
    }
    const refBtn = slot.querySelector('#adsbRefreshBtn');
    if (refBtn) {
      refBtn.onclick = () => loadAdsbForSitrep(sitrep, { force: true });
    }
  }

  function renderTheaterSitrep() {
    const sitrep = SitrepApi?.buildTheaterSitrep(state.selectedStoryId, state.activities, {
      now: state.envelope?.lastFetch || new Date().toISOString(),
    });
    if (!sitrep) {
      state.dossierMode = 'incident';
      renderDossier();
      return;
    }

    const color = sevColor(sitrep.tempo.maxScore);
    const storyWatched = Notif.isWatched(state.watchlist, { kind: 'story', id: sitrep.storyId, key: sitrep.storyKey });
    const activeFilter = state.sitrepFilter;
    const isFilterActive = (kind, label) => activeFilter && activeFilter.kind === kind && activeFilter.label === label;

    const sitesHtml = sitrep.sites.length ? `
      <div class="sitrep-box">
        <div class="sitrep-box-head">
          <span class="section-label" style="margin:0">Active Sites &amp; Fronts (${sitrep.sites.length})</span>
          <span class="mono-muted">Click to filter &amp; locate</span>
        </div>
        <div class="chip-wrap">
          ${sitrep.sites.map(s => `
            <button type="button" class="site-chip ${s.memberRole !== 'core' ? 'is-spillover' : ''} ${s.isNew12h ? 'is-new' : ''} ${isFilterActive('site', s.name) ? 'active' : ''}" data-sitrep-site="${escapeHtml(s.key)}" title="${escapeHtml(s.name)} · ${s.incidentIds.length} report(s) · max ${s.maxScore.toFixed(1)}/10">
              <span>${escapeHtml(s.name)}</span>
              ${s.isNew12h ? '<em class="site-new-tag">NEW</em>' : ''}
              <span class="chip-count">${s.incidentIds.length}</span>
            </button>`).join('')}
        </div>
      </div>` : '';

    const shiftsHtml = sitrep.controlShifts.length ? `
      <div class="sitrep-box">
        <div class="section-label">Territorial &amp; Control Shifts (${sitrep.controlShifts.length})</div>
        <div class="sitrep-list">
          ${sitrep.controlShifts.map(c => `
            <button type="button" class="sitrep-row" data-sitrep-open="${escapeHtml(c.situationId)}">
              <div class="sitrep-row-head">
                <span class="shift-pill shift-${escapeHtml(c.tone)}">${escapeHtml(c.kind)}</span>
                <span class="mono-muted">${escapeHtml(c.region)} · ${c.sourceCount} src · ${escapeHtml(relativeTime(c.at))}</span>
              </div>
              <div class="sitrep-row-title">${escapeHtml(c.title)}</div>
            </button>`).join('')}
        </div>
      </div>` : '';

    const movementsHtml = sitrep.movements.length ? `
      <div class="sitrep-box">
        <div class="section-label">Force Movements &amp; Posture (${sitrep.movements.length})</div>
        <div class="sitrep-list">
          ${sitrep.movements.map(m => `
            <button type="button" class="sitrep-row" data-sitrep-open="${escapeHtml(m.situationId)}">
              <div class="sitrep-row-head">
                <span class="move-pill move-${escapeHtml(m.tone)}">${escapeHtml(m.kind)}</span>
                <span class="mono-muted">${escapeHtml(m.region)} · ${m.sourceCount} src · ${escapeHtml(relativeTime(m.at))}</span>
              </div>
              <div class="sitrep-row-title">${escapeHtml(m.title)}</div>
            </button>`).join('')}
        </div>
      </div>` : '';

    const assetDomains = [
      ['Air / Aviation', sitrep.assets.air],
      ['Missiles / Drones / Air Defense', sitrep.assets.strikeAd],
      ['Naval / Maritime', sitrep.assets.naval],
      ['Ground Hardware & Units', sitrep.assets.groundUnits],
    ].filter(([, list]) => list.length > 0);

    const assetsHtml = (assetDomains.length || sitrep.tactics.length) ? `
      <div class="sitrep-box">
        <div class="sitrep-box-head">
          <span class="section-label" style="margin:0">Reported Assets, Units &amp; Tactics</span>
          <span class="mono-muted">Evidence-cited · click to filter</span>
        </div>
        ${assetDomains.map(([title, list]) => `
          <div class="asset-group">
            <div class="asset-group-label">${escapeHtml(title)}</div>
            <div class="chip-wrap">
              ${list.map(x => `
                <button type="button" class="asset-chip ${isFilterActive('asset', x.label) ? 'active' : ''}" data-sitrep-asset="${escapeHtml(x.key)}" title="Cited in ${x.incidentIds.length} incident(s) across ${x.sourceCount} source(s)">
                  <span>${escapeHtml(x.label)}</span>
                  <span class="chip-count">${x.incidentIds.length}</span>
                </button>`).join('')}
            </div>
          </div>`).join('')}
        ${sitrep.tactics.length ? `
          <div class="asset-group">
            <div class="asset-group-label">Asymmetric / Insurgency Tactics</div>
            <div class="chip-wrap">
              ${sitrep.tactics.map(t => `
                <button type="button" class="asset-chip tactic-chip ${isFilterActive('tactic', t.label) ? 'active' : ''}" data-sitrep-tactic="${escapeHtml(t.label)}" title="Cited in ${t.incidentIds.length} incident(s) across ${t.sourceCount} source(s)">
                  <span>${escapeHtml(t.label)}</span>
                  <span class="chip-count">${t.incidentIds.length}</span>
                </button>`).join('')}
            </div>
          </div>` : ''}
      </div>` : '';

    const visibleDispatches = activeFilter
      ? sitrep.dispatches.filter(d => activeFilter.incidentIds.has(d.id))
      : sitrep.dispatches;

    const childFrontsHtml = sitrep.childFronts.length ? `
      <div class="sitrep-links">
        <div class="story-subhead subhead-counter">Promoted Active Fronts (${sitrep.childFronts.length})</div>
        ${sitrep.childFronts.map(cf => `<button type="button" class="story-rel-link rel-counter" data-sitrep-story="${escapeHtml(cf.storyId)}">⚔ ${escapeHtml(cf.label)} (${cf.count}) →</button>`).join('')}
      </div>` : '';

    const parentHtml = sitrep.parentFront
      ? `<button type="button" class="story-rel-link" data-sitrep-story="${escapeHtml(sitrep.parentFront.storyId)}">↑ Parent Theater: ${escapeHtml(sitrep.parentFront.label)}</button>`
      : '';

    el.dossierView.innerHTML = `
      <div class="dossier-pad">
        ${renderDossierModeBar(sitrep.storyId, 'sitrep')}

        <div>
          <div class="dossier-kicker-row">
            <span class="dossier-cat" style="color:${color}">THEATER SITREP · ${escapeHtml(sitrep.type || 'Conflict')}</span>
            ${storyKindBadge(sitrep)}
          </div>
          <div class="dossier-title-row" style="margin-top:4px">
            <h2 class="dossier-region">${escapeHtml(sitrep.label)}</h2>
          </div>
          <div class="dossier-geo-row">
            <span class="mono-muted">${sitrep.tempo.core} core${sitrep.tempo.spillover ? ` · ${sitrep.tempo.spillover} spillover` : ''} · ${sitrep.tempo.confirmed} conf / ${sitrep.tempo.developing} dev</span>
            <div class="dossier-actions-inline">
              <button type="button" class="watch-btn ${storyWatched ? 'watched' : ''}" data-watch-kind="story" data-watch-id="${escapeHtml(sitrep.storyId)}" data-watch-key="${escapeHtml(sitrep.storyKey || '')}" data-watch-label="${escapeHtml(sitrep.label)}" aria-pressed="${storyWatched}">${storyWatched ? '★ Watching' : '☆ Watch'}</button>
              ${sitrep.bounds ? '<button type="button" id="fitTheaterBtn" class="link-action">Fit theater ⌖</button>' : ''}
              <button type="button" id="copySitrepBtn" class="link-action" title="Copy formatted Markdown SITREP">Copy SITREP</button>
            </div>
          </div>
          <div class="badge-row" style="margin-top:8px">
            <span class="pill-badge" style="color:${color};border-color:${color}">Peak ${sitrep.tempo.maxScore.toFixed(1)} / 10</span>
            <span class="pill-badge">${sitrep.sites.length} active site${sitrep.sites.length === 1 ? '' : 's'}</span>
            ${sitrep.tempo.isAnomalous ? `<span class="pill-badge mom-anomalous">⚡ SURGE ${sitrep.tempo.maxSurge.toFixed(1)}×</span>` : ''}
          </div>
        </div>

        ${parentHtml}
        ${childFrontsHtml}
        ${sitesHtml}
        <div id="sitrepAdsbSlot">${renderAdsbCardHtml(sitrep)}</div>
        ${shiftsHtml}
        ${movementsHtml}
        ${assetsHtml}

        <div class="sitrep-box">
          <div class="sitrep-box-head">
            <span class="section-label" style="margin:0">Attributed Dispatches (${visibleDispatches.length}${activeFilter ? ' / ' + sitrep.dispatches.length : ''})</span>
            ${activeFilter ? `<button type="button" id="clearSitrepFilterBtn" class="mini-btn active">✕ ${escapeHtml(activeFilter.label)}</button>` : '<span class="mono-muted">Click any to inspect</span>'}
          </div>
          <div class="sitrep-list">
            ${visibleDispatches.map(d => {
              const roleTag = d.memberRole === 'spillover'
                ? `<em class="role-tag role-spillover">Spillover${d.subTheater ? ' · ' + escapeHtml(d.subTheater) : ''}</em>`
                : d.memberRole === 'diplomatic'
                  ? `<em class="role-tag role-diplomatic">Diplomatic</em>`
                  : '';
              return `
                <button type="button" class="sitrep-row" data-sitrep-open="${escapeHtml(d.id)}">
                  <div class="sitrep-row-head">
                    <span>${roleTag}<strong style="color:${sevColor(d.score)}">${d.score.toFixed(1)}</strong> · ${escapeHtml(d.region)}</span>
                    <span class="mono-muted">${d.evidenceState === 'confirmed' ? '●' : '○'} ${d.sourceCount} src · ${escapeHtml(relativeTime(d.at))}</span>
                  </div>
                  <div class="sitrep-row-title">${escapeHtml(d.title)}</div>
                  ${d.impact ? `<div class="sitrep-row-impact">${escapeHtml(d.impact)}</div>` : ''}
                </button>`;
            }).join('')}
          </div>
        </div>
      </div>
    `;

    bindDossierModeBar();
    bindAdsbControls(sitrep);

    const fitBtn = document.getElementById('fitTheaterBtn');
    if (fitBtn && sitrep.bounds) fitBtn.onclick = () => fitTheaterBounds(sitrep.bounds);

    const copyBtn = document.getElementById('copySitrepBtn');
    if (copyBtn) {
      copyBtn.onclick = async () => {
        const adsbEntry = state.adsbCache.get(`${sitrep.storyId}:${state.adsbRadiusKm || 550}`);
        const md = SitrepApi.formatMarkdown(sitrep, adsbEntry?.data || null);
        const ok = await copyTextToClipboard(md);
        copyBtn.textContent = ok ? 'Copied ✓' : 'Copy failed';
        setTimeout(() => { if (copyBtn.isConnected) copyBtn.textContent = 'Copy SITREP'; }, 1800);
      };
    }

    for (const wBtn of el.dossierView.querySelectorAll('[data-watch-kind]')) {
      wBtn.onclick = () => handleWatchElement(wBtn);
    }
    for (const openBtn of el.dossierView.querySelectorAll('[data-sitrep-open]')) {
      openBtn.onclick = () => selectSituation(openBtn.getAttribute('data-sitrep-open'), { focusMap: true });
    }
    for (const storyBtn of el.dossierView.querySelectorAll('[data-sitrep-story]')) {
      storyBtn.onclick = () => selectStorySitrep(storyBtn.getAttribute('data-sitrep-story'), { focusMap: true });
    }
    for (const siteBtn of el.dossierView.querySelectorAll('[data-sitrep-site]')) {
      siteBtn.onclick = () => {
        const key = siteBtn.getAttribute('data-sitrep-site');
        const site = sitrep.sites.find(s => s.key === key);
        if (!site) return;
        if (isFilterActive('site', site.name)) {
          state.sitrepFilter = null;
        } else {
          state.sitrepFilter = { kind: 'site', label: site.name, incidentIds: new Set(site.incidentIds) };
          state.theater = 'custom';
          renderTheaterBar();
          zoomToLonLat(site.lng, site.lat, Math.max(zoomTransform.k, 4.4));
        }
        renderTheaterSitrep();
      };
    }
    const allAssets = [...sitrep.assets.air, ...sitrep.assets.strikeAd, ...sitrep.assets.naval, ...sitrep.assets.groundUnits];
    for (const assetBtn of el.dossierView.querySelectorAll('[data-sitrep-asset]')) {
      assetBtn.onclick = () => {
        const key = assetBtn.getAttribute('data-sitrep-asset');
        const hit = allAssets.find(a => a.key === key);
        if (!hit) return;
        state.sitrepFilter = isFilterActive('asset', hit.label)
          ? null
          : { kind: 'asset', label: hit.label, incidentIds: new Set(hit.incidentIds) };
        renderTheaterSitrep();
      };
    }
    for (const tacBtn of el.dossierView.querySelectorAll('[data-sitrep-tactic]')) {
      tacBtn.onclick = () => {
        const lbl = tacBtn.getAttribute('data-sitrep-tactic');
        const hit = sitrep.tactics.find(t => t.label === lbl);
        if (!hit) return;
        state.sitrepFilter = isFilterActive('tactic', hit.label)
          ? null
          : { kind: 'tactic', label: hit.label, incidentIds: new Set(hit.incidentIds) };
        renderTheaterSitrep();
      };
    }
    const clearFilterBtn = document.getElementById('clearSitrepFilterBtn');
    if (clearFilterBtn) {
      clearFilterBtn.onclick = () => {
        state.sitrepFilter = null;
        renderTheaterSitrep();
      };
    }
  }

  function bindDossierModeBar() {
    for (const btn of el.dossierView.querySelectorAll('[data-dmode]')) {
      btn.onclick = () => {
        const mode = btn.getAttribute('data-dmode');
        const sid = btn.getAttribute('data-dstory');
        if (mode === 'sitrep' && sid) {
          selectStorySitrep(sid, { focusMap: false, openDrawer: false });
        } else {
          state.dossierMode = 'incident';
          renderPins();
          renderRightRail();
        }
      };
    }
  }

  function renderDossier() {
    const act = state.activities.find(a => a.id === state.selectedId);
    if (!act) {
      el.dossierView.innerHTML = '<div class="empty-state">Select any map marker or situation card on the left to inspect its OSINT dossier, coordinate pivots, and supporting coverage.</div>';
      return;
    }

    const color = sevColor(act.score);
    const isDev = act.evidenceState !== 'confirmed';
    const isSensor = act.confidence === 'authoritative';
    const sig = act.signalBreakdown || {};
    const precLabel = PRECISION_LABELS[act.locationPrecision] || act.locationPrecision || 'Unknown';
    const hasCoords = Number.isFinite(act.lat) && Number.isFinite(act.lng);
    const pivots = buildOsintPivots(act);
    const verBadge = isSensor
      ? '◆ Verified Agency'
      : isDev
        ? `○ Developing (${act.sourceDiversity || 1} origin)`
        : `● Confirmed (${act.sourceDiversity || 2} origins)`;

    const momBadge = sig.isAnomalous
      ? `<span class="pill-badge mom-anomalous">⚡ SURGE ${(sig.surgeRatio || 3).toFixed(1)}×</span>`
      : sig.momentum === 'rising'
        ? '<span class="pill-badge" style="color:var(--elev);border-color:var(--elev)">↑ RISING</span>'
        : sig.momentum === 'cooling'
          ? '<span class="pill-badge" style="color:var(--text-3)">↓ COOLING</span>'
          : '';

    const highlights = (act.highlights || []).map(h => `<span class="signal-chip">${escapeHtml(h)}</span>`).join('');
    const parties = (act.parties || []).map(p => `<span class="actor-chip">${escapeHtml(p)}</span>`).join('');
    const articles = act.topArticles || [];
    const originsN = act.sourceDiversity || 1;
    const cachedPts = state.trendCache.get(act.id) || [];

    const dossierGeo = formatGeoBadge(act);
    const countryCode = act.theater?.code || null;
    const countryWatched = countryCode ? Notif.isWatched(state.watchlist, { kind: 'country', code: countryCode }) : false;
    const dossierTitle = incidentTitle(act);
    const rawDossierBrief = act.brief || act.description || '';
    const cleanedDossierBrief = trimRedundantBrief(dossierTitle, rawDossierBrief);
    const briefHtml = cleanedDossierBrief
      ? `<div class="dossier-brief">${escapeHtml(cleanedDossierBrief)}</div>`
      : `<div class="dossier-brief dossier-brief-muted">${act.isMediaOnly ? 'Video/media dispatch — open source link below for clip.' : 'Headline-only wire flash — open source link below for full report.'}</div>`;
    el.dossierView.innerHTML = `
      <div class="dossier-pad">
        ${renderDossierModeBar(act.storyline?.id, 'incident')}
        <div>
          <div class="dossier-kicker-row">
            <span class="dossier-cat" style="color:${color}">${escapeHtml(act.type || 'Unclassified')}</span>
            <span class="precision-chip">${escapeHtml(precLabel)}</span>
          </div>
          <div class="dossier-title-row" style="margin-top:4px">
            <h2 class="dossier-region">${escapeHtml(dossierTitle)}</h2>
          </div>
          <div class="dossier-geo-row">
            <span class="geo-tag ${dossierGeo.isSite ? 'is-site' : ''}">${escapeHtml(dossierGeo.text)}</span>
            <div class="dossier-actions-inline">
              ${countryCode ? `<button type="button" class="watch-btn ${countryWatched ? 'watched' : ''}" data-watch-kind="country" data-watch-code="${escapeHtml(countryCode)}" data-watch-label="${escapeHtml(act.theater?.name || countryCode)}" aria-pressed="${countryWatched}" title="${countryWatched ? 'Watching country — click to unwatch' : 'Watch country for alerts'}">${countryWatched ? '★ Watching' : '☆ Watch ' + escapeHtml(countryCode)}</button>` : ''}
              <button type="button" id="copySitLinkBtn" class="link-action" title="Copy shareable link to this situation">Copy link</button>
              ${hasCoords ? '<button type="button" id="centerPinBtn" class="link-action">Center pin ⌖</button>' : ''}
            </div>
          </div>
          <div class="badge-row" style="margin-top:8px">
            <span class="pill-badge" style="color:${color};border-color:${color}">${act.score != null ? Number(act.score).toFixed(1) : '—'} / 10</span>
            <span class="pill-badge">${escapeHtml(verBadge)}</span>
            ${momBadge}
          </div>
        </div>

        ${briefHtml}

        ${pivots.length ? `
          <div class="osint-pivots-box">
            <div class="osint-pivots-head">
              <span class="section-label" style="margin:0">OSINT Coordinate Pivots</span>
              <span class="mono-muted">${escapeHtml(formatCoords(act.lat, act.lng))}${isSiteSpecific(act) ? '' : ' · Area'}</span>
            </div>
            <div class="osint-pivots">
              ${pivots.map(pv => `<a class="pivot-link" href="${escapeHtml(pv.url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(pv.title)}">${escapeHtml(pv.label)} ↗</a>`).join('')}
            </div>
          </div>` : ''}

        ${(highlights || parties) ? `
          <div>
            <div class="section-label">Key Signals &amp; Actors</div>
            <div class="chip-wrap">${highlights}${parties}</div>
          </div>` : ''}

        <div id="dossierEvolutionSlot">${renderEvolutionHtml(act, cachedPts)}</div>
        <div id="dossierTrendSlot"></div>

        <button class="icon-pill" type="button" id="forecastSituation">Forecast this</button>
        ${storyPanel(act)}

        <div>
          <div class="section-label">Supporting Coverage (${articles.length} · ${originsN} independent origin${originsN === 1 ? '' : 's'})</div>
          <div class="coverage-list">
            ${articles.length ? articles.map(a => `
              <a class="coverage-card ${a.syndicated ? 'is-syndicated' : ''}" href="${escapeHtml(safeUrl(a.url))}" target="_blank" rel="noopener noreferrer">
                <div class="coverage-head">
                  <span class="coverage-src-wrap"><span>${escapeHtml(a.source || 'Source')}</span>${coverageTagHtml(a)}</span>
                  <span>${escapeHtml(formatRelativeAgo(a.publishedAt))} ↗</span>
                </div>
                <div class="coverage-title">${escapeHtml(a.title || '')}</div>
                ${a.snippet ? `<div class="coverage-snippet">${escapeHtml(a.snippet)}</div>` : ''}
              </a>
            `).join('') : '<div class="empty-state">No linked articles.</div>'}
          </div>
        </div>
        ${debugInspectorPanel(act, articles)}
      </div>
    `;

    bindDossierModeBar();
    document.getElementById('forecastSituation').onclick = () =>
      window.openForecast(Forecast.snapshot(act, state.envelope?.lastFetch, related(act)));
    const linked = document.getElementById('storyForecasts');
    if (linked) linked.onclick = () => window.openStoryForecasts(act.storyline);
    for (const child of el.dossierView.querySelectorAll('.story-step')) {
      child.onclick = () => selectSituation(child.dataset.sit, { focusMap: true });
    }
    for (const jump of el.dossierView.querySelectorAll('[data-jump-sit]')) {
      jump.onclick = () => selectSituation(jump.dataset.jumpSit, { focusMap: true });
    }
    for (const wBtn of el.dossierView.querySelectorAll('[data-watch-kind]')) {
      wBtn.onclick = () => handleWatchElement(wBtn);
    }
    const copyLinkBtn = document.getElementById('copySitLinkBtn');
    if (copyLinkBtn) {
      copyLinkBtn.onclick = async () => {
        const href = Notif.buildDeepLinkUrl(location.href, act.id);
        const copied = await copyTextToClipboard(href);
        copyLinkBtn.textContent = copied ? 'Copied ✓' : 'Link ready';
        setTimeout(() => { if (copyLinkBtn.isConnected) copyLinkBtn.textContent = 'Copy link'; }, 1800);
      };
    }
    bindDebugInspector(act);
    const centerBtn = document.getElementById('centerPinBtn');
    if (centerBtn && hasCoords) {
      centerBtn.addEventListener('click', () => {
        state.theater = 'custom';
        renderTheaterBar();
        zoomToLonLat(act.lng, act.lat, Math.max(zoomTransform.k, 4.2));
      });
    }

    // Render cached sparkline immediately if already loaded (zero flash)
    if (cachedPts.length >= 2) mountTrendSparkline(cachedPts, color);
  }

  function mountTrendSparkline(points, color) {
    const slot = document.getElementById('dossierTrendSlot');
    if (!slot || !points || points.length < 2) return;
    const scores = points.map(p => Number(p.score) || 0).filter(n => n > 0);
    if (scores.length < 2) return;
    const coords = scores.map((v, i) => {
      const px = 6 + (i / (scores.length - 1)) * 248;
      const py = 38 - ((Math.max(1, Math.min(10, v)) - 1) / 9) * 30;
      return `${px.toFixed(1)},${py.toFixed(1)}`;
    }).join(' ');
    slot.innerHTML = `
      <div class="dossier-trend">
        <div class="trend-head">
          <span>7-Day Severity Trajectory</span>
          <span style="color:var(--text-1)">${scores[0].toFixed(1)} → ${scores[scores.length - 1].toFixed(1)} / 10</span>
        </div>
        <svg viewBox="0 0 260 44" class="trend-svg">
          <polyline fill="none" stroke="${color}" stroke-width="2" points="${coords}" />
        </svg>
      </div>
    `;
  }

  async function loadTrendIfAvailable(act) {
    const url = apiUrl(`/api/trends/${encodeURIComponent(act.id)}?days=7`);
    if (!url) return; // Cleanly skipped in pure SNAPSHOT mode (zero 404s, zero flash)
    try {
      const res = await fetch(url);
      if (!res.ok) return;
      const data = await res.json();
      const pts = Array.isArray(data.trend) ? data.trend : [];
      state.trendCache.set(act.id, pts);
      if (state.selectedId === act.id && pts.length >= 2) {
        const evoSlot = document.getElementById('dossierEvolutionSlot');
        if (evoSlot) evoSlot.innerHTML = renderEvolutionHtml(act, pts);
        mountTrendSparkline(pts, sevColor(act.score));
      }
    } catch { /* silent fail-open */ }
  }

  function renderWire() {
    const activeIds = new Set(state.activities.map(a => a.id));
    const filtered = state.wireFilter === 'linked'
      ? state.news.filter(n => n.situationId && activeIds.has(n.situationId))
      : state.news;

    el.wireCountBadge.textContent = String(state.news.length);
    el.mWireCount.textContent = String(state.news.length);

    if (!filtered.length) {
      el.wireList.innerHTML = '<div class="empty-state">No OSINT wire items in the current 48h window.</div>';
      return;
    }

    el.wireList.innerHTML = filtered.map(item => {
      const linked = item.situationId && activeIds.has(item.situationId);
      const score = item.score != null ? Number(item.score).toFixed(1) : null;
      const color = sevColor(item.score);
      return `
        <article class="wire-item ${item.isBreaking ? 'breaking' : ''}">
          <div class="wire-top">
            <span>${escapeHtml(item.source || 'Wire')}${item.category ? ' · ' + escapeHtml(item.category) : ''}</span>
            ${score ? `<span class="sev-pill" style="color:${color}">${score}</span>` : ''}
          </div>
          ${item.event?.development === 'resolution' ? '<span class="signal-chip">Resolution update</span>' : ''}
          <div class="wire-headline">${escapeHtml(item.title || '')}</div>
          <div class="wire-actions">
            <span>${escapeHtml(formatRelativeAgo(item.publishedAt || item.pubDate))}</span>
            <div style="display:flex;gap:10px;align-items:center">
              ${linked ? `<button type="button" class="wire-link" data-wire-sit="${escapeHtml(item.situationId)}">Open Dossier →</button>` : ''}
              <a class="wire-link" href="${escapeHtml(safeUrl(item.url || item.link))}" target="_blank" rel="noopener noreferrer">Source ↗</a>
            </div>
          </div>
        </article>
      `;
    }).join('');
  }

  function renderAll() {
    renderTopBar();
    renderLeftControls();
    renderTheaterBar();
    renderSituationList();
    renderPins();
    renderRightRail();
  }

  // ── Collapsible Left & Right Rails + Mobile 3-Tab Switcher ─────────────────
  function isTabletViewport() {
    return window.innerWidth >= 900 && window.innerWidth <= 1279;
  }

  function saveLayoutPrefs() {
    try {
      localStorage.setItem(LAYOUT_KEY, JSON.stringify({
        leftCollapsed: state.leftCollapsed,
        rightCollapsed: state.rightCollapsed,
      }));
    } catch { /* ignore storage errors */ }
  }

  function applyRailLayout() {
    const tablet = isTabletViewport();
    el.workspace.classList.toggle('left-collapsed', state.leftCollapsed);
    el.workspace.classList.toggle('right-collapsed', !tablet && state.rightCollapsed);
    const rightClosed = tablet ? !el.intelRail.classList.contains('drawer-open') : state.rightCollapsed;
    el.reopenLeftBtn?.classList.toggle('hidden', !state.leftCollapsed);
    el.reopenRightBtn?.classList.toggle('hidden', !rightClosed);
    el.collapseLeftBtn?.setAttribute('aria-expanded', String(!state.leftCollapsed));
    el.reopenLeftBtn?.setAttribute('aria-expanded', String(!state.leftCollapsed));
    el.closeTabletRail?.setAttribute('aria-expanded', String(!rightClosed));
    el.reopenRightBtn?.setAttribute('aria-expanded', String(!rightClosed));
    el.reopenDossierDot?.classList.toggle('hidden', !state.selectedId);
  }

  function setLeftCollapsed(collapsed) {
    state.leftCollapsed = Boolean(collapsed);
    saveLayoutPrefs();
    applyRailLayout();
    if (mapReady) resizeMap();
  }

  function setRightCollapsed(collapsed) {
    if (isTabletViewport()) {
      el.intelRail.classList.toggle('drawer-open', !collapsed);
    } else {
      state.rightCollapsed = Boolean(collapsed);
      saveLayoutPrefs();
    }
    applyRailLayout();
    if (mapReady) resizeMap();
  }

  function setMobileTab(tab) {
    state.mobileTab = tab;
    el.workspace.setAttribute('data-mtab', tab);
    if (tab === 'dossier') state.rightTab = 'dossier';
    if (tab === 'wire') state.rightTab = 'wire';
    el.mobileTabs.querySelectorAll('.mobile-tab').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-mtab') === tab);
    });
    renderRightRail();
  }

  // ── Data Loading & Dual-Mode Cold-Start Recovery ──────────────────────────
  function applyActivitiesPayload(data, { fromSnapshot = false } = {}) {
    if (!data || !Array.isArray(data.activities)) return;
    // Never wipe a populated snapshot with an empty cold-boot `bootstrap` payload while Render warms up!
    if (!fromSnapshot && data.source === 'bootstrap' && data.activities.length === 0) {
      if (state.activities.length > 0) {
        renderTopBar();
        return;
      }
      if (IS_GITHUB_PAGES) {
        useStaticSnapshot = true;
        hydrateSnapshotFallback();
        return;
      }
    }
    if (!fromSnapshot && CONFIGURED_API && data.activities.length > 0) {
      useStaticSnapshot = false;
    }
    state.envelope = data;
    const prior = state.activities.find(a => a.id === state.selectedId)?.storyline;
    const hadBaseline = state.prevActivityIndex instanceof Map && state.prevActivityIndex.size > 0;
    const watchedHits = hadBaseline && state.watchlist.length > 0
      ? Notif.diffWatchedActivities(state.prevActivityIndex, data.activities, state.watchlist, data.lastFetch || new Date().toISOString())
      : [];
    if (data.activities.length > 0) {
      state.prevActivityIndex = Notif.snapshotActivityIndex(data.activities);
    }
    state.activities = data.activities;
    window.observeForecasts?.(data.activities);
    if (state.selectedId && !state.activities.some(a => a.id === state.selectedId)) {
      state.selectedId = (prior && state.activities.find(a => a.storyline?.id === prior.id && a.id === a.storyline.leadId)?.id) || null;
    }
    if (state.dossierMode === 'sitrep' && !isKineticStoryId(state.selectedStoryId)) {
      state.dossierMode = 'incident';
      state.adsbPlotOnMap = false;
    }
    renderAll();
    if (watchedHits.length) dispatchIncomingAlerts(watchedHits, { isLocal: true });
    resolvePendingDeepLink({ fromSnapshot });
  }

  function resolvePendingDeepLink({ fromSnapshot = false } = {}) {
    const link = state.pendingDeepLink;
    if (!link || (!link.sitId && !link.storyId) || !state.activities.length) return;
    let target = null;
    if (link.sitId) {
      target = state.activities.find(a => a.id === link.sitId) || null;
    } else if (link.storyId) {
      target = state.activities.find(a => a.storyline?.id === link.storyId && a.id === a.storyline.leadId)
        || state.activities.find(a => a.storyline?.id === link.storyId)
        || null;
      if (target) viewMode.value = 'story';
    }
    if (target) {
      state.pendingDeepLink = null;
      if (link.storyId && isKineticStoryId(target.storyline?.id)) {
        selectStorySitrep(target.storyline.id, { focusMap: true });
      } else {
        selectSituation(target.id, { focusMap: true, updateUrl: false });
      }
      return;
    }
    // If we are only looking at a fallback snapshot while a live backend is configured, wait for live hydration.
    if (fromSnapshot && CONFIGURED_API) return;
    state.pendingDeepLink = null;
    showInfoToast('Linked situation is no longer active in the 48h window.');
  }

  function applyNewsPayload(items) {
    if (!Array.isArray(items)) return;
    if (items.length === 0 && state.news.length > 0 && useStaticSnapshot) return;
    state.news = items;
    window.observeForecastWire?.(items);
    renderWire();
  }

  async function fetchJsonWithTimeout(url, timeoutMs = 4500) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  function hydrateSnapshotFallback() {
    return hydrateAll(true);
  }

  async function fetchWithFallback(endpoint, snapshot) {
    const primary = apiUrl(endpoint, snapshot);
    const data = await fetchJsonWithTimeout(primary, !snapshot && IS_GITHUB_PAGES ? 4500 : 12000);
    const warming = endpoint === '/api/activities' && data?.source === 'bootstrap' && !data.activities?.length;
    if (!snapshot && IS_GITHUB_PAGES && (!data || warming)) {
      return { data: await fetchJsonWithTimeout(apiUrl(endpoint, true), 8000), snapshot: true };
    }
    return { data, snapshot };
  }

  // Each request owns its fallback. Only activities determine the map transport.
  async function hydrateAll(snapshot = useStaticSnapshot) {
    const { envelope, news, escalations } = state;
    await Promise.all([
      fetchWithFallback('/api/activities', snapshot).then(({ data, snapshot }) => {
        if (state.envelope !== envelope) return; // A newer payload already won.
        useStaticSnapshot = snapshot;
        if (data) applyActivitiesPayload(data, { fromSnapshot: snapshot });
        else renderTopBar();
      }),
      fetchWithFallback('/api/news', snapshot).then(({ data }) => {
        if (data && state.news === news) applyNewsPayload(data.news || data.items || []);
      }),
      fetchWithFallback('/api/escalations', snapshot).then(({ data }) => {
        if (Array.isArray(data?.escalations) && state.escalations === escalations) {
          state.escalations = typeof Notif !== 'undefined'
            ? Notif.mergeAlerts(data.escalations).slice(0, 50)
            : data.escalations;
          if (typeof handleInitialCatchUp === 'function') handleInitialCatchUp();
          renderTopBar();
        }
      }),
    ]);
  }

  function connectWebSocket() {
    const url = wsUrl();
    if (!url) return;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;

    try {
      ws = new WebSocket(url);
    } catch { return; }

    ws.onopen = () => {
      wsConnected = true;
      wsRetryMs = 3000;
      renderTopBar();
    };

    ws.onmessage = event => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'init') {
          applyActivitiesPayload(msg);
          if (Array.isArray(msg.news) && msg.news.length) applyNewsPayload(msg.news);
        } else if (msg.type === 'activities_update') {
          applyActivitiesPayload(msg);
        } else if (msg.type === 'news_update') {
          applyNewsPayload(msg.items || msg.news || []);
        } else if (msg.type === 'escalation' && Array.isArray(msg.escalations)) {
          dispatchIncomingAlerts(msg.escalations, { isLocal: false });
        }
      } catch { /* ignore malformed ws frame */ }
    };

    ws.onclose = () => {
      wsConnected = false;
      renderTopBar();
      clearTimeout(wsRetryTimer);
      wsRetryTimer = setTimeout(() => {
        wsRetryMs = Math.min(30000, wsRetryMs * 1.6);
        connectWebSocket();
      }, wsRetryMs);
    };

    ws.onerror = () => { try { ws.close(); } catch { /* ignore */ } };
  }

  // Retry the actual endpoints so an unreachable health check never blocks Pages.
  async function probeLiveRecovery() {
    if (useStaticSnapshot || !wsConnected) {
      await hydrateAll(IS_GITHUB_PAGES && !CONFIGURED_API);
      if (CONFIGURED_API) connectWebSocket();
    }
  }

  // ── Watch-Floor Notification Engine (Sound, Tab Badge, Watchlist, Digest) ──
  function updateTabAttention() {
    document.title = Notif.formatTabTitle(BASE_TITLE, state.bgUnreadCount);
    if (el.appFavicon) {
      el.appFavicon.href = state.bgUnreadCount > 0
        ? Notif.buildFaviconPngDataUri({ unreadCount: state.bgUnreadCount, urgent: state.bgUnreadUrgent })
        : './assets/favicon-32x32.png';
    }
  }

  function clearTabAttention() {
    if (state.bgUnreadCount === 0 && !state.bgUnreadUrgent) return;
    state.bgUnreadCount = 0;
    state.bgUnreadUrgent = false;
    updateTabAttention();
  }

  function markAlertsRead({ clearUnseenNow = true } = {}) {
    Notif.saveLastSeenAt(new Date().toISOString());
    clearTabAttention();
    if (clearUnseenNow) {
      state.unseenAlertIds.clear();
      state.catchUp = null;
      state.ackPendingClose = false;
      renderAlertCenter();
    }
  }

  function flushPendingPopoverAck() {
    if (!state.ackPendingClose) return;
    state.unseenAlertIds.clear();
    state.catchUp = null;
    state.ackPendingClose = false;
    renderAlertCenter();
  }

  function handleInitialCatchUp() {
    if (state.initialEscalationsHandled) return;
    state.initialEscalationsHandled = true;
    const nowIso = new Date().toISOString();
    const lastSeen = Notif.loadLastSeenAt();
    const cu = Notif.computeCatchUp(getAllAlerts(), lastSeen, nowIso);
    if (cu.firstVisit) {
      Notif.saveLastSeenAt(nowIso);
      return;
    }
    if (cu.missed.length > 0) {
      state.catchUp = cu;
      for (const id of cu.unseenIds) state.unseenAlertIds.add(id);
      if (cu.urgentCount > 0) {
        showCatchUpToast(cu);
      }
    } else {
      Notif.saveLastSeenAt(nowIso);
    }
  }

  function handleWatchElement(node) {
    if (!node) return;
    const kind = node.getAttribute('data-watch-kind');
    const item = kind === 'country'
      ? { kind: 'country', code: node.getAttribute('data-watch-code'), label: node.getAttribute('data-watch-label') }
      : {
          kind: 'story',
          storyId: node.getAttribute('data-watch-id'),
          storyKey: node.getAttribute('data-watch-key'),
          label: node.getAttribute('data-watch-label'),
        };
    const res = Notif.toggleWatch(state.watchlist, item);
    state.watchlist = Notif.saveWatchlist(res.list);
    renderAlertCenter();
    renderSituationList();
    renderDossier();
  }

  function toggleSoundPreference() {
    const turningOn = !state.notifPrefs.soundEnabled;
    state.notifPrefs = Notif.savePrefs({ ...state.notifPrefs, soundEnabled: turningOn });
    if (turningOn) {
      Notif.unlockAudio();
      Notif.playPing('soft', { force: true, volume: state.notifPrefs.volume });
    }
    syncNotificationControls();
  }

  function pushToast({ toastClass = 'toast-info', badge = 'NOTICE', badgeColor = 'var(--snap)', headline = '', detail = '', sitId = '', action = '', durationMs = 8500 }) {
    if (!el.toastStack || !headline) return;
    while (el.toastStack.children.length >= 3) {
      el.toastStack.firstElementChild?.remove();
    }
    const card = document.createElement('div');
    card.className = `toast-card ${toastClass}`;
    card.dataset.sitId = sitId || '';
    card.dataset.toastAction = action || '';
    card.setAttribute('role', 'status');
    card.innerHTML = `
      <div class="toast-body">
        <div class="toast-head">
          <span class="toast-badge" style="color:${badgeColor}">${escapeHtml(badge)}</span>
          ${detail ? `<span class="toast-meta">${escapeHtml(detail)}</span>` : ''}
        </div>
        <div class="toast-title">${escapeHtml(headline)}</div>
      </div>
      <button type="button" class="toast-dismiss" aria-label="Dismiss notification">✕</button>
    `;
    el.toastStack.appendChild(card);
    const timer = setTimeout(() => {
      card.classList.add('toast-leaving');
      setTimeout(() => card.remove(), 220);
    }, durationMs);
    card._dismissTimer = timer;
  }

  function showInfoToast(message) {
    pushToast({ toastClass: 'toast-info', badge: 'NOTICE', badgeColor: 'var(--snap)', headline: message, durationMs: 5500 });
  }

  function showCatchUpToast(cu) {
    if (!cu?.missed?.length) return;
    pushToast({
      toastClass: 'toast-critical',
      badge: `▲ CATCH-UP (${cu.awayLabel})`,
      badgeColor: 'var(--crit)',
      headline: `${cu.missed.length} new alert${cu.missed.length === 1 ? '' : 's'}${cu.urgentCount ? ` (${cu.urgentCount} critical)` : ''} — click to review`,
      action: 'open-alerts',
      durationMs: 10000,
    });
  }

  function showEscalationToast(alert, { extraCount = 0 } = {}) {
    if (!alert) return;
    const meta = Notif.describeAlertKind(alert);
    const color = alert.kind === 'watched' || alert.kind === 'forecast' ? 'var(--snap)' : sevColor(alert.score);
    const delta = Notif.formatAlertDelta(alert);
    const title = alert.eventTitle || alert.name || alert.title || 'Situation alert';
    const extra = extraCount > 0 ? ` (+${extraCount} more)` : '';
    const detail = alert.kind === 'forecast' && alert.latestHeadline
      ? `${delta}${extra}`
      : `${delta}${extra}`;
    pushToast({
      toastClass: meta.toastClass,
      badge: meta.badge,
      badgeColor: color,
      headline: alert.kind === 'forecast' && alert.latestHeadline ? `${title} — ${alert.latestHeadline}` : title,
      detail,
      sitId: alert.situationId || '',
      action: alert.kind === 'forecast' ? 'open-forecast' : '',
      durationMs: 9000,
    });
  }

  function notifyDesktop(list, { force = false } = {}) {
    if (!force && !state.notifPrefs.desktopEnabled) return;
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    const bgOnly = state.notifPrefs.desktopMode === 'background';
    if (!force && bgOnly && !document.hidden && document.hasFocus()) return;
    for (const a of list.slice(0, 2)) {
      const formatted = Notif.formatDesktopNotification(a);
      try {
        const n = new Notification(formatted.title, {
          body: formatted.body,
          icon: Notif.renderNotificationIconDataUri(formatted.kind),
          badge: './assets/favicon-32x32.png',
          tag: formatted.tag,
        });
        n.onclick = () => {
          try { window.focus(); } catch { /* ignore */ }
          if (a.kind === 'forecast') {
            document.getElementById('forecastBtn')?.click();
          } else if (a.situationId) {
            selectSituation(a.situationId, { focusMap: true });
          }
          try { n.close(); } catch { /* ignore */ }
        };
      } catch { /* ignore notification errors */ }
    }
  }

  function dispatchIncomingAlerts(rawList, { isLocal = false } = {}) {
    if (!Array.isArray(rawList) || !rawList.length) return;
    const existingIds = new Set(getAllAlerts().map(a => a.id));
    const normalized = rawList.map(Notif.normalizeAlert).filter(Boolean);
    const genuinelyNew = [];
    const seenBatch = new Set();
    for (const a of normalized) {
      if (existingIds.has(a.id) || seenBatch.has(a.id)) continue;
      seenBatch.add(a.id);
      genuinelyNew.push(a);
    }

    if (isLocal) {
      state.localAlerts = Notif.saveLocalAlerts([...normalized, ...state.localAlerts]);
    } else {
      state.escalations = Notif.mergeAlerts(normalized, state.escalations).slice(0, 50);
    }

    if (!genuinelyNew.length) {
      renderAlertCenter();
      return;
    }

    const matching = genuinelyNew.filter(a => Notif.matchesPrefs(a, state.notifPrefs, state.watchlist));
    if (!matching.length) {
      renderAlertCenter();
      return;
    }

    for (const a of matching) state.unseenAlertIds.add(a.id);

    const urgent = matching.some(Notif.isUrgentAlert);
    const onlyForecast = matching.every(a => a.kind === 'forecast');
    const tier = urgent ? 'urgent' : onlyForecast ? 'forecast' : 'soft';
    if (document.hidden) {
      state.bgUnreadCount += matching.length;
      state.bgUnreadUrgent = state.bgUnreadUrgent || urgent;
      updateTabAttention();
    }

    if (state.notifPrefs.soundEnabled && alertCooldown.shouldPing(urgent ? 'urgent' : 'soft')) {
      Notif.playPing(tier, { enabled: true, volume: state.notifPrefs.volume });
    }

    const ordered = [...matching].sort((a, b) =>
      Number(Notif.isUrgentAlert(b)) - Number(Notif.isUrgentAlert(a))
      || (Number(b.score) || 0) - (Number(a.score) || 0)
    );
    showEscalationToast(ordered[0], { extraCount: ordered.length - 1 });
    notifyDesktop(ordered);
    renderAlertCenter();
  }

  window.GAMNotify = {
    onForecastSignal({ count = 1, question = '', reason = 'evidence', latestHeadline = '' } = {}) {
      if (!state.notifPrefs.forecastPings) return;
      const nowIso = new Date().toISOString();
      const alert = Notif.normalizeAlert({
        id: `forecast:${Date.now()}:${count}`,
        kind: 'forecast',
        forecastReason: reason,
        latestHeadline: latestHeadline || '',
        localOnly: true,
        count,
        name: question || 'Tracked forecast updated',
        eventTitle: question || 'Tracked forecast matched new reporting',
        type: reason === 'due' ? 'Forecast Due' : 'Forecast',
        recordedAt: nowIso,
        time: nowIso,
      });
      dispatchIncomingAlerts([alert], { isLocal: true });
    },
  };

  // ── Event Wiring ───────────────────────────────────────────────────────────
  el.topCounters.addEventListener('click', e => {
    const btn = e.target.closest('[data-status]');
    if (!btn) return;
    const st = btn.getAttribute('data-status');
    state.statusFilter = state.statusFilter === st ? null : st;
    renderAll();
  });

  el.evidenceTabs.addEventListener('click', e => {
    const btn = e.target.closest('[data-evtab]');
    if (!btn) return;
    state.evidenceTab = btn.getAttribute('data-evtab');
    state.statusFilter = null;
    renderAll();
  });

  el.searchInput.addEventListener('input', e => {
    state.search = e.target.value.trim();
    renderSituationList();
    renderPins();
  });

  el.categorySelect.addEventListener('change', e => {
    state.category = e.target.value;
    renderSituationList();
    renderPins();
  });

  if (el.incidentScopeBar) {
    el.incidentScopeBar.addEventListener('click', e => {
      const btn = e.target.closest('[data-scope]');
      if (!btn) return;
      state.incidentScope = btn.getAttribute('data-scope');
      renderSituationList();
      renderPins();
    });
  }

  el.situationList.addEventListener('click', e => {
    if (e.target.id === 'resetFiltersBtn') {
      state.evidenceTab = 'ALL';
      state.incidentScope = 'all';
      state.statusFilter = null;
      state.category = 'ALL';
      state.search = '';
      el.searchInput.value = '';
      renderAll();
      return;
    }
    if (e.target.id === 'resetScopeBtn') {
      state.incidentScope = 'all';
      renderSituationList();
      renderPins();
      return;
    }
    if (e.target.closest('#viewStandaloneBtn')) {
      state.incidentScope = 'standalone';
      viewMode.value = 'incident';
      renderSituationList();
      renderPins();
      return;
    }
    const watchBtn = e.target.closest('[data-watch-kind]');
    if (watchBtn) {
      e.stopPropagation();
      handleWatchElement(watchBtn);
      return;
    }
    const openStory = e.target.closest('[data-open-story]');
    if (openStory) {
      e.stopPropagation();
      const targetAct = state.activities.find(a => a.id === openStory.getAttribute('data-open-story'));
      viewMode.value = 'story';
      if (targetAct?.storyline?.id && isKineticStoryId(targetAct.storyline.id)) {
        selectStorySitrep(targetAct.storyline.id, { focusMap: true });
      } else {
        selectSituation(openStory.getAttribute('data-open-story'), { focusMap: true });
      }
      return;
    }
    const sitrepCard = e.target.closest('[data-story-sitrep]');
    if (sitrepCard) {
      selectStorySitrep(sitrepCard.getAttribute('data-story-sitrep'), { focusMap: true });
      return;
    }
    const card = e.target.closest('[data-sit]');
    if (card) selectSituation(card.getAttribute('data-sit'), { focusMap: true });
  });

  el.situationList.addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const watchBtn = e.target.closest('[data-watch-kind]');
    if (watchBtn) {
      e.preventDefault();
      e.stopPropagation();
      handleWatchElement(watchBtn);
      return;
    }
    const openStory = e.target.closest('[data-open-story]');
    if (!openStory) return;
    e.preventDefault();
    e.stopPropagation();
    viewMode.value = 'story';
    selectSituation(openStory.getAttribute('data-open-story'), { focusMap: true });
  });

  el.theaterBar.addEventListener('click', e => {
    const btn = e.target.closest('[data-theater]');
    if (!btn) return;
    const th = THEATERS.find(t => t.id === btn.getAttribute('data-theater'));
    if (!th) return;
    state.theater = th.id;
    state.spiderClusterKey = null;
    renderTheaterBar();
    if (!th.center) resetZoom();
    else zoomToLonLat(th.center[0], th.center[1], th.k);
  });

  el.zoomInBtn.addEventListener('click', () => svg.transition().duration(220).call(zoomBehavior.scaleBy, 1.5));
  el.zoomOutBtn.addEventListener('click', () => svg.transition().duration(220).call(zoomBehavior.scaleBy, 1 / 1.5));
  el.zoomResetBtn.addEventListener('click', resetZoom);

  // Pin & Cluster Click + Hover Tooltip (stop pointerdown/mousedown so d3.zoom never hijacks clicks!)
  const pinsNode = pinsG.node();
  const stopPinDrag = e => {
    if (e.target.closest('[data-pin],[data-cluster],[data-spider-close]')) e.stopPropagation();
  };
  pinsNode.addEventListener('pointerdown', stopPinDrag);
  pinsNode.addEventListener('mousedown', stopPinDrag);
  pinsNode.addEventListener('click', e => {
    e.stopPropagation();
    if (e.target.closest('[data-spider-close]')) {
      state.spiderClusterKey = null;
      spiderOpenedTransform = null;
      renderPins();
      return;
    }
    const clusterEl = e.target.closest('[data-cluster]');
    if (clusterEl) {
      handleClusterClick(clusterEl.getAttribute('data-cluster'));
      return;
    }
    const pinEl = e.target.closest('[data-pin]');
    if (pinEl) {
      selectSituation(pinEl.getAttribute('data-pin'), { focusMap: false });
    }
  });

  if (el.toastStack) {
    el.toastStack.addEventListener('click', e => {
      const card = e.target.closest('.toast-card');
      if (!card) return;
      clearTimeout(card._dismissTimer);
      const isDismiss = Boolean(e.target.closest('.toast-dismiss'));
      const action = card.dataset.toastAction;
      const sid = card.dataset.sitId;
      card.remove();
      if (isDismiss) return;
      if (action === 'open-alerts') {
        el.telemetryPopover.classList.add('hidden');
        el.alertPopover.classList.remove('hidden');
        el.alertBtn.setAttribute('aria-expanded', 'true');
        if (state.unseenAlertIds.size > 0) {
          markAlertsRead({ clearUnseenNow: false });
          state.ackPendingClose = true;
        }
        return;
      }
      if (action === 'open-forecast') {
        document.getElementById('forecastBtn')?.click();
        return;
      }
      if (sid) selectSituation(sid, { focusMap: true });
    });
  }

  pinsNode.addEventListener('pointerover', e => {
    const pinEl = e.target.closest('[data-pin]');
    const clusterEl = e.target.closest('[data-cluster]');
    const rect = el.mapStage.getBoundingClientRect();
    let title = '', sub = '';
    if (pinEl) {
      const act = state.activities.find(a => a.id === pinEl.getAttribute('data-pin'));
      if (!act) return;
      title = incidentTitle(act);
      sub = `${formatGeoBadge(act).text} · ${act.type} · ${act.score != null ? Number(act.score).toFixed(1) : '—'}/10 · ${act.evidenceState}`;
    } else if (clusterEl) {
      const c = (pinsNode._clusters || []).find(x => x.key === clusterEl.getAttribute('data-cluster'));
      if (!c) return;
      title = `${c.items.length} co-located situations (${c.items[0].act.region})`;
      sub = 'Click to zoom or fan out pins';
    } else return;

    el.mapTooltip.innerHTML = `<div class="map-tooltip-title">${escapeHtml(title)}</div><div class="map-tooltip-sub">${escapeHtml(sub)}</div>`;
    el.mapTooltip.classList.remove('hidden');
    el.mapTooltip.style.left = `${Math.min(rect.width - 230, Math.max(10, e.clientX - rect.left + 12))}px`;
    el.mapTooltip.style.top = `${Math.min(rect.height - 64, Math.max(10, e.clientY - rect.top - 12))}px`;
  });

  pinsNode.addEventListener('pointerout', e => {
    if (e.target.closest('[data-pin],[data-cluster]')) el.mapTooltip.classList.add('hidden');
  });

  // Plotted Live Military Aircraft Overlay Hover & Click
  const aircraftNode = aircraftG.node();
  if (aircraftNode) {
    const stopAcDrag = e => { if (e.target.closest('[data-aircraft]')) e.stopPropagation(); };
    aircraftNode.addEventListener('pointerdown', stopAcDrag);
    aircraftNode.addEventListener('mousedown', stopAcDrag);
    aircraftNode.addEventListener('click', e => {
      const acEl = e.target.closest('[data-aircraft]');
      if (!acEl) return;
      e.stopPropagation();
      const hex = acEl.getAttribute('data-aircraft');
      if (hex) window.open(`https://globe.adsbexchange.com/?icao=${encodeURIComponent(hex)}`, '_blank', 'noopener,noreferrer');
    });
    aircraftNode.addEventListener('pointerover', e => {
      const acEl = e.target.closest('[data-aircraft]');
      if (!acEl) return;
      const ac = (aircraftNode._aircraft || []).find(x => x.hex === acEl.getAttribute('data-aircraft'));
      if (!ac) return;
      const rect = el.mapStage.getBoundingClientRect();
      const title = `${ac.callsign} · ${ac.icaoType || 'MIL'} (${ac.role})`;
      const sub = [ac.operator || ac.desc || 'Military ADS-B', formatAltitude(ac), ac.speedKt != null ? `${ac.speedKt} kt` : null, `${ac.distanceKm} km`].filter(Boolean).join(' · ');
      el.mapTooltip.innerHTML = `<div class="map-tooltip-title">${escapeHtml(title)}</div><div class="map-tooltip-sub">${escapeHtml(sub)}</div>`;
      el.mapTooltip.classList.remove('hidden');
      el.mapTooltip.style.left = `${Math.min(rect.width - 230, Math.max(10, e.clientX - rect.left + 12))}px`;
      el.mapTooltip.style.top = `${Math.min(rect.height - 64, Math.max(10, e.clientY - rect.top - 12))}px`;
    });
    aircraftNode.addEventListener('pointerout', e => {
      if (e.target.closest('[data-aircraft]')) el.mapTooltip.classList.add('hidden');
    });
  }

  // Right Rail Tabs & Wire Actions
  el.tabDossier.addEventListener('click', () => { state.rightTab = 'dossier'; renderRightRail(); });
  el.tabWire.addEventListener('click', () => { state.rightTab = 'wire'; renderRightRail(); });
  el.wireFilterAll.addEventListener('click', () => {
    state.wireFilter = 'all';
    el.wireFilterAll.classList.add('active');
    el.wireFilterLinked.classList.remove('active');
    renderWire();
  });
  el.wireFilterLinked.addEventListener('click', () => {
    state.wireFilter = 'linked';
    el.wireFilterLinked.classList.add('active');
    el.wireFilterAll.classList.remove('active');
    renderWire();
  });
  el.wireList.addEventListener('click', e => {
    const btn = e.target.closest('[data-wire-sit]');
    if (btn) selectSituation(btn.getAttribute('data-wire-sit'), { focusMap: true });
  });

  // Collapsible Rails, Tablet Drawer & Mobile Bottom Tabs
  el.collapseLeftBtn?.addEventListener('click', () => setLeftCollapsed(true));
  el.reopenLeftBtn?.addEventListener('click', () => setLeftCollapsed(false));
  el.closeTabletRail?.addEventListener('click', () => setRightCollapsed(true));
  el.reopenRightBtn?.addEventListener('click', () => setRightCollapsed(false));
  el.mobileWireToggle?.addEventListener('click', () => {
    el.intelRail.classList.toggle('drawer-open');
    applyRailLayout();
  });
  window.addEventListener('resize', applyRailLayout);
  el.mobileTabs.addEventListener('click', e => {
    const btn = e.target.closest('[data-mtab]');
    if (btn) setMobileTab(btn.getAttribute('data-mtab'));
  });

  // Popovers & Alert Center Controls
  el.telemetryBtn.addEventListener('click', e => {
    e.stopPropagation();
    if (!el.alertPopover.classList.contains('hidden')) {
      el.alertPopover.classList.add('hidden');
      el.alertBtn.setAttribute('aria-expanded', 'false');
      flushPendingPopoverAck();
    }
    const hidden = el.telemetryPopover.classList.toggle('hidden');
    el.telemetryBtn.setAttribute('aria-expanded', String(!hidden));
  });
  el.alertBtn.addEventListener('click', e => {
    e.stopPropagation();
    el.telemetryPopover.classList.add('hidden');
    el.telemetryBtn.setAttribute('aria-expanded', 'false');
    const hidden = el.alertPopover.classList.toggle('hidden');
    el.alertBtn.setAttribute('aria-expanded', String(!hidden));
    if (!hidden) {
      if (state.unseenAlertIds.size > 0) {
        markAlertsRead({ clearUnseenNow: false });
        state.ackPendingClose = true;
      }
    } else {
      flushPendingPopoverAck();
    }
  });
  el.soundQuickBtn?.addEventListener('click', e => {
    e.stopPropagation();
    toggleSoundPreference();
  });
  el.soundToggleBtn?.addEventListener('click', () => toggleSoundPreference());
  el.soundVolumeSlider?.addEventListener('input', e => {
    const pct = Number(e.target.value) || 75;
    if (el.soundVolumeVal) el.soundVolumeVal.textContent = `${pct}%`;
    state.notifPrefs = Notif.savePrefs({ ...state.notifPrefs, volume: pct / 100 });
  });
  el.soundVolumeSlider?.addEventListener('change', () => {
    Notif.unlockAudio();
    Notif.playPing('soft', { force: true, volume: state.notifPrefs.volume });
  });
  el.testPingBtn?.addEventListener('click', () => {
    Notif.unlockAudio();
    Notif.playPing('urgent', { force: true, volume: state.notifPrefs.volume });
    pushToast({
      toastClass: 'toast-critical',
      badge: '▲ ESCALATION TEST',
      badgeColor: 'var(--crit)',
      headline: 'Watch-floor alert chime & banner preview',
      detail: `Vol ${Math.round((state.notifPrefs.volume ?? 0.75) * 100)}%`,
      durationMs: 4500,
    });
    if (state.notifPrefs.desktopEnabled && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      notifyDesktop([{
        id: `test:${Date.now()}`,
        kind: 'escalation',
        eventTitle: 'Watch-floor alert preview (Escalation / Forecast slide-in active)',
        region: 'Global Watch Floor',
        type: 'Test',
        previousScore: 5.0,
        score: 8.2,
      }], { force: true });
    }
  });
  el.desktopModeBtn?.addEventListener('click', () => {
    const nextMode = state.notifPrefs.desktopMode === 'background' ? 'always' : 'background';
    state.notifPrefs = Notif.savePrefs({ ...state.notifPrefs, desktopMode: nextMode });
    syncNotificationControls();
  });
  el.forecastPingBtn?.addEventListener('click', () => {
    state.notifPrefs = Notif.savePrefs({ ...state.notifPrefs, forecastPings: !state.notifPrefs.forecastPings });
    syncNotificationControls();
  });
  el.markAllReadBtn?.addEventListener('click', () => markAlertsRead({ clearUnseenNow: true }));
  el.alertScopeBar?.addEventListener('click', e => {
    const btn = e.target.closest('[data-alert-scope]');
    if (!btn) return;
    state.notifPrefs = Notif.savePrefs({ ...state.notifPrefs, scope: btn.getAttribute('data-alert-scope') });
    renderAlertCenter();
  });
  el.watchlistBar?.addEventListener('click', async e => {
    const copyEnv = e.target.closest('#copyWatchEnvBtn');
    if (copyEnv) {
      e.stopPropagation();
      const val = copyEnv.getAttribute('data-watch-env') || '';
      const ok = await copyTextToClipboard(val);
      copyEnv.textContent = ok ? 'Copied ✓' : 'Copy failed';
      setTimeout(() => { if (copyEnv.isConnected) copyEnv.textContent = 'Copy env'; }, 1800);
      return;
    }
    const btn = e.target.closest('[data-unwatch-kind]');
    if (!btn) return;
    e.stopPropagation();
    const kind = btn.getAttribute('data-unwatch-kind');
    const key = btn.getAttribute('data-unwatch-key');
    const item = kind === 'country' ? { kind: 'country', code: key } : { kind: 'story', storyKey: key, storyId: key };
    const res = Notif.toggleWatch(state.watchlist, item);
    state.watchlist = Notif.saveWatchlist(res.list);
    renderAlertCenter();
    renderSituationList();
    renderDossier();
  });
  el.alertList.addEventListener('click', e => {
    const item = e.target.closest('[data-alert-sit]');
    if (!item) return;
    el.alertPopover.classList.add('hidden');
    el.alertBtn.setAttribute('aria-expanded', 'false');
    flushPendingPopoverAck();
    const kind = item.getAttribute('data-alert-kind');
    const sid = item.getAttribute('data-alert-sit');
    if (kind === 'forecast') {
      document.getElementById('forecastBtn')?.click();
    } else if (sid) {
      selectSituation(sid, { focusMap: true });
    }
  });
  el.notifToggleBtn.addEventListener('click', async () => {
    if (typeof Notification === 'undefined') return;
    if (state.notifPrefs.desktopEnabled && Notification.permission === 'granted') {
      state.notifPrefs = Notif.savePrefs({ ...state.notifPrefs, desktopEnabled: false });
      syncNotificationControls();
      return;
    }
    let perm = Notification.permission;
    if (perm !== 'granted') perm = await Notification.requestPermission();
    const enabled = perm === 'granted';
    state.notifPrefs = Notif.savePrefs({ ...state.notifPrefs, desktopEnabled: enabled });
    syncNotificationControls();
    if (enabled) {
      notifyDesktop([{
        id: `armed:${Date.now()}`,
        kind: 'watched',
        watchLabel: 'GAM',
        eventTitle: 'Browser slide-in notifications enabled for Escalations & Forecasts',
        score: null,
      }], { force: true });
    }
  });
  document.addEventListener('click', e => {
    if (!e.target.closest('#telemetryPopover,#telemetryBtn')) {
      el.telemetryPopover.classList.add('hidden');
      el.telemetryBtn.setAttribute('aria-expanded', 'false');
    }
    if (!e.target.closest('#alertPopover,#alertBtn,#soundQuickBtn')) {
      if (!el.alertPopover.classList.contains('hidden')) {
        el.alertPopover.classList.add('hidden');
        el.alertBtn.setAttribute('aria-expanded', 'false');
        flushPendingPopoverAck();
      }
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) clearTabAttention();
    else if (state.unseenAlertIds.size === 0) Notif.saveLastSeenAt(new Date().toISOString());
  });
  window.addEventListener('focus', () => clearTabAttention());
  window.addEventListener('pagehide', () => {
    if (state.unseenAlertIds.size === 0) Notif.saveLastSeenAt(new Date().toISOString());
  });

  // Keyboard Navigation
  window.addEventListener('keydown', e => {
    const inInput = document.activeElement.matches('input, select, textarea, summary');
    if (e.key === '/' && !inInput) {
      e.preventDefault();
      el.searchInput.focus();
    } else if (e.key === 'Escape') {
      state.spiderClusterKey = null;
      el.telemetryPopover.classList.add('hidden');
      if (!el.alertPopover.classList.contains('hidden')) {
        el.alertPopover.classList.add('hidden');
        flushPendingPopoverAck();
      }
      el.telemetryBtn.setAttribute('aria-expanded', 'false');
      el.alertBtn.setAttribute('aria-expanded', 'false');
      el.intelRail.classList.remove('drawer-open');
      applyRailLayout();
      renderPins();
    } else if (e.key === '[' && !inInput && window.innerWidth >= 900) {
      e.preventDefault();
      setLeftCollapsed(!state.leftCollapsed);
    } else if (e.key === ']' && !inInput && window.innerWidth >= 900) {
      e.preventDefault();
      const rightClosed = isTabletViewport() ? !el.intelRail.classList.contains('drawer-open') : state.rightCollapsed;
      setRightCollapsed(!rightClosed);
    } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !inInput) {
      const groups = groupCards(getFilteredActivities());
      const list = groups.map(g => g.lead);
      if (!list.length) return;
      e.preventDefault();
      const idx = groups.findIndex(g => g.members.some(a => a.id === state.selectedId));
      const next = e.key === 'ArrowDown'
        ? list[(idx + 1) % list.length]
        : list[(idx <= 0 ? list.length : idx) - 1];
      selectSituation(next.id, { focusMap: false });
    }
  });

  // UTC Clock
  function tickClock() {
    el.utcClock.textContent = `${new Date().toISOString().slice(11, 16)} UTC`;
  }

  // ── Bootstrap ──────────────────────────────────────────────────────────────
  el.workspace.setAttribute('data-mtab', state.mobileTab);
  applyRailLayout();
  tickClock();
  syncNotificationControls();
  renderAlertCenter();
  renderTheaterBar();
  setInterval(tickClock, 15000);
  setInterval(probeLiveRecovery, 5 * 60000);

  initMap();
  hydrateAll();
  connectWebSocket();
})();
