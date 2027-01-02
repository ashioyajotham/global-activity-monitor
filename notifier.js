'use strict';

/**
 * notifier.js — Zero-Dependency Phase 2 Offline Watch-Floor Notification Engine
 *
 * Dispatches verified, freshness-gated alerts to optional offline channels using
 * Node 22 built-in fetch (no extra npm packages):
 *   - ntfy.sh (zero-account iOS/Android/macOS/Web push with 1-tap ?sit=/?story= Click URL)
 *   - Telegram Bot API (HTML formatted + inline 'Open in GAM' button)
 *   - Webhook (auto-formats Discord rich embeds, Slack blocks, or generic JSON)
 * Also renders a 100% keyless RFC 4287 Atom 1.0 feed (alerts.xml).
 */

const DEFAULT_PUBLIC_URL = 'https://ashioyajotham.github.io/global-activity-monitor';
const DEFAULT_NTFY_SERVER = 'https://ntfy.sh';
const DEFAULT_MIN_SCORE = 7.5;
const QUIET_OVERRIDE_SCORE = 8.5;
const MAX_DISPATCHED_IDS = 500;
const REQUEST_TIMEOUT_MS = 8000;

function parseQuietHours(raw) {
    const m = String(raw || '').trim().match(/^(\d{1,2})\s*[-–:]\s*(\d{1,2})$/);
    if (!m) return null;
    const start = Number(m[1]), end = Number(m[2]);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > 23 || end < 0 || end > 23 || start === end) {
        return null;
    }
    return { start, end, raw: `${String(start).padStart(2, '0')}-${String(end).padStart(2, '0')}` };
}

function isWithinQuietHours(nowIso, quietHours) {
    if (!quietHours) return false;
    const d = new Date(nowIso || Date.now());
    if (Number.isNaN(d.getTime())) return false;
    const h = d.getUTCHours();
    if (quietHours.start < quietHours.end) {
        return h >= quietHours.start && h < quietHours.end;
    }
    // Overnight wrap (e.g. 22-05)
    return h >= quietHours.start || h < quietHours.end;
}

function normalizeNtfyTopic(raw, defaultServer) {
    let topic = String(raw || '').trim();
    let server = String(defaultServer || DEFAULT_NTFY_SERVER).trim().replace(/\/+$/, '');
    if (!topic) return { topic: '', server };
    if (/^https?:\/\//i.test(topic)) {
        try {
            const u = new URL(topic);
            server = `${u.protocol}//${u.host}`;
            topic = u.pathname.replace(/^\/+|\/+$/g, '');
        } catch { /* keep as-is */ }
    } else {
        topic = topic.replace(/^\/+|\/+$/g, '');
    }
    return { topic, server };
}

function getNotifierConfig(env = process.env) {
    const { topic: ntfyTopic, server: ntfyServer } = normalizeNtfyTopic(env.NTFY_TOPIC, env.NTFY_SERVER || DEFAULT_NTFY_SERVER);
    const ntfyToken = String(env.NTFY_TOKEN || '').trim();
    const telegramToken = String(env.TELEGRAM_BOT_TOKEN || '').trim();
    const telegramChatId = String(env.TELEGRAM_CHAT_ID || '').trim();
    const webhookUrl = String(env.ALERT_WEBHOOK_URL || '').trim();
    const publicUrl = String(env.ALERT_PUBLIC_URL || DEFAULT_PUBLIC_URL).trim().replace(/\/+$/, '') || DEFAULT_PUBLIC_URL;
    const parsedMin = Number(env.ALERT_MIN_SCORE);
    const minScore = Number.isFinite(parsedMin) && parsedMin >= 1 && parsedMin <= 10 ? parsedMin : DEFAULT_MIN_SCORE;
    const watchCountries = new Set(
        String(env.ALERT_WATCH_COUNTRIES || '')
            .split(/[\s,;]+/)
            .map(s => s.trim().toUpperCase())
            .filter(s => /^[A-Z]{2}$/.test(s))
    );
    const quietHoursUtc = parseQuietHours(env.ALERT_QUIET_HOURS_UTC);

    return {
        ntfy: ntfyTopic ? { server: ntfyServer, topic: ntfyTopic, token: ntfyToken } : null,
        telegram: (telegramToken && telegramChatId) ? { token: telegramToken, chatId: telegramChatId } : null,
        webhook: /^https?:\/\//i.test(webhookUrl) ? { url: webhookUrl } : null,
        publicUrl,
        minScore,
        watchCountries,
        quietHoursUtc,
    };
}

