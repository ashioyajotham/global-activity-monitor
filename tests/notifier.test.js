'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    getNotifierConfig,
    describeConfiguredChannels,
    parseQuietHours,
    isWithinQuietHours,
    buildAlertLink,
    shouldDispatchAlert,
    dispatchOfflineAlerts,
    renderAlertsAtomXml,
} = require('../notifier');
const Forecast = require('../public/forecast');

function memoryDb() {
    const store = new Map();
    return {
        getState(key, fallback = null) { return store.has(key) ? store.get(key) : fallback; },
        setState(key, val) { store.set(key, val); },
    };
}

function makeAlert(overrides = {}) {
    return {
        id: 'alert-1',
        kind: 'new-critical',
        situationId: 'sit-123',
        name: 'Iran · Armed Conflict',
        eventTitle: 'Airstrikes hit military depots near Tehran',
        region: 'Tehran',
        countryCode: 'IR',
        storylineId: 'story-me',
        storylineLabel: 'Israel · Iran · United States',
        type: 'Armed Conflict',
        previousScore: null,
        score: 8.2,
        recordedAt: '2027-01-02T12:00:00Z',
        ...overrides,
    };
}

test('notifier config normalizes ntfy URLs, parses quiet hours, and never leaks secrets in describeConfiguredChannels', () => {
    const cfg = getNotifierConfig({
        NTFY_TOPIC: 'https://ntfy.example.org/my-secret-topic-99/',
        NTFY_TOKEN: 'tk_super_secret',
        TELEGRAM_BOT_TOKEN: '123456:SECRET_BOT_TOKEN',
        TELEGRAM_CHAT_ID: '998877',
        ALERT_WEBHOOK_URL: 'https://discord.com/api/webhooks/111/SECRET_HOOK',
        ALERT_MIN_SCORE: '7.5',
        ALERT_WATCH_COUNTRIES: 'so, ke; ir',
        ALERT_QUIET_HOURS_UTC: '22-05',
        ALERT_PUBLIC_URL: 'https://ashioyajotham.github.io/global-activity-monitor/',
    });

    assert.equal(cfg.ntfy.server, 'https://ntfy.example.org');
    assert.equal(cfg.ntfy.topic, 'my-secret-topic-99');
    assert.equal(cfg.ntfy.token, 'tk_super_secret');
    assert.deepEqual([...cfg.watchCountries].sort(), ['IR', 'KE', 'SO']);
    assert.deepEqual(parseQuietHours('22-05'), { start: 22, end: 5, raw: '22-05' });
    assert.equal(isWithinQuietHours('2027-01-02T23:30:00Z', cfg.quietHoursUtc), true);
    assert.equal(isWithinQuietHours('2027-01-02T03:00:00Z', cfg.quietHoursUtc), true);
    assert.equal(isWithinQuietHours('2027-01-02T12:00:00Z', cfg.quietHoursUtc), false);

    const summary = describeConfiguredChannels(cfg);
    assert.deepEqual(summary.channels, ['ntfy', 'telegram', 'discord']);
    const serialized = JSON.stringify(summary);
    assert.ok(!serialized.includes('my-secret-topic-99'));
    assert.ok(!serialized.includes('SECRET_BOT_TOKEN'));
    assert.ok(!serialized.includes('SECRET_HOOK'));
    assert.ok(!serialized.includes('tk_super_secret'));
});

test('notifier filters by minScore, watchCountries override, and quiet hours with >= 8.5 emergency breakthrough', () => {
    const cfg = getNotifierConfig({
        NTFY_TOPIC: 'gam-test',
        ALERT_MIN_SCORE: '7.5',
        ALERT_WATCH_COUNTRIES: 'SO,KE',
        ALERT_QUIET_HOURS_UTC: '22-05',
    });

    const daytime = '2027-01-02T14:00:00Z';
    const overnight = '2027-01-02T23:30:00Z';

    // Non-watched 6.0 escalation suppressed; watched Somalia 5.5 escalation passes in daytime
    assert.equal(shouldDispatchAlert(makeAlert({ kind: 'escalation', score: 6.0, countryCode: 'FR' }), cfg, daytime), false);
    assert.equal(shouldDispatchAlert(makeAlert({ kind: 'escalation', score: 5.5, countryCode: 'SO' }), cfg, daytime), true);
    // Front promotion passes even if score < 7.5 during daytime
    assert.equal(shouldDispatchAlert(makeAlert({ kind: 'front-promoted', score: 6.8, countryCode: 'AE' }), cfg, daytime), true);
    // Quiet hours: 7.8 suppressed, >= 8.5 breaks through!
    assert.equal(shouldDispatchAlert(makeAlert({ score: 7.8 }), cfg, overnight), false);
    assert.equal(shouldDispatchAlert(makeAlert({ score: 8.6 }), cfg, overnight), true);
});

