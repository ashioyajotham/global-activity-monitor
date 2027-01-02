'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { advanceAlerts, VERSION } = require('../pipeline');
const Notifications = require('../public/notifications');

const t0 = '2027-01-02T08:00:00Z';
const t1 = '2027-01-02T08:10:00Z';
const t2 = '2027-01-02T08:20:00Z';
const t3 = '2027-01-02T08:30:00Z';

function makeSit(overrides = {}) {
    return {
        id: 'sit-1',
        name: 'Kenya · Disaster',
        eventTitle: 'Severe flooding displaces thousands in coastal Kenya',
        region: 'Mombasa',
        type: 'Disaster',
        score: 5.0,
        status: 'elevated',
        evidenceState: 'confirmed',
        confidence: 'corroborated',
        evidenceIds: ['ev-1', 'ev-2'],
        theater: { code: 'KE', name: 'Kenya' },
        storyline: null,
        ...overrides,
    };
}

function memoryStorage() {
    const map = new Map();
    return {
        getItem(k) { return map.has(k) ? map.get(k) : null; },
        setItem(k, v) { map.set(k, String(v)); },
        removeItem(k) { map.delete(k); },
    };
}

// ── Backend advanceAlerts() Tests ────────────────────────────────────────────

test('advanceAlerts cold boot never fires new-critical or front-promoted storms, even on empty initial scan', () => {
    const crit = makeSit({ id: 'sit-crit', score: 8.6, status: 'critical' });
    const front = makeSit({
        id: 'sit-front',
        score: 7.2,
        status: 'elevated',
        storyline: {
            id: 'story-f1',
            key: 'security/AE/IR',
            label: 'Iran · United Arab Emirates',
            kind: 'counter-offensive',
            leadId: 'sit-front',
            parentStoryLabel: 'Iran · Israel · United States',
        },
    });

    // Empty first scan should NOT mark baseline as seeded
    const emptyScan = advanceAlerts([], {}, { now: t0 });
    assert.equal(emptyScan.alerts.length, 0);
    assert.equal(emptyScan.state._meta.seeded, false);

    // First populated scan seeds baselines & active fronts with 0 alerts
    const seedScan = advanceAlerts([crit, front], emptyScan.state, { now: t1 });
    assert.equal(seedScan.alerts.length, 0);
    assert.equal(seedScan.state._meta.seeded, true);
    assert.ok(seedScan.state._meta.seenFronts.includes('security/AE/IR'));
});

test('advanceAlerts emits previousScore, recordedAt, eventTitle, and storyline metadata on confirmed escalation', () => {
    const story = { id: 'story-k1', key: 'security/RU/UA', label: 'Russia · Ukraine', kind: 'bilateral', leadId: 'sit-esc' };
    const base = makeSit({ id: 'sit-esc', score: 5.0, status: 'elevated', storyline: story });
    let state = advanceAlerts([base], {}, { now: t0 }).state;

    const higher = { ...base, score: 8.2, status: 'critical', evidenceIds: ['ev-1', 'ev-2', 'ev-3'] };
    // Scan 1 of escalation: pending confirmation (0 alerts)
    let step = advanceAlerts([higher], state, { now: t1 });
    assert.equal(step.alerts.length, 0);
    // Scan 2 of escalation: confirmed alert with enriched fields
    step = advanceAlerts([higher], step.state, { now: t2 });
    assert.equal(step.alerts.length, 1);
    const alert = step.alerts[0];
    assert.equal(alert.kind, 'escalation');
    assert.equal(alert.previousScore, 5.0);
    assert.equal(alert.score, 8.2);
    assert.equal(alert.recordedAt, t2);
    assert.equal(alert.time, t2);
    assert.equal(alert.eventTitle, base.eventTitle);
    assert.equal(alert.countryCode, 'KE');
    assert.equal(alert.storylineId, 'story-k1');
    assert.equal(alert.storylineKey, 'security/RU/UA');
    assert.equal(alert.storylineLabel, 'Russia · Ukraine');
});