function describeConfiguredChannels(config = getNotifierConfig()) {
    const channels = [];
    if (config?.ntfy) channels.push('ntfy');
    if (config?.telegram) channels.push('telegram');
    if (config?.webhook) {
        const u = config.webhook.url;
        if (/discord(?:app)?\.com\/api\/webhooks\//i.test(u)) channels.push('discord');
        else if (/hooks\.slack\.com\//i.test(u)) channels.push('slack');
        else channels.push('webhook');
    }
    return {
        channels,
        minScore: config?.minScore ?? DEFAULT_MIN_SCORE,
        watchCountriesCount: config?.watchCountries?.size || 0,
        quietHoursUtc: config?.quietHoursUtc?.raw || null,
    };
}

function buildAlertLink(alert, publicUrl = DEFAULT_PUBLIC_URL) {
    const base = String(publicUrl || DEFAULT_PUBLIC_URL).replace(/\/+$/, '');
    if (alert?.kind === 'front-promoted' && alert.storylineId) {
        return `${base}/?story=${encodeURIComponent(alert.storylineId)}`;
    }
    if (alert?.situationId) {
        return `${base}/?sit=${encodeURIComponent(alert.situationId)}`;
    }
    return `${base}/`;
}

function shouldDispatchAlert(alert, config, nowIso = new Date().toISOString()) {
    if (!alert || !config) return false;
    const score = Number(alert.score) || 0;
    const isFront = alert.kind === 'front-promoted';
    const isWatchedCountry = Boolean(alert.countryCode && config.watchCountries?.has(String(alert.countryCode).toUpperCase()));
    const meetsThreshold = isFront || isWatchedCountry || score >= (config.minScore ?? DEFAULT_MIN_SCORE);
    if (!meetsThreshold) return false;
    if (isWithinQuietHours(nowIso, config.quietHoursUtc) && score < QUIET_OVERRIDE_SCORE) {
        return false;
    }
    return true;
}

function formatDelta(alert) {
    if (alert.kind === 'front-promoted') {
        return alert.score != null ? `Front · ${Number(alert.score).toFixed(1)}/10` : 'New Front';
    }
    if (alert.previousScore != null && alert.score != null) {
        return `${Number(alert.previousScore).toFixed(1)} → ${Number(alert.score).toFixed(1)}/10`;
    }
    if (alert.score != null) return `${Number(alert.score).toFixed(1)}/10`;
    return 'Update';
}

function formatAlertMessage(alert, publicUrl = DEFAULT_PUBLIC_URL) {
    const score = Number(alert.score) || 0;
    const delta = formatDelta(alert);
    const link = buildAlertLink(alert, publicUrl);
    const headline = String(alert.eventTitle || alert.name || 'Watch-floor update').trim();
    const isFront = alert.kind === 'front-promoted';
    const isCrit = alert.kind === 'new-critical' || score >= 7.5;
    const prefix = isFront
        ? (alert.frontKind === 'retaliation' ? 'RETALIATORY FRONT' : 'COUNTER-OFFENSIVE FRONT')
        : alert.kind === 'new-critical'
            ? (alert.authoritative ? 'VERIFIED CRITICAL' : 'NEW CRITICAL')
            : 'ESCALATION';

    const title = `GAM · ${prefix} (${delta})`;
    const metaParts = [alert.region, alert.type, alert.storylineLabel].filter(Boolean);
    const body = metaParts.length ? `${headline}\n${metaParts.join(' · ')}` : headline;
    const priority = score >= 8.5 ? 5 : (isCrit || isFront) ? 4 : 3;
    const tags = isFront ? 'crossed_swords,warning' : isCrit ? 'rotating_light' : 'warning';
    const color = isFront ? 0xf97316 : isCrit ? 0xef4444 : 0xf59e0b;
    const buttonLabel = isFront ? 'Open Theater SITREP' : 'Open Dossier';

    return { title, body, headline, prefix, delta, link, priority, tags, color, buttonLabel, alert };
}

function formatBurstDigest(remainingAlerts, publicUrl = DEFAULT_PUBLIC_URL) {
    const base = String(publicUrl || DEFAULT_PUBLIC_URL).replace(/\/+$/, '');
    const maxScore = Math.max(0, ...remainingAlerts.map(a => Number(a.score) || 0));
    const lines = remainingAlerts.slice(0, 8).map(a => {
        const d = formatDelta(a);
        const title = String(a.eventTitle || a.name || 'Alert').slice(0, 95);
        return `• [${d}] ${title}`;
    });
    if (remainingAlerts.length > 8) lines.push(`• (+${remainingAlerts.length - 8} more in watch floor)`);
    return {
        title: `GAM · +${remainingAlerts.length} More Watch-Floor Alerts`,
        body: lines.join('\n'),
        headline: `${remainingAlerts.length} additional watch-floor alerts`,
        prefix: 'DIGEST',
        delta: `${remainingAlerts.length} alerts`,
        link: `${base}/`,
        priority: maxScore >= 8.5 ? 4 : 3,
        tags: 'bell',
        color: 0x38bdf8,
        buttonLabel: 'Open Watch Floor',
        isDigest: true,
    };
}

function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
}

function escapeXml(str) {
    return String(str ?? '').replace(/[&<>'"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&apos;', '"': '&quot;' }[ch]));
}

