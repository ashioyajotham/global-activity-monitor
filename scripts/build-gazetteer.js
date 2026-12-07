'use strict';

/**
 * scripts/build-gazetteer.js — Offline Geospatial Data Builder
 *
 * Downloads and compiles:
 *   1. Natural Earth 110m countries TopoJSON (`world-atlas@2/countries-110m.json`)
 *      -> saved to `data/world-110m.json` and `public/world-110m.json` (~106 KB)
 *   2. GeoNames `cities15000.zip` (CC-BY 4.0, all populated places worldwide with pop > 15,000)
 *      -> extracted & compiled into compact `data/cities.json` (~26,000+ cities: [name, ascii, cc, lat, lng, pop])
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const PUBLIC_DIR = path.join(ROOT, 'public');
const TMP_ZIP = '/tmp/geonames_cities15000.zip';
const TMP_DIR = '/tmp/geonames_extract';

const WORLD_ATLAS_URL = 'https://cdn.jsdelivr.net/npm/world-atlas@2/countries-110m.json';
const GEONAMES_URL = 'https://download.geonames.org/export/dump/cities15000.zip';

async function downloadBuffer(url) {
    const res = await fetch(url, { headers: { 'User-Agent': 'GlobalActivityMonitor-GazetteerBuilder/5.4' } });
    if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
    return Buffer.from(await res.arrayBuffer());
}

async function main() {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.mkdirSync(PUBLIC_DIR, { recursive: true });

    console.log('[gazetteer] Fetching Natural Earth 110m TopoJSON...');
    const worldBuf = await downloadBuffer(WORLD_ATLAS_URL);
    const worldJson = JSON.parse(worldBuf.toString('utf8'));
    if (!worldJson?.objects?.countries || !Array.isArray(worldJson.arcs)) {
        throw new Error('Invalid TopoJSON structure');
    }
    fs.writeFileSync(path.join(DATA_DIR, 'world-110m.json'), worldBuf);
    fs.writeFileSync(path.join(PUBLIC_DIR, 'world-110m.json'), worldBuf);
    console.log(`[gazetteer] Saved world-110m.json (${(worldBuf.length / 1024).toFixed(1)} KB)`);

    console.log('[gazetteer] Fetching GeoNames cities15000.zip...');
    const zipBuf = await downloadBuffer(GEONAMES_URL);
    fs.writeFileSync(TMP_ZIP, zipBuf);
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
    fs.mkdirSync(TMP_DIR, { recursive: true });
    execFileSync('unzip', ['-qo', TMP_ZIP, '-d', TMP_DIR]);

    const txtPath = path.join(TMP_DIR, 'cities15000.txt');
    const lines = fs.readFileSync(txtPath, 'utf8').split(/\r?\n/).filter(Boolean);
    const cities = [];

    for (const line of lines) {
        const cols = line.split('\t');
        if (cols.length < 15) continue;
        // GeoNames TSV columns: 1=name, 2=asciiname, 4=lat, 5=lng, 8=countryCode, 14=population
        const name = cols[1].trim();
        const ascii = cols[2].trim();
        const lat = Number(Number(cols[4]).toFixed(3));
        const lng = Number(Number(cols[5]).toFixed(3));
        const cc = cols[8].trim().toUpperCase();
        const pop = parseInt(cols[14], 10) || 0;
        if (!name || !cc || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;
        cities.push([name, ascii && ascii.toLowerCase() !== name.toLowerCase() ? ascii : '', cc, lat, lng, pop]);
    }

    // Sort descending by population so largest cities win homonym ties by default
    cities.sort((a, b) => b[5] - a[5]);
    const outPath = path.join(DATA_DIR, 'cities.json');
    fs.writeFileSync(outPath, JSON.stringify(cities));
    const sizeKb = (fs.statSync(outPath).size / 1024).toFixed(1);
    console.log(`[gazetteer] Compiled ${cities.length} cities into data/cities.json (${sizeKb} KB)`);

    fs.rmSync(TMP_ZIP, { force: true });
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
}

main().catch(err => {
    console.error('[gazetteer] Failed:', err);
    process.exitCode = 1;
});
