'use strict';
const fs = require('node:fs');
const { observation } = require('../observation');

function capture(data, channel) {
    if (!Array.isArray(data.activities) || !Number.isFinite(Date.parse(data.lastFetch)) ||
        data.health?.preliminary || data.health?.stale || ['failed','bootstrap','stale'].includes(data.source))
        throw Error('No completed current scan');
    return { channel, at:data.lastFetch, version:data.pipelineVersion, status:data.health?.status,
        observations:data.activities.map(observation) };
}

async function main() {
    const scans = [capture(JSON.parse(fs.readFileSync('dist/data/activities.json','utf8')), 'pages')];
    if (process.env.MONITOR_API_URL) {
        try {
            const url = new URL(process.env.MONITOR_API_URL.replace(/\/+$/, '') + '/api/activities');
            if (url.protocol !== 'https:') throw Error('HTTPS required');
            const response = await fetch(url, { signal:AbortSignal.timeout(12000), redirect:'error' });
            if (!response.ok) throw Error('Status ' + response.status);
            scans.push(capture(await response.json(),'live'));
        } catch {
            console.warn('::warning::Live sample unavailable. Saving the separate Pages scan only.');
        }
    }
    fs.writeFileSync('observations.json',JSON.stringify(scans));
}

if (require.main === module) main().catch(err => { console.error(err.message); process.exitCode = 1; });
module.exports = { capture };