async function fetchWithTimeout(fetchImpl, url, options) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
    try {
        return await fetchImpl(url, { ...options, signal: ctrl.signal });
    } finally {
        clearTimeout(timer);
    }
}

async function sendNtfy(msg, ntfy, fetchImpl) {
    const url = `${ntfy.server}/${encodeURIComponent(ntfy.topic)}`;
    // HTTP header values must stay ASCII-clean (strip non-ASCII glyphs like · or → from Title header)
    const asciiTitle = msg.title.replace(/·/g, '-').replace(/→/g, '->').replace(/[^\x20-\x7E]/g, '').trim();
    const headers = {
        'Title': asciiTitle || 'GAM Watch-Floor Alert',
        'Priority': String(msg.priority || 3),
        'Tags': msg.tags || 'warning',
        'Click': msg.link,
        'Content-Type': 'text/plain; charset=utf-8',
    };
    if (ntfy.token) headers['Authorization'] = `Bearer ${ntfy.token}`;
    const res = await fetchWithTimeout(fetchImpl, url, {
        method: 'POST',
        headers,
        body: msg.body,
    });
    if (!res.ok) throw new Error(`ntfy HTTP ${res.status}`);
    return { channel: 'ntfy', ok: true, status: res.status };
}

async function sendTelegram(msg, telegram, fetchImpl) {
    const url = `https://api.telegram.org/bot${encodeURIComponent(telegram.token)}/sendMessage`;
    const html = `<b>${escapeHtml(msg.title)}</b>\n${escapeHtml(msg.body)}`;
    const res = await fetchWithTimeout(fetchImpl, url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            chat_id: telegram.chatId,
            text: html,
            parse_mode: 'HTML',
            disable_web_page_preview: true,
            reply_markup: {
                inline_keyboard: [[{ text: `${msg.buttonLabel} →`, url: msg.link }]],
            },
        }),
    });
    if (!res.ok) throw new Error(`telegram HTTP ${res.status}`);
    return { channel: 'telegram', ok: true, status: res.status };
}

async function sendWebhook(msg, webhook, fetchImpl) {
    const url = webhook.url;
    let payload;
    let channel = 'webhook';

    if (/discord(?:app)?\.com\/api\/webhooks\//i.test(url)) {
        channel = 'discord';
        const fields = [];
        if (msg.alert?.region) fields.push({ name: 'Location', value: String(msg.alert.region), inline: true });
        if (msg.alert?.type) fields.push({ name: 'Category', value: String(msg.alert.type), inline: true });
        if (msg.alert?.storylineLabel) fields.push({ name: 'Storyline', value: String(msg.alert.storylineLabel), inline: true });
        payload = {
            username: 'Global Activity Monitor',
            embeds: [{
                title: msg.title,
                description: msg.headline || msg.body,
                url: msg.link,
                color: msg.color,
                fields,
                timestamp: msg.alert?.recordedAt || new Date().toISOString(),
            }],
        };
    } else if (/hooks\.slack\.com\//i.test(url)) {
        channel = 'slack';
        payload = {
            text: `*${msg.title}*\n${msg.body}\n<${msg.link}|${msg.buttonLabel}>`,
        };
    } else {
        payload = {
            source: 'global-activity-monitor',
            title: msg.title,
            body: msg.body,
            prefix: msg.prefix,
            delta: msg.delta,
            priority: msg.priority,
            link: msg.link,
            alert: msg.alert || null,
            sentAt: new Date().toISOString(),
        };
    }

    const res = await fetchWithTimeout(fetchImpl, url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`${channel} HTTP ${res.status}`);
    return { channel, ok: true, status: res.status };
}

async function dispatchMessageToChannels(msg, config, fetchImpl) {
    const tasks = [];
    if (config.ntfy) tasks.push(sendNtfy(msg, config.ntfy, fetchImpl));
    if (config.telegram) tasks.push(sendTelegram(msg, config.telegram, fetchImpl));
    if (config.webhook) tasks.push(sendWebhook(msg, config.webhook, fetchImpl));
    if (!tasks.length) return [];
    const settled = await Promise.allSettled(tasks);
    return settled.map(r => r.status === 'fulfilled'
        ? r.value
        : { ok: false, error: r.reason?.message || 'dispatch failed' }
    );
}

