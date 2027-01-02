'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {
    FEEDS,
    parseExtraFeeds,
    parseTelegramHtml,
    fetchSingleFeed,
    fetchAllNews,
} = require('../feeds');
const { runPipeline } = require('../pipeline');
const { extractCountries } = require('../countries-data');

const now = '2027-01-02T12:00:00.000Z';

test('feeds.js exposes 30 diversified verified sources with region/kind metadata and EXTRA_RSS_FEEDS parsing', () => {
    assert.ok(FEEDS.length >= 29, `expected >= 29 feeds, got ${FEEDS.length}`);
    for (const f of FEEDS) {
        assert.ok(f.name && f.url && f.region && f.kind);
        assert.ok(['wire', 'regional', 'investigative', 'osint'].includes(f.kind));
    }
    const regions = new Set(FEEDS.map(f => f.region));
    for (const required of ['Global', 'Investigative', 'Horn of Africa', 'Africa', 'Asia-Pacific', 'Europe', 'Americas', 'OSINT']) {
        assert.ok(regions.has(required), `missing region ${required}`);
    }

    const extras = parseExtraFeeds(
        'Custom Wire|https://example.org/rss|Africa|regional, ' +
        'OSINT Chan|https://t.me/s/testosint|OSINT|osint, ' +
        'Bad|javascript:alert(1)|Bad|wire'
    );
    assert.equal(extras.length, 2);
    assert.equal(extras[0].name, 'Custom Wire');
    assert.equal(extras[1].format, 'telegram');
    assert.equal(extras[1].kind, 'osint');
});