test('advanceAlerts fires new-critical immediately on brand-new or newly-confirmed >= 7.5 events after baseline, without double-firing', () => {
    const existing = makeSit({ id: 'sit-base', score: 5.0 });
    const devCrit = makeSit({ id: 'sit-dev', score: 8.0, status: 'developing', evidenceState: 'developing', evidenceIds: ['d1'] });
    let state = advanceAlerts([existing, devCrit], {}, { now: t0 }).state;

    // Scan 2: Brand-new authoritative M7.8 earthquake + devCrit becomes confirmed
    const quake = makeSit({
        id: 'sit-quake',
        name: 'Japan · Disaster',
        eventTitle: 'M7.8 earthquake strikes offshore eastern Japan',
        score: 8.5,
        status: 'critical',
        evidenceState: 'confirmed',
        confidence: 'authoritative',
        evidenceIds: ['usgs-1'],
        theater: { code: 'JP', name: 'Japan' },
    });
    const confirmedDev = { ...devCrit, status: 'critical', evidenceState: 'confirmed', evidenceIds: ['d1', 'd2'] };

    const scan2 = advanceAlerts([existing, confirmedDev, quake], state, { now: t1 });
    assert.equal(scan2.alerts.length, 2);
    const qAlert = scan2.alerts.find(a => a.situationId === 'sit-quake');
    const dAlert = scan2.alerts.find(a => a.situationId === 'sit-dev');
    assert.equal(qAlert.kind, 'new-critical');
    assert.equal(qAlert.authoritative, true);
    assert.equal(qAlert.previousScore, null);
    assert.equal(qAlert.from, 'new');
    assert.equal(qAlert.score, 8.5);
    assert.equal(dAlert.kind, 'new-critical');
    assert.equal(dAlert.from, 'developing');
    assert.equal(dAlert.score, 8.0);

    // Scan 3: Same scores must NOT double-fire
    const scan3 = advanceAlerts([existing, confirmedDev, quake], scan2.state, { now: t2 });
    assert.equal(scan3.alerts.length, 0);

    // Scan 4 & 5: Subsequent climb 8.5 -> 9.4 still escalates normally after 2 consecutive scans
    const worseQuake = { ...quake, score: 9.4, evidenceIds: ['usgs-1', 'gdacs-2'] };
    const scan4 = advanceAlerts([existing, confirmedDev, worseQuake], scan3.state, { now: t2 });
    assert.equal(scan4.alerts.length, 0);
    const scan5 = advanceAlerts([existing, confirmedDev, worseQuake], scan4.state, { now: t3 });
    assert.equal(scan5.alerts.length, 1);
    assert.equal(scan5.alerts[0].kind, 'escalation');
    assert.equal(scan5.alerts[0].previousScore, 8.5);
    assert.equal(scan5.alerts[0].score, 9.4);
});

test('advanceAlerts emits front-promoted once when a spillover promotes into a confirmed counter-offensive or retaliatory front', () => {
    const existing = makeSit({ id: 'sit-core', score: 6.5 });
    let state = advanceAlerts([existing], {}, { now: t0 }).state;

    // Unconfirmed developing front should NOT alert yet
    const devFront = makeSit({
        id: 'sit-retal',
        score: 6.0,
        evidenceState: 'developing',
        status: 'developing',
        storyline: {
            id: 'story-ret1',
            key: 'security/DE/RU',
            label: 'Germany · Russia',
            kind: 'retaliation',
            leadId: 'sit-retal',
            parentStoryLabel: 'Russia · Ukraine',
        },
    });
    const scan2 = advanceAlerts([existing, devFront], state, { now: t1 });
    assert.equal(scan2.alerts.length, 0);

    // Once confirmed, fires exactly one front-promoted alert
    const confFront = { ...devFront, evidenceState: 'confirmed', status: 'elevated', evidenceIds: ['e1', 'e2'] };
    const scan3 = advanceAlerts([existing, confFront], scan2.state, { now: t2 });
    assert.equal(scan3.alerts.length, 1);
    assert.equal(scan3.alerts[0].kind, 'front-promoted');
    assert.equal(scan3.alerts[0].frontKind, 'retaliation');
    assert.equal(scan3.alerts[0].name, 'Germany · Russia');
    assert.equal(scan3.alerts[0].parentStoryLabel, 'Russia · Ukraine');

    // Subsequent scan does NOT re-emit front-promoted
    const scan4 = advanceAlerts([existing, confFront], scan3.state, { now: t3 });
    assert.equal(scan4.alerts.length, 0);
});

test('advanceAlerts safely re-seeds on pipeline VERSION change without emitting cold-start storms', () => {
    const oldState = {
        _meta: { seeded: true, version: 'old-version', seenFronts: [] },
        'sit-old': { version: 'old-version', baseline: 5, pending: null, streak: 0, seen: [], alerted: [] },
    };
    const crit = makeSit({ id: 'sit-fresh-crit', score: 9.0, status: 'critical' });
    const res = advanceAlerts([crit], oldState, { now: t0 });
    assert.equal(res.alerts.length, 0);
    assert.equal(res.state._meta.version, VERSION);
});

// ── Client Notifications Engine Tests ────────────────────────────────────────