async function dispatchOfflineAlerts(alerts, {
    db = null,
    config = getNotifierConfig(),
    fetchImpl = fetch,
    now = new Date().toISOString(),
} = {}) {
    const configured = describeConfiguredChannels(config);
    if (!configured.channels.length || !Array.isArray(alerts) || !alerts.length) {
        return { sent: 0, skipped: alerts?.length || 0, channels: configured.channels, results: [] };
    }

    const previouslySent = new Set(db ? (db.getState('dispatchedAlerts', []) || []) : []);
    const qualifying = alerts.filter(a =>
        a && a.id && !previouslySent.has(a.id) && shouldDispatchAlert(a, config, now)
    );
    if (!qualifying.length) {
        return { sent: 0, skipped: alerts.length, channels: configured.channels, results: [] };
    }

    const ordered = [...qualifying].sort((a, b) =>
        Number(b.kind === 'front-promoted') - Number(a.kind === 'front-promoted') ||
        (Number(b.score) || 0) - (Number(a.score) || 0)
    );

    // Burst coalescing: send up to 3 individually; if >3 fire in one scan, send top 2 + 1 concise digest
    const batches = ordered.length > 3
        ? [
            { msg: formatAlertMessage(ordered[0], config.publicUrl), ids: [ordered[0].id] },
            { msg: formatAlertMessage(ordered[1], config.publicUrl), ids: [ordered[1].id] },
            { msg: formatBurstDigest(ordered.slice(2), config.publicUrl), ids: ordered.slice(2).map(a => a.id) },
        ]
        : ordered.map(a => ({ msg: formatAlertMessage(a, config.publicUrl), ids: [a.id] }));

    const allResults = [];
    const newlyDelivered = [];
    for (const batch of batches) {
        const res = await dispatchMessageToChannels(batch.msg, config, fetchImpl);
        allResults.push(...res);
        if (res.some(r => r.ok)) {
            newlyDelivered.push(...batch.ids);
        }
    }

    if (db && newlyDelivered.length) {
        const merged = [...new Set([...previouslySent, ...newlyDelivered])].slice(-MAX_DISPATCHED_IDS);
        db.setState('dispatchedAlerts', merged);
    }

    return {
        sent: newlyDelivered.length,
        messagesSent: batches.length,
        skipped: alerts.length - qualifying.length,
        channels: configured.channels,
        results: allResults,
    };
}

function renderAlertsAtomXml(alerts = [], {
    publicUrl = DEFAULT_PUBLIC_URL,
    updatedAt = new Date().toISOString(),
} = {}) {
    const base = String(publicUrl || DEFAULT_PUBLIC_URL).replace(/\/+$/, '');
    const list = (Array.isArray(alerts) ? alerts : []).slice(0, 50);
    const latestTs = list[0]?.recordedAt || list[0]?.time || updatedAt;
    const entries = list.map(a => {
        const msg = formatAlertMessage(a, base);
        const ts = a.recordedAt || a.time || updatedAt;
        const id = a.id || `gam-alert-${ts}`;
        const summary = [
            msg.headline,
            a.region ? `Location: ${a.region}` : null,
            a.type ? `Category: ${a.type}` : null,
            a.storylineLabel ? `Storyline: ${a.storylineLabel}` : null,
            `Delta: ${msg.delta}`,
        ].filter(Boolean).join(' | ');
        return [
            '  <entry>',
            `    <id>urn:gam:alert:${escapeXml(id)}</id>`,
            `    <title>${escapeXml(msg.title)}</title>`,
            `    <link href="${escapeXml(msg.link)}" rel="alternate" type="text/html"/>`,
            `    <updated>${escapeXml(ts)}</updated>`,
            a.type ? `    <category term="${escapeXml(a.type)}"/>` : '',
            `    <summary type="text">${escapeXml(summary)}</summary>`,
            '  </entry>',
        ].filter(Boolean).join('\n');
    }).join('\n');

    return [
        '<?xml version="1.0" encoding="utf-8"?>',
        '<feed xmlns="http://www.w3.org/2005/Atom">',
        `  <id>${escapeXml(base)}/alerts.xml</id>`,
        '  <title>Global Activity Monitor — Watch-Floor Alerts</title>',
        '  <subtitle>Freshness-gated confirmed escalations, critical crises, and promoted conflict fronts.</subtitle>',
        `  <link href="${escapeXml(base)}/alerts.xml" rel="self" type="application/atom+xml"/>`,
        `  <link href="${escapeXml(base)}/" rel="alternate" type="text/html"/>`,
        `  <updated>${escapeXml(latestTs)}</updated>`,
        entries,
        '</feed>',
        '',
    ].join('\n');
}

module.exports = {
    DEFAULT_PUBLIC_URL,
    DEFAULT_NTFY_SERVER,
    DEFAULT_MIN_SCORE,
    QUIET_OVERRIDE_SCORE,
    parseQuietHours,
    isWithinQuietHours,
    getNotifierConfig,
    describeConfiguredChannels,
    buildAlertLink,
    shouldDispatchAlert,
    formatAlertMessage,
    formatBurstDigest,
    dispatchOfflineAlerts,
    renderAlertsAtomXml,
};