test('feeds.js extracts real underlying outlet from Google News RSS <source> and strips publisher suffix', async () => {
    const gnewsXml = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0"><channel><title>Google News</title>
        <item>
          <title>Clashes erupt near Baidoa checkpoint - Dawan Africa</title>
          <link>https://news.google.com/rss/articles/CBMiTest1</link>
          <pubDate>Sat, 02 Jan 2027 11:30:00 GMT</pubDate>
          <source url="https://dawan.africa">Dawan Africa</source>
        </item>
      </channel></rss>`;

    const feed = { name: 'Horn Local Wire', url: 'https://news.google.com/rss/search?q=site:dawan.africa', region: 'Horn of Africa', kind: 'regional', googleNews: true };
    const mockFetch = async () => ({ status: 200, ok: true, headers: { get: () => null }, text: async () => gnewsXml });
    const out = await fetchSingleFeed(feed, {}, mockFetch, Date.parse(now));
    assert.equal(out.items.length, 1);
    assert.equal(out.items[0].title, 'Clashes erupt near Baidoa checkpoint');
    assert.equal(out.items[0].source, 'Dawan Africa');
    assert.equal(out.items[0]._sourceDomain, 'dawan.africa');
});

test('feeds.js parses public Telegram OSINT channel HTML and skips media stubs', () => {
    const html = `
      <div class="tgme_widget_message" data-post="ClashReport/112684">
        <div class="tgme_widget_message_text">BREAKING: Airstrikes hit military radar facilities near Mashhad, Iran.<br/>Secondary explosions reported.</div>
        <time datetime="2027-01-02T11:45:00+00:00"></time>
      </div>
      <div class="tgme_widget_message" data-post="ClashReport/112685">
        <div class="tgme_widget_message_text">Trump:</div>
        <time datetime="2027-01-02T11:46:00+00:00"></time>
      </div>`;
    const items = parseTelegramHtml(html, { name: 'Clash Report', region: 'OSINT', kind: 'osint' });
    assert.equal(items.length, 1);
    assert.equal(items[0].link, 'https://t.me/ClashReport/112684');
    assert.equal(items[0].title, 'Airstrikes hit military radar facilities near Mashhad, Iran.');
    assert.equal(items[0].snippet, 'Secondary explosions reported.');
    assert.equal(items[0]._sourceKind, 'osint');
    assert.equal(items[0]._sourceDomain, 't.me/clashreport');
});

test('fetchAllNews emits per-source feedDetails with bounded concurrency', async () => {
    const xml = `<?xml version="1.0"?><rss version="2.0"><channel><title>X</title>
      <item><title>Flooding hits Mombasa port</title><link>https://x.example/1</link><pubDate>Sat, 02 Jan 2027 11:00:00 GMT</pubDate></item>
    </channel></rss>`;
    const miniFeeds = [
        { name: 'Feed A', url: 'https://a.example/rss', region: 'Africa', kind: 'regional' },
        { name: 'Feed B', url: 'https://b.example/rss', region: 'Global', kind: 'wire' },
    ];
    const mockFetch = async url => {
        if (url.includes('b.example')) throw new Error('Status code 503');
        return { status: 200, ok: true, headers: { get: () => null }, text: async () => xml };
    };
    const res = await fetchAllNews({ feeds: miniFeeds, fetchImpl: mockFetch, now: () => Date.parse(now) });
    assert.equal(res.health.success, 1);
    assert.equal(res.health.failed, 1);
    assert.equal(res.health.feedDetails.length, 2);
    assert.equal(res.health.feedDetails.find(d => d.name === 'Feed A').status, 'ok');
    assert.equal(res.health.feedDetails.find(d => d.name === 'Feed B').status, 'failed');
});

test('OSINT social channels never self-confirm alone, confirm once corroborated by a standard outlet, and tag coverage provenance', () => {
    // 2 independent OSINT Telegram channels reporting the same event -> stays Developing
    const osintOnly = runPipeline([
        { title: 'Airstrikes hit airbase in Baidoa killing five fighters', url: 'https://t.me/clashreport/1', source: 'Clash Report', _sourceDomain: 't.me/clashreport', _sourceKind: 'osint', pubDate: now },
        { title: 'Multiple strikes target Baidoa military airfield with five dead', url: 'https://t.me/osintalpha/2', source: 'OSINT Alpha', _sourceDomain: 't.me/osintalpha', _sourceKind: 'osint', pubDate: now },
    ], { now }).situations;
    assert.equal(osintOnly.length, 1);
    assert.equal(osintOnly[0].evidenceState, 'developing', 'two OSINT channels must not self-confirm without a standard outlet');
    assert.equal(osintOnly[0].region, 'Baidoa');

    // Adding 1 regional news outlet + 1 Reuters-syndicated copy -> confirms cleanly & surfaces provenance tags!
    const corroborated = runPipeline([
        { title: 'Airstrikes hit airbase in Baidoa killing five fighters', url: 'https://t.me/clashreport/1', source: 'Clash Report', _sourceDomain: 't.me/clashreport', _sourceKind: 'osint', pubDate: now },
        { title: 'Airbase in Baidoa struck in overnight bombing leaving five dead', url: 'https://somaliguardian.com/b1', source: 'Somali Guardian', _sourceKind: 'regional', pubDate: now },
        { title: 'Five killed in Baidoa airbase attack, local officials say', snippet: 'Reuters reports from the region', url: 'https://wirecopy.example/b2', source: 'Wire Mirror', _sourceKind: 'wire', pubDate: now },
        { title: 'Five killed in Baidoa airbase attack, officials say', snippet: 'Reuters reporting on the strikes', url: 'https://mirror2.example/b3', source: 'Second Mirror', _sourceKind: 'wire', pubDate: now },
    ], { now }).situations;
    assert.equal(corroborated.length, 1);
    assert.equal(corroborated[0].evidenceState, 'confirmed');
    const osintArt = corroborated[0].topArticles.find(a => a.source === 'Clash Report');
    const wireArts = corroborated[0].topArticles.filter(a => a.wireAgency === 'Reuters');
    assert.equal(osintArt.sourceKind, 'osint');
    assert.equal(wireArts.length, 2);
    assert.equal(wireArts.some(a => a.syndicated === true), true, 'second Reuters mirror should be marked syndicated');
});

test('Horn of Africa offline gazetteer resolves Baidoa, Hargeisa, Garowe, Las Anod, Kismayo, Mandera, Wajir, Garissa, and South West State without country name', () => {
    const cases = [
        ['Clashes erupt in Baidoa overnight', 'SO', 'Baidoa'],
        ['Security alert issued in Hargeisa', 'SO', 'Hargeisa'],
        ['Talks stall in Garowe amid tensions', 'SO', 'Garowe'],
        ['Shelling reported near Las Anod', 'SO', 'Las Anod'],
        ['Port security tightened in Kismayo', 'SO', 'Kismayo'],
        ['Troops deploy across South West State', 'SO', 'South West State'],
        ['Border attack kills three in Mandera', 'KE', 'Mandera'],
        ['Flooding displaces families in Wajir', 'KE', 'Wajir'],
        ['Militant raid repelled near Garissa', 'KE', 'Garissa'],
    ];
    for (const [headline, expectedCode, expectedPlace] of cases) {
        const found = extractCountries(headline);
        assert.ok(found.length >= 1, `failed to resolve ${expectedPlace}`);
        assert.equal(found[0].code, expectedCode, `wrong country for ${expectedPlace}`);
        assert.equal(found[0].matchedTerm, expectedPlace, `wrong place term for ${expectedPlace}`);
        assert.ok(found[0].hasPlaceCoords, `${expectedPlace} should have subnational coordinates`);
    }
});

test('Dossier helpers generate all 5 OSINT coordinate pivots, evolution milestones, and coverage tags', () => {
    const src = fs.readFileSync(require.resolve('../public/app.js'), 'utf8');
    const startIdx = src.indexOf('function isSiteSpecific(act)');
    const endIdx = src.indexOf('function incidentTitle(act)');
    const pivStart = src.indexOf('function buildOsintPivots(act)');
    const pivEnd = src.indexOf('const feedbackPrefix =');
    const ctx = {
        escapeHtml: s => String(s ?? ''),
        relativeTime: () => '2h',
    };
    vm.runInNewContext(src.slice(startIdx, endIdx) + '\n' + src.slice(pivStart, pivEnd), ctx);

    const sit = {
        id: 'sit-1', lat: 3.11, lng: 43.65, region: 'Baidoa', score: 7.4,
        evidenceState: 'confirmed', sourceDiversity: 2, locationPrecision: 'subnational-theater',
        theater: { code: 'SO', name: 'Somalia' }, newestEvidenceAt: now,
        signalBreakdown: { surgeRatio: 2.6, isAnomalous: false },
    };
    const pivots = ctx.buildOsintPivots(sit);
    assert.deepEqual(Array.from(pivots, p => p.label), ['NASA FIRMS', 'ADS-B', 'MarineTraffic', 'Google Sat', 'OSM Map']);
    assert.ok(pivots[0].url.includes('43.6500,3.1100,10.00z'));
    assert.ok(pivots[1].url.includes('lat=3.1100&lon=43.6500'));
    assert.ok(pivots[2].url.includes('centerx:43.6500/centery:3.1100'));
    assert.ok(pivots[3].url.includes('/maps/place/3.11000,43.65000/@3.11000,43.65000,13z/data=!3m1!1e3'));
    assert.ok(pivots[4].url.includes('mlat=3.1100&mlon=43.6500'));

    // Country centroid pins stay area-zoomed without dropping a fake street-level pin
    const centroidPivots = ctx.buildOsintPivots({
        ...sit,
        region: 'Somalia',
        locationPrecision: 'country-approximate',
    });
    assert.ok(centroidPivots[0].url.includes('43.6500,3.1100,6.00z'));
    assert.ok(!centroidPivots[3].url.includes('/maps/place/'));
    assert.ok(centroidPivots[3].url.includes('/maps/@3.1100,43.6500,7z/data=!3m1!1e3'));
    assert.ok(!centroidPivots[4].url.includes('mlat='));

    const pts = [
        { score: 5.0, evidenceState: 'developing', sourceDiversity: 1, recorded_at: '2027-01-02T07:00:00Z' },
        { score: 8.2, evidenceState: 'confirmed', sourceDiversity: 2, recorded_at: '2027-01-02T09:00:00Z' },
        { score: 7.4, evidenceState: 'confirmed', sourceDiversity: 2, recorded_at: '2027-01-02T11:30:00Z' },
    ];
    const milestones = ctx.buildEvolutionMilestones(sit, pts);
    assert.deepEqual(Array.from(milestones, m => m.label), ['First seen', 'Confirmed', 'Peak', 'Latest']);
    assert.match(ctx.coverageTagHtml({ sourceKind: 'osint' }), /OSINT/);
    assert.match(ctx.coverageTagHtml({ wireAgency: 'Reuters' }), /via Reuters/);
    assert.match(ctx.coverageTagHtml({ syndicated: true }), /Syndicated/);
    assert.match(ctx.coverageTagHtml({ sourceKind: 'regional' }), /Original/);
});

test('stripMediaDecorators cleans camera/video WATCH prefixes and bare quotes, while prose articles beat video stubs in clusters', () => {
    const { stripMediaDecorators } = require('../feeds');
    const c1 = stripMediaDecorators('🎥 WATCH: "Explosions rock central Baghdad overnight"', 'https://bbc.co.uk/news/videos/c123');
    assert.equal(c1.title, 'Explosions rock central Baghdad overnight');
    assert.equal(c1.isMediaStub, true);

    const c2 = stripMediaDecorators('▶ VIDEO: Smoke rises over oil terminal in Basra', 'https://dw.com/en/video/123');
    assert.equal(c2.title, 'Smoke rises over oil terminal in Basra');
    assert.equal(c2.isMediaStub, true);

    // Normal non-video headline with attributed inline quote must remain intact
    const c3 = stripMediaDecorators('Minister says "we will respond" after border clash', 'https://reuters.com/world/a1');
    assert.equal(c3.title, 'Minister says "we will respond" after border clash');
    assert.equal(c3.isMediaStub, false);

    // Cluster with 1 video stub (alphabetically earlier ID) + 1 prose report -> prose wins representative & builds rich brief
    const out = runPipeline([
        {
            title: '🎥 WATCH: "Airstrikes hit military depots in Tehran"',
            snippet: '',
            link: 'https://aaa-video.example/videos/tehran-clip',
            source: 'BBC Video',
            pubDate: now,
            _sourceKind: 'wire',
        },
        {
            title: 'Airstrikes hit military depots in Tehran',
            snippet: 'Airstrikes hit military depots in eastern Tehran before dawn on Friday, triggering heavy air defence fire and damaging at least three storage facilities, local officials reported.',
            link: 'https://zzz-news.example/tehran-depots',
            source: 'Al Jazeera',
            pubDate: now,
            _sourceKind: 'wire',
        },
    ], { now });

    assert.equal(out.situations.length, 1);
    const sit = out.situations[0];
    assert.ok(!/🎥|WATCH:/i.test(sit.eventTitle), `expected clean eventTitle, got: ${sit.eventTitle}`);
    assert.equal(sit.isMediaOnly, false);
    assert.ok(sit.brief.includes('triggering heavy air defence fire'), `expected enriched prose brief, got: ${sit.brief}`);
});