test('Notifications defaults soundEnabled OFF and persists preferences safely', () => {
    const store = memoryStorage();
    const initial = Notifications.loadPrefs(store);
    assert.equal(initial.soundEnabled, false);
    assert.equal(initial.desktopEnabled, false);
    assert.equal(initial.scope, 'all');
    assert.equal(initial.forecastPings, true);

    Notifications.savePrefs({ soundEnabled: true, scope: 'critical', forecastPings: false }, store);
    const loaded = Notifications.loadPrefs(store);
    assert.equal(loaded.soundEnabled, true);
    assert.equal(loaded.scope, 'critical');
    assert.equal(loaded.forecastPings, false);

    // Corrupted JSON falls back cleanly
    store.setItem(Notifications.STORAGE_KEYS.prefs, '{bad-json');
    assert.equal(Notifications.loadPrefs(store).soundEnabled, false);
});

test('Notifications normalizes legacy alerts, deduplicates by id, and applies scope filters', () => {
    const legacy = { id: 'a1', situationId: 's1', name: 'Legacy Alert', score: 6.0, time: t0 };
    const crit = { id: 'a2', situationId: 's2', name: 'Critical Strike', kind: 'new-critical', score: 8.5, recordedAt: t2, countryCode: 'IR' };
    const front = { id: 'a3', situationId: 's3', name: 'Front Split', kind: 'front-promoted', frontKind: 'counter-offensive', score: 6.5, recordedAt: t1, storylineKey: 'security/AE/IR' };

    const merged = Notifications.mergeAlerts([legacy, crit], [crit, front]);
    assert.equal(merged.length, 3);
    assert.deepEqual(merged.map(a => a.id), ['a2', 'a3', 'a1']);
    assert.equal(Notifications.alertTime(merged[2]), t0);

    const wl = [{ kind: 'country', code: 'IR', label: 'Iran' }];
    assert.equal(merged.filter(a => Notifications.matchesPrefs(a, { scope: 'all' }, wl)).length, 3);
    assert.deepEqual(merged.filter(a => Notifications.matchesPrefs(a, { scope: 'critical' }, wl)).map(a => a.id), ['a2', 'a3']);
    assert.deepEqual(merged.filter(a => Notifications.matchesPrefs(a, { scope: 'watched' }, wl)).map(a => a.id), ['a2']);
});

test('Notifications Watchlist toggles storylines/countries and diffs scans without initial-load spam', () => {
    let wl = [];
    wl = Notifications.toggleWatch(wl, { kind: 'story', storyId: 'st-1', storyKey: 'security/IR/US', label: 'Iran · United States' }).list;
    wl = Notifications.toggleWatch(wl, { kind: 'country', code: 'KE', label: 'Kenya' }).list;
    assert.equal(Notifications.isWatched(wl, { kind: 'story', id: 'st-1' }), true);
    assert.equal(Notifications.isWatched(wl, { kind: 'story', key: 'security/IR/US' }), true);
    assert.equal(Notifications.isWatched(wl, { kind: 'country', code: 'ke' }), true);

    const baseList = [
        makeSit({ id: 'ke-1', score: 5.0, theater: { code: 'KE', name: 'Kenya' } }),
        makeSit({ id: 'ir-1', score: 6.0, evidenceState: 'developing', theater: { code: 'IR', name: 'Iran' }, storyline: { id: 'st-1', key: 'coalition/IL/IR/US', label: 'Iran · Israel · United States' } }),
    ];

    // Empty prior index (initial hydration) produces 0 watched alerts
    assert.equal(Notifications.diffWatchedActivities(new Map(), baseList, wl, t0).length, 0);

    const prevIdx = Notifications.snapshotActivityIndex(baseList);
    const nextList = [
        // Score jump >= 1.0 in watched country Kenya
        makeSit({ id: 'ke-1', score: 6.5, theater: { code: 'KE', name: 'Kenya' } }),
        // Coalition-expanded storyline (matched by preserved st-1 id!) transitions developing -> confirmed
        makeSit({ id: 'ir-1', score: 6.8, evidenceState: 'confirmed', theater: { code: 'IR', name: 'Iran' }, storyline: { id: 'st-1', key: 'coalition/IL/IR/US', label: 'Iran · Israel · United States' } }),
        // Brand-new confirmed incident in watched country
        makeSit({ id: 'ke-2', score: 5.5, evidenceState: 'confirmed', theater: { code: 'KE', name: 'Kenya' } }),
        // Unwatched country should NOT alert
        makeSit({ id: 'br-1', score: 8.5, evidenceState: 'confirmed', theater: { code: 'BR', name: 'Brazil' } }),
    ];

    const hits = Notifications.diffWatchedActivities(prevIdx, nextList, wl, t1);
    assert.equal(hits.length, 3);
    assert.ok(hits.every(h => h.kind === 'watched' && h.localOnly === true));
    assert.ok(hits.some(h => h.situationId === 'ke-1' && h.previousScore === 5.0 && h.score === 6.5));
    assert.ok(hits.some(h => h.situationId === 'ir-1' && h.watchKind === 'story'));
    assert.ok(hits.some(h => h.situationId === 'ke-2' && h.watchReason === 'new-confirmed'));
});

