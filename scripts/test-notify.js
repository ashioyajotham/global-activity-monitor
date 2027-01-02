'use strict';

/**
 * scripts/test-notify.js — Verify Configured Phase 2 Offline Notification Channels
 *
 * Usage: npm run test-notify
 * Loads `.env` (if present) and sends one clearly labeled synthetic test alert
 * through every configured channel (ntfy.sh, Telegram, Discord/Slack/Webhook).
 */

const fs = require('node:fs');
const path = require('node:path');
const { getNotifierConfig, describeConfiguredChannels, dispatchOfflineAlerts } = require('../notifier');

try {
    for (const line of fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8').split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const match = trimmed.match(/^([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$/);
        if (!match || process.env[match[1]] !== undefined) continue;
        let val = match[2].trim();
        if (/^(['"]).*\1$/.test(val)) val = val.slice(1, -1);
        else val = val.replace(/\s+#.*$/, '').trim();
        process.env[match[1]] = val;
    }
} catch (err) {
    if (err.code !== 'ENOENT') throw err;
}

async function main() {
    const config = getNotifierConfig(process.env);
    const info = describeConfiguredChannels(config);
    if (!info.channels.length) {
        console.log('[test-notify] No offline notification channels configured.');
        console.log('Set one or more of: NTFY_TOPIC, TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID, or ALERT_WEBHOOK_URL in .env');
        process.exitCode = 1;
        return;
    }

    const now = new Date().toISOString();
    const synthetic = [{
        id: `test-notify-${Date.now()}`,
        kind: 'new-critical',
        situationId: 'test-alert',
        name: 'Watch Floor · Test',
        eventTitle: 'Test offline alert — Phase 2 watch-floor push delivery verified',
        region: 'Global Watch Floor',
        countryCode: 'ZZ',
        type: 'System Test',
        score: 9.0,
        previousScore: null,
        recordedAt: now,
        time: now,
    }];

    console.log(`[test-notify] Sending test alert via: ${info.channels.join(', ')}`);
    const out = await dispatchOfflineAlerts(synthetic, {
        config: { ...config, minScore: 1.0, quietHoursUtc: null },
        now,
    });
    for (const r of out.results) {
        if (r.ok) console.log(`  ✓ ${r.channel}: HTTP ${r.status}`);
        else console.error(`  ✗ failed: ${r.error}`);
    }
    if (out.results.some(r => !r.ok)) process.exitCode = 1;
}

main().catch(err => {
    console.error('[test-notify]', err.message);
    process.exitCode = 1;
});