test('notifier dispatches to ntfy, Telegram, and Discord/Slack/JSON webhooks with deep-links and idempotent SQLite ledger', async () => {
    const calls = [];
    const mockFetch = async (url, opts) => {
        calls.push({ url, opts });
        return { ok: true, status: 200 };
    };
    const db = memoryDb();
    const cfg = getNotifierConfig({
        NTFY_TOPIC: 'gam-private-topic',
        NTFY_TOKEN: 'tok123',
        TELEGRAM_BOT_TOKEN: 'bot-tok',
        TELEGRAM_CHAT_ID: '42',
        ALERT_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/abc',
        ALERT_PUBLIC_URL: 'https://ashioyajotham.github.io/global-activity-monitor',
    });

    const frontAlert = makeAlert({
        id: 'front-1',
        kind: 'front-promoted',
        frontKind: 'counter-offensive',
        storylineId: 'story-ae-ir',
        storylineLabel: 'Iran · United Arab Emirates',
        score: 7.9,
    });
    assert.equal(buildAlertLink(frontAlert, cfg.publicUrl), 'https://ashioyajotham.github.io/global-activity-monitor/?story=story-ae-ir');
    assert.equal(buildAlertLink(makeAlert(), cfg.publicUrl), 'https://ashioyajotham.github.io/global-activity-monitor/?sit=sit-123');

    // First dispatch hits all 3 channels
    const r1 = await dispatchOfflineAlerts([frontAlert], { db, config: cfg, fetchImpl: mockFetch, now: '2027-01-02T14:00:00Z' });
    assert.equal(r1.sent, 1);
    assert.equal(calls.length, 3);

    const ntfyCall = calls.find(c => c.url.includes('ntfy.sh/gam-private-topic'));
    assert.ok(ntfyCall);
    assert.equal(ntfyCall.opts.headers['Click'], 'https://ashioyajotham.github.io/global-activity-monitor/?story=story-ae-ir');
    assert.equal(ntfyCall.opts.headers['Authorization'], 'Bearer tok123');
    assert.equal(ntfyCall.opts.headers['Priority'], '4');

    const tgCall = calls.find(c => c.url.includes('api.telegram.org'));
    const tgBody = JSON.parse(tgCall.opts.body);
    assert.equal(tgBody.chat_id, '42');
    assert.equal(tgBody.reply_markup.inline_keyboard[0][0].url, 'https://ashioyajotham.github.io/global-activity-monitor/?story=story-ae-ir');

    const discCall = calls.find(c => c.url.includes('discord.com/api/webhooks'));
    const discBody = JSON.parse(discCall.opts.body);
    assert.equal(discBody.embeds[0].url, 'https://ashioyajotham.github.io/global-activity-monitor/?story=story-ae-ir');
    assert.equal(discBody.embeds[0].color, 0xf97316);

    // Second dispatch with same alert ID makes ZERO HTTP calls (idempotent)
    const r2 = await dispatchOfflineAlerts([frontAlert], { db, config: cfg, fetchImpl: mockFetch, now: '2027-01-02T14:20:00Z' });
    assert.equal(r2.sent, 0);
    assert.equal(calls.length, 3);
});

test('notifier coalesces bursts (>3 alerts) into top 2 + 1 digest and does not mark failed deliveries as sent', async () => {
    const db = memoryDb();
    const cfg = getNotifierConfig({ NTFY_TOPIC: 'burst-test' });
    const burst = [1, 2, 3, 4, 5].map(i => makeAlert({ id: `b-${i}`, situationId: `sit-${i}`, score: 7.5 + i * 0.2 }));

    // Simulate outage: nothing marked dispatched
    const failed = await dispatchOfflineAlerts(burst, {
        db, config: cfg, fetchImpl: async () => ({ ok: false, status: 503 }), now: '2027-01-02T14:00:00Z',
    });
    assert.equal(failed.sent, 0);
    assert.deepEqual(db.getState('dispatchedAlerts', []), []);

    // Recover: 5 alerts coalesce into 3 outbound HTTP requests (top 2 + 1 digest of 3)
    const payloads = [];
    const ok = await dispatchOfflineAlerts(burst, {
        db,
        config: cfg,
        fetchImpl: async (url, opts) => { payloads.push({ title: opts.headers.Title, body: opts.body }); return { ok: true, status: 200 }; },
        now: '2027-01-02T14:05:00Z',
    });
    assert.equal(ok.sent, 5);
    assert.equal(ok.messagesSent, 3);
    assert.equal(payloads.length, 3);
    assert.match(payloads[2].title, /\+3 More Watch-Floor Alerts/);
    assert.equal(db.getState('dispatchedAlerts', []).length, 5);
});

test('renderAlertsAtomXml and Forecast.toIcs emit valid escaped RFC 4287 Atom XML and RFC 5545 ICS calendar reminders', () => {
    const xml = renderAlertsAtomXml([
        makeAlert({ eventTitle: 'Clashes & shelling near <Port> "Alpha"', previousScore: 5.0, score: 8.1, kind: 'escalation' }),
    ], { publicUrl: 'https://ashioyajotham.github.io/global-activity-monitor', updatedAt: '2027-01-02T12:00:00Z' });
    assert.match(xml, /^<\?xml version="1\.0" encoding="utf-8"\?>/);
    assert.match(xml, /<feed xmlns="http:\/\/www\.w3\.org\/2005\/Atom">/);
    assert.match(xml, /Clashes &amp; shelling near &lt;Port&gt; &quot;Alpha&quot;/);
    assert.match(xml, /\?sit=sit-123/);

    const rec = Forecast.create({
        question: 'Will a ceasefire hold in Sudan, or collapse?',
        probability: 0.35,
        deadline: '2027-01-09T12:00:00Z',
        criteria: 'Confirmed by UN or wire reports',
    }, '2027-01-02T12:00:00Z', 'fc-test-1');
    const ics = Forecast.toIcs(rec, { pageUrl: 'https://ashioyajotham.github.io/global-activity-monitor/' });
    assert.match(ics, /BEGIN:VCALENDAR/);
    assert.match(ics, /BEGIN:VEVENT/);
    assert.match(ics, /DTSTART:20270109T120000Z/);
    assert.match(ics, /SUMMARY:GAM Forecast Due: Will a ceasefire hold in Sudan\\, or collapse\?/);
    assert.match(ics, /TRIGGER:-PT15M/);
    assert.match(ics, /END:VCALENDAR/);
});