test('Notifications Catch-Up Digest handles first visit silently and highlights missed alerts on return', () => {
    const alerts = [
        Notifications.normalizeAlert({ id: 'old', score: 6.0, recordedAt: t0 }),
        Notifications.normalizeAlert({ id: 'new1', score: 8.2, kind: 'new-critical', recordedAt: t2 }),
        Notifications.normalizeAlert({ id: 'new2', score: 5.5, kind: 'escalation', recordedAt: t3 }),
    ];

    const first = Notifications.computeCatchUp(alerts, null, t3);
    assert.equal(first.firstVisit, true);
    assert.equal(first.missed.length, 0);

    const returning = Notifications.computeCatchUp(alerts, t1, '2027-01-02T11:10:00Z');
    assert.equal(returning.firstVisit, false);
    assert.equal(returning.missed.length, 2);
    assert.equal(returning.urgentCount, 1);
    assert.equal(returning.awayLabel, '3h');
    assert.equal(returning.unseenIds.has('new1'), true);
    assert.equal(returning.unseenIds.has('old'), false);
});

test('Notifications 15s cooldown throttles repeats while allowing urgent breakthrough over soft ping', () => {
    const tracker = Notifications.createCooldownTracker(15000);
    assert.equal(tracker.shouldPing('soft', 1000), true);
    assert.equal(tracker.shouldPing('soft', 5000), false);
    // Urgent breaks through a recent soft ping once
    assert.equal(tracker.shouldPing('urgent', 6000), true);
    // Another urgent inside 15s is suppressed
    assert.equal(tracker.shouldPing('urgent', 10000), false);
    // After 15s passes, pings resume
    assert.equal(tracker.shouldPing('soft', 22000), true);
});

test('Notifications tab title, SVG favicon badge, and ?sit= deep-link utilities work cleanly', () => {
    assert.equal(Notifications.formatTabTitle('Global Activity Monitor', 0), 'Global Activity Monitor');
    assert.equal(Notifications.formatTabTitle('Global Activity Monitor', 3), '(3) ▲ Global Activity Monitor');
    assert.equal(Notifications.formatTabTitle('Global Activity Monitor', 120), '(99+) ▲ Global Activity Monitor');

    const baseIcon = Notifications.buildFaviconDataUri({ unreadCount: 0, urgent: false });
    const critIcon = Notifications.buildFaviconDataUri({ unreadCount: 2, urgent: true });
    assert.match(baseIcon, /^data:image\/svg\+xml,/);
    assert.notEqual(baseIcon, critIcon);
    assert.ok(decodeURIComponent(critIcon).includes('#ef4444'));

    assert.deepEqual(Notifications.parseDeepLink('?sit=sit-abc123&foo=1'), { sitId: 'sit-abc123', storyId: null });
    assert.deepEqual(Notifications.parseDeepLink('?story=story-xyz'), { sitId: null, storyId: 'story-xyz' });
    assert.equal(
        Notifications.buildDeepLinkUrl('https://ashioyajotham.github.io/global-activity-monitor/?foo=1', 'sit-abc123'),
        'https://ashioyajotham.github.io/global-activity-monitor/?foo=1&sit=sit-abc123'
    );
    assert.equal(
        Notifications.formatAlertDelta({ kind: 'escalation', previousScore: 5.0, score: 8.2 }),
        '5.0 → 8.2/10'
    );
});

test('advanceAlerts and diffWatchedActivities block 10h-old late-crawled articles from firing false live alerts while advancing baseline', () => {
    const stale10h = '2027-01-01T22:00:00Z'; // 10h before t0 (2027-01-02T08:00:00Z)
    const fresh1h = '2027-01-02T07:10:00Z';

    const seed = makeSit({ id: 'sit-seed', score: 5.0, newestEvidenceAt: fresh1h, evidenceIds: ['a1', 'a2'] });
    let state = advanceAlerts([seed], {}, { now: t0 }).state;

    // 1. Late-crawled 10h-old critical story must NOT fire new-critical
    const staleCrit = makeSit({
        id: 'sit-stale-crit', score: 8.4, status: 'critical', newestEvidenceAt: stale10h, evidenceIds: ['old-1', 'old-2'],
    });
    let res = advanceAlerts([seed, staleCrit], state, { now: t1 });
    assert.equal(res.alerts.length, 0);
    assert.equal(res.state['sit-stale-crit'].baseline, 8.4);

    // 2. Late-crawled 10h-old article joining an existing fresh cluster and bumping score must NOT fire escalation
    const staleBump = makeSit({
        id: 'sit-seed', score: 7.9, status: 'critical', newestEvidenceAt: fresh1h,
        evidenceIds: ['a1', 'a2', 'old-3'],
        topArticles: [
            { id: 'a1', publishedAt: fresh1h },
            { id: 'old-3', publishedAt: stale10h },
        ],
    });
    res = advanceAlerts([staleBump], res.state, { now: t1 });
    res = advanceAlerts([staleBump], res.state, { now: t2 });
    assert.equal(res.alerts.length, 0, '10h-old novel driving article must not fire escalation');
    assert.equal(res.state['sit-seed'].baseline, 7.9, 'baseline silently advances');

    // 3. Fresh (<4h) novel escalation DOES fire and includes evidenceAt
    const freshBump = makeSit({
        id: 'sit-seed', score: 8.8, status: 'critical', newestEvidenceAt: t2,
        evidenceIds: ['a1', 'a2', 'old-3', 'fresh-4'],
        topArticles: [
            { id: 'fresh-4', publishedAt: t2 },
        ],
    });
    res = advanceAlerts([freshBump], res.state, { now: t2 });
    res = advanceAlerts([freshBump], res.state, { now: t3 });
    assert.equal(res.alerts.length, 1);
    assert.equal(res.alerts[0].kind, 'escalation');
    assert.equal(res.alerts[0].evidenceAt, t2);

    // 4. Watchlist diff also suppresses 10h-old late-confirmed stories
    const prevIdx = Notifications.snapshotActivityIndex([
        { id: 'ke-old', score: 5.0, evidenceState: 'developing', theater: { code: 'KE' } },
    ]);
    const wl = Notifications.toggleWatch([], { kind: 'country', code: 'KE', label: 'Kenya' }).list;
    const staleWatchHits = Notifications.diffWatchedActivities(
        prevIdx,
        [{ id: 'ke-old', score: 7.0, evidenceState: 'confirmed', newestEvidenceAt: stale10h, theater: { code: 'KE' } }],
        wl,
        t1
    );
    assert.equal(staleWatchHits.length, 0);
});

test('Notifications persists clamped volume and desktopMode and formats distinct Forecast vs Escalation desktop banners', () => {
    const store = memoryStorage();
    const saved = Notifications.savePrefs({ soundEnabled: true, volume: 1.5, desktopEnabled: true, desktopMode: 'background' }, store);
    assert.equal(saved.volume, 1.0);
    assert.equal(saved.desktopMode, 'background');
    const reloaded = Notifications.loadPrefs(store);
    assert.equal(reloaded.volume, 1.0);
    assert.equal(reloaded.desktopMode, 'background');
    assert.equal(Notifications.clampVolume(0.05), 0.2);

    const fcEv = Notifications.formatDesktopNotification({
        id: 'fc-1', kind: 'forecast', forecastReason: 'evidence', count: 2,
        eventTitle: 'Will a ceasefire hold by Friday?', latestHeadline: 'Envoys resume talks in Muscat',
    });
    assert.equal(fcEv.title, 'GAM · FORECAST UPDATE');
    assert.match(fcEv.body, /Will a ceasefire hold by Friday\?/);
    assert.match(fcEv.body, /Envoys resume talks in Muscat/);

    const fcDue = Notifications.formatDesktopNotification({
        id: 'fc-2', kind: 'forecast', forecastReason: 'due',
        eventTitle: 'Will oil cross $120?',
    });
    assert.equal(fcDue.title, 'GAM · FORECAST DUE');
    assert.match(fcDue.body, /Ready to resolve/);

    const esc = Notifications.formatDesktopNotification({
        id: 'esc-1', kind: 'escalation', previousScore: 5.2, score: 8.1,
        eventTitle: 'Airstrikes hit port infrastructure', region: 'Hodeidah', type: 'Armed Conflict',
    });
    assert.equal(esc.title, 'GAM · ESCALATION (5.2 → 8.1/10)');
    assert.match(esc.body, /Hodeidah/);
});
