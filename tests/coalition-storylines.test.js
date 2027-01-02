'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { runPipeline, canonicalizeIncidentKey } = require('../pipeline');
const { attachStorylines, extractDirectedRoles } = require('../storylines');
const { validateEntry } = require('../llm-triage');

const now = '2027-01-02T04:00:00Z';
const later = mins => new Date(Date.parse(now) + mins * 60000).toISOString();
const art = (title, i, extra = {}) => ({
    title,
    pubDate: now,
    url: `https://source${i}.example/article-${i}`,
    language: 'English',
    ...extra,
});

test('100% keyless fictional coalition + asymmetric spillover -> automatic counter-offensive promotion (order-independent)', () => {
    const prevKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    try {
        // Scan 1: {FR, GB} jointly strike DE; DE fires missiles at BE; BE only defends/intercepts.
        const scan1Articles = [
            art('France and UK launch joint airstrikes on Germany', 1),
            art('Germany fires missiles at Belgium', 2),
            art('Belgium air defenses intercept missiles from Germany', 3),
        ];

        for (const ordered of [scan1Articles, [...scan1Articles].reverse()]) {
            const { situations } = runPipeline(ordered, { now });
            assert.equal(situations.length, 3);
            const keys = new Set(situations.map(s => s.storyline?.key));
            assert.deepEqual([...keys], ['coalition/DE/FR/GB']);
            const strikeSit = situations.find(s => s.headline.includes('France and UK'));
            const beHitSit = situations.find(s => s.headline.includes('fires missiles at Belgium'));
            const beDefSit = situations.find(s => s.headline.includes('intercept missiles'));

            assert.equal(strikeSit.storyline.kind, 'coalition');
            assert.equal(strikeSit.storyline.memberRole, 'core');
            assert.equal(strikeSit.storyline.coreCount, 1);
            assert.equal(strikeSit.storyline.spilloverCount, 2);
            assert.deepEqual(strikeSit.storyline.spilloverTheaters, ['Belgium']);
            assert.equal(beHitSit.storyline.memberRole, 'spillover');
            assert.equal(beHitSit.storyline.subTheater, 'Belgium');
            assert.equal(beDefSit.storyline.memberRole, 'spillover');
            assert.equal(beDefSit.storyline.subTheater, 'Belgium');
        }

        // Scan 2: Belgium launches its own retaliatory airstrikes on Germany -> opens active counter-offensive front!
        const scan1 = runPipeline(scan1Articles, { now }).situations;
        const scan2Articles = [
            ...scan1Articles,
            art('Belgium launches retaliatory airstrikes on Germany', 4, { pubDate: later(15) }),
        ];
        for (const ordered of [scan2Articles, [...scan2Articles].reverse()]) {
            const { situations } = runPipeline(ordered, { now: later(15), previous: scan1 });
            const coalition = situations.find(s => s.headline.includes('France and UK')).storyline;
            const beFront = situations.find(s => s.headline.includes('retaliatory airstrikes')).storyline;
            const beHit = situations.find(s => s.headline.includes('fires missiles at Belgium')).storyline;
            const beDef = situations.find(s => s.headline.includes('intercept missiles')).storyline;

            assert.equal(coalition.key, 'coalition/DE/FR/GB');
            assert.equal(beFront.key, 'security/BE/DE');
            assert.equal(beFront.label, 'Belgium · Germany');
            assert.equal(beFront.kind, 'counter-offensive');
            assert.equal(beFront.parentStoryId, coalition.id);
            assert.equal(beFront.parentStoryLabel, coalition.label);
            // All BE <-> DE incidents move into Belgium's active front
            assert.equal(beHit.key, 'security/BE/DE');
            assert.equal(beDef.key, 'security/BE/DE');
            assert.equal(beFront.count, 3);
        }
    } finally {
        if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    }
});

test('100% keyless diplomatic/coercive escalation & retaliation (embassy blockade -> sanctions retaliation)', () => {
    const prevKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    try {
        // Standalone bilateral diplomatic retaliation: never splits into X-Y vs Y-X!
        const bilateral = runPipeline([
            art('Spain blocks Polish embassy in Madrid', 10),
            art('Poland retaliates with sanctions on Spain', 11),
        ], { now }).situations;
        assert.equal(bilateral.length, 2);
        assert.equal(bilateral[0].storyline?.key, 'security/ES/PL');
        assert.equal(bilateral[1].storyline?.key, 'security/ES/PL');
        assert.equal(bilateral[0].storyline.id, bilateral[1].storyline.id);
        assert.equal(bilateral[0].storyline.count, 2);

        // Coalition diplomatic spillover -> retaliatory sanctions promotion!
        const scan1 = runPipeline([
            art('France and UK impose joint sanctions on Germany', 20),
            art('Germany closes Belgian embassy in Berlin', 21),
        ], { now }).situations;
        assert.equal(scan1.length, 2);
        assert.equal(scan1[0].storyline.key, 'coalition/DE/FR/GB');
        assert.equal(scan1[1].storyline.key, 'coalition/DE/FR/GB');
        const embassySit = scan1.find(s => s.headline.includes('Belgian embassy'));
        assert.ok(['spillover', 'diplomatic'].includes(embassySit.storyline.memberRole));
        assert.equal(embassySit.storyline.subTheater, 'Belgium');

        // Scan 2: Belgium retaliates with sanctions on Germany -> promotes to retaliatory front linked to coalition!
        const scan2 = runPipeline([
            art('France and UK impose joint sanctions on Germany', 20),
            art('Germany closes Belgian embassy in Berlin', 21),
            art('Belgium retaliates with sanctions on Germany', 22, { pubDate: later(10) }),
        ], { now: later(10), previous: scan1 }).situations;
        const coal = scan2.find(s => s.headline.includes('France and UK')).storyline;
        const retFront = scan2.find(s => s.headline.includes('Belgium retaliates')).storyline;
        const emb2 = scan2.find(s => s.headline.includes('Belgian embassy')).storyline;
        assert.equal(retFront.key, 'security/BE/DE');
        assert.equal(retFront.kind, 'retaliation');
        assert.equal(retFront.parentStoryId, coal.id);
        assert.equal(emb2.key, 'security/BE/DE');
    } finally {
        if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    }
});

test('canonical symmetry prevents US-Iran vs Iran-US splits across incidentKey, clustering, and storylines', () => {
    assert.equal(canonicalizeIncidentKey('us-iran-strikes'), 'ir-us-strikes');
    assert.equal(canonicalizeIncidentKey('iran-us-strikes'), 'ir-us-strikes');
    assert.equal(canonicalizeIncidentKey('us-israel-iran-fordow'), 'il-ir-us-fordow');
    assert.equal(canonicalizeIncidentKey('iran-us-israel-fordow'), 'il-ir-us-fordow');
    assert.equal(canonicalizeIncidentKey('pk-balochistan-mine-bombing'), 'pk-balochistan-mine-bombing');

    // Reversed headlines and input order always yield identical storyline key & label
    const a = art('US launches airstrikes on Iran', 30);
    const b = art('Iran launches retaliatory missile strikes against US', 31);
    const fwd = runPipeline([a, b], { now }).situations;
    const rev = runPipeline([b, a], { now }).situations;
    assert.equal(new Set(fwd.map(s => s.storyline.key)).size, 1);
    assert.equal(fwd[0].storyline.key, 'security/IR/US');
    assert.equal(fwd[0].storyline.label, 'Iran · United States');
    assert.equal(rev[0].storyline.key, fwd[0].storyline.key);
    assert.equal(rev[0].storyline.id, fwd[0].storyline.id);
    assert.equal(rev[0].storyline.label, fwd[0].storyline.label);

    // Flipped incidentKeys on bilateral country-approximate reports merge into 1 corroborated incident
    const merged = runPipeline([
        art('US and Iran trade diplomatic threats over maritime sanctions', 32, {
            url: 'https://bbc.co.uk/us-ir-1',
            _triage: {
                relevant: true, category: 'Geopolitical Tension', score: 3.5,
                countryCode: 'US', countryName: 'United States', locationName: 'United States',
                lat: 38.91, lng: -77.04, precision: 'country-approximate',
                incidentKey: 'us-iran-maritime-sanctions', evidenceQuote: 'diplomatic threats',
            },
        }),
        art('Iran and US exchange diplomatic threats amid maritime sanctions', 33, {
            url: 'https://reuters.com/ir-us-2',
            _triage: {
                relevant: true, category: 'Geopolitical Tension', score: 3.5,
                countryCode: 'IR', countryName: 'Iran', locationName: 'Iran',
                lat: 35.69, lng: 51.39, precision: 'country-approximate',
                incidentKey: 'iran-us-maritime-sanctions', evidenceQuote: 'diplomatic threats',
            },
        }),
    ], { now }).situations;
    assert.equal(merged.length, 1);
    assert.equal(merged[0].evidenceState, 'confirmed');
});

test('48h storyline ID continuity survives bilateral -> coalition expansion', () => {
    const scan1 = runPipeline([
        art('US launches airstrikes on Iran', 40),
    ], { now }).situations;
    assert.equal(scan1[0].storyline.key, 'security/IR/US');
    const originalId = scan1[0].storyline.id;

    const scan2 = runPipeline([
        art('US launches airstrikes on Iran', 40),
        art('US and Israel launch joint campaign against Iran', 41, { pubDate: later(15) }),
    ], { now: later(15), previous: scan1 }).situations;
    assert.equal(scan2[0].storyline.key, 'coalition/IL/IR/US');
    assert.equal(scan2[0].storyline.id, originalId);
});

test('cross-war isolation and unrelated domestic disaster/protest guardrails hold alongside active coalition', () => {
    const rows = runPipeline([
        art('US and Israel launch joint campaign against Iran', 50),
        art('Israeli attacks kill 20 Palestinians in Gaza', 51),
        art('US Navy warships spotted off the coast of Cuba', 52),
        art('Major earthquake damages homes and triggers evacuation in Iran', 53),
        art('Protesters block roads in Tel Aviv over domestic budget bill', 54),
    ], { now }).situations;

    const byText = q => rows.find(s => s.headline.includes(q));
    assert.equal(byText('joint campaign').storyline.key, 'coalition/IL/IR/US');
    assert.equal(byText('Gaza').storyline.key, 'security/IL/PS');
    assert.equal(byText('Cuba').storyline.key, 'security/CU/US');
    assert.equal(byText('earthquake').storyline, undefined);
    assert.equal(byText('budget bill').storyline, undefined);
});

test('optional Gemini relations validation and seamless enrichment merge', () => {
    const valid = validateEntry({
        id: 'x1',
        relevant: true,
        category: 'Geopolitical Tension',
        severity: 3.5,
        locationName: 'Madrid',
        countryCode: 'ES',
        incidentKey: 'US-Iran-Embassy-Row',
        evidenceQuote: 'embassy closed',
        relations: { initiators: ['es', 'INVALID'], targets: ['PL'], posture: 'coercive' },
    });
    assert.equal(valid.incidentKey, 'ir-us-embassy-row');
    assert.deepEqual(valid.relations, { initiators: ['ES'], targets: ['PL'], posture: 'coercive' });

    const sit = {
        id: 'g1',
        headline: 'Officials announce retaliatory sanctions after diplomatic row',
        type: 'Geopolitical Tension',
        score: 3.5,
        newestEvidenceAt: now,
        relations: { initiators: ['PL'], targets: ['ES'], posture: 'coercive' },
    };
    const roles = extractDirectedRoles(sit);
    assert.deepEqual(roles.initiators, ['PL']);
    assert.deepEqual(roles.targets, ['ES']);
    assert.equal(roles.posture, 'coercive');
    attachStorylines([sit], [], now);
    assert.equal(sit.storyline?.key, 'security/ES/PL');
});

test('Countries view groupCountryTopics collapses cohesive storms while keeping LA wildfire and summit distinct', () => {
    const src = fs.readFileSync(require.resolve('../public/app.js'), 'utf8');
    const slice = src.slice(src.indexOf('const TOPIC_STOP ='), src.indexOf('function storyKindBadge('));
    const ctx = {};
    vm.runInNewContext(slice, ctx);

    const usMembers = [
        { id: '1', type: 'Disaster', region: 'California', headline: 'Severe storm washes out New Year celebrations across California', rankScore: 5.5 },
        { id: '2', type: 'Disaster', region: 'Southern California', headline: 'California starts new year drenched by powerful winter storm', rankScore: 5.1 },
        { id: '3', type: 'Disaster', region: 'Los Angeles', headline: 'California hit by flash floods on New Year Day amid storm', rankScore: 4.8 },
        { id: '4', type: 'Disaster', region: 'Los Angeles', headline: 'Fast-moving wildfire forces hillside evacuations in Los Angeles', rankScore: 6.2 },
        { id: '5', type: 'Diplomacy', region: 'Los Angeles', headline: 'Heads of state convene for Pacific trade summit in Los Angeles', rankScore: 2.5 },
        { id: '6', type: 'Policy', region: 'United States', headline: 'US raises tariffs on Canadian vehicles, auto parts', rankScore: 2.2 },
    ];
    const topics = ctx.groupCountryTopics(usMembers, 'United States');
    // Storm (3 reports) + Wildfire (1) + Summit (1) + Tariffs (1) = 4 distinct topics
    assert.equal(topics.length, 4);
    const stormGroup = topics.find(t => t.items.some(i => i.id === '1'));
    assert.equal(stormGroup.items.length, 3);
    const wildfireGroup = topics.find(t => t.items.some(i => i.id === '4'));
    const summitGroup = topics.find(t => t.items.some(i => i.id === '5'));
    assert.notEqual(wildfireGroup.id, summitGroup.id);
    assert.notEqual(wildfireGroup.id, stormGroup.id);
});

test('UI Storylines view excludes standalone noise, renders spillover sub-theaters, and labels counter-offensive fronts', () => {
    const src = fs.readFileSync(require.resolve('../public/app.js'), 'utf8');
    const slice = src.slice(src.indexOf('const TOPIC_STOP ='), src.indexOf('viewMode.onchange ='));
    const viewMode = { value: 'story' };
    const ctx = {
        viewMode,
        state: { activities: [], selectedId: null },
        escapeHtml: s => String(s ?? ''),
        relativeTime: () => '5m',
    };
    vm.runInNewContext(slice, ctx);

    const items = [
        {
            id: 's1', type: 'Armed Conflict', region: 'Germany', score: 7.5, rankScore: 9, evidenceState: 'confirmed',
            headline: 'France and UK launch joint airstrikes on Germany', newestEvidenceAt: now,
            theater: { code: 'DE', name: 'Germany' },
            storyline: {
                id: 'st-coal', key: 'coalition/DE/FR/GB', label: 'Germany · France · United Kingdom',
                kind: 'coalition', memberRole: 'core', subTheater: null, leadId: 's1', type: 'Armed Conflict',
                reason: 'confirmed lead', since: now, count: 2, coreCount: 1, spilloverCount: 1,
            },
        },
        {
            id: 's2', type: 'Military Operations', region: 'Belgium', score: 5.5, rankScore: 6, evidenceState: 'developing',
            headline: 'Belgium air defenses intercept missiles from Germany', newestEvidenceAt: now,
            theater: { code: 'BE', name: 'Belgium' },
            storyline: {
                id: 'st-coal', key: 'coalition/DE/FR/GB', label: 'Germany · France · United Kingdom',
                kind: 'coalition', memberRole: 'spillover', subTheater: 'Belgium', leadId: 's1', type: 'Armed Conflict',
                reason: 'confirmed lead', since: now, count: 2, coreCount: 1, spilloverCount: 1,
            },
        },
        {
            id: 's3', type: 'Armed Conflict', region: 'Germany', score: 6.5, rankScore: 8, evidenceState: 'developing',
            headline: 'Belgium launches retaliatory airstrikes on Germany', newestEvidenceAt: now,
            theater: { code: 'DE', name: 'Germany' },
            storyline: {
                id: 'st-be', key: 'security/BE/DE', label: 'Belgium · Germany',
                kind: 'counter-offensive', memberRole: 'core', subTheater: null,
                parentStoryId: 'st-coal', parentStoryLabel: 'Germany · France · United Kingdom',
                leadId: 's3', type: 'Armed Conflict', reason: 'highest weighted score', since: now, count: 1,
            },
        },
        {
            id: 's4', type: 'Disaster', region: 'California', score: 5.0, rankScore: 5, evidenceState: 'confirmed',
            headline: 'Severe winter storm floods California', newestEvidenceAt: now,
            theater: { code: 'US', name: 'United States' },
        },
    ];
    ctx.state.activities = items;

    // Storylines view excludes standalone California disaster and keeps canonical labels
    const storyCards = ctx.groupCards(items);
    assert.equal(storyCards.length, 2);
    assert.deepEqual(Array.from(storyCards, c => c.label), ['Germany · France · United Kingdom', 'Belgium · Germany']);
    assert.ok(!storyCards.some(c => c.members.some(m => m.id === 's4')));

    // Dossier storyPanel separates Core Front vs Spillover Sub-Theaters and links promoted child front
    const coalPanel = ctx.storyPanel(items[0]);
    assert.match(coalPanel, /Core Front Developments \(1\)/);
    assert.match(coalPanel, /Spillover Sub-Theaters \(1\)/);
    assert.match(coalPanel, /SPILLOVER · BELGIUM/);
    assert.match(coalPanel, /Promoted Active Fronts \(1\)/);

    // Promoted counter-offensive front renders crimson badge and parent theater link
    const counterPanel = ctx.storyPanel(items[2]);
    assert.match(counterPanel, /COUNTER-OFFENSIVE FRONT/);
    assert.match(counterPanel, /Parent Theater: Germany · France · United Kingdom/);

    // Incidents view includes all 4 discrete incidents
    viewMode.value = 'incident';
    assert.equal(ctx.groupCards(items).length, 4);

    // Countries view groups Germany + Belgium + United States with topic counts
    viewMode.value = 'country';
    const countryCards = ctx.groupCards(items);
    assert.equal(countryCards.length, 3);
});

test('noisy Gemini relations never over-merge non-belligerents or separate bilateral conflicts into a kinetic coalition', () => {
    const rows = [
        {
            id: 'a1', type: 'Armed Conflict', headline: 'US-Israel strikes target Fordow in Iran',
            locationKey: 'IR:Fordow', participants: ['US', 'IL', 'IR'], score: 8.5, newestEvidenceAt: now,
            // Multi-article blur where IR appeared in both initiators and targets
            relations: [
                { initiators: ['IL', 'US'], targets: ['IR'], posture: 'offensive' },
                { initiators: ['IL', 'IR', 'US'], targets: ['IL', 'IR'], posture: 'offensive' },
            ],
        },
        {
            id: 'a2', type: 'Geopolitical Tension', headline: 'Trump reportedly meets with aides to discuss options for new strikes on Iran',
            locationKey: 'IR:Tehran', participants: ['IR'], parties: ['United States', 'United Kingdom', 'Israel', 'Iran'],
            score: 3.5, newestEvidenceAt: now,
            // Diplomatic/review article where Gemini over-attributed GB as coercive initiator
            relations: [{ initiators: ['GB', 'IL', 'US'], targets: ['IR'], posture: 'coercive' }],
        },
        {
            id: 'a3', type: 'Armed Conflict', headline: 'Cuba shows strike damage as U.S. intelligence offers cautious assessment',
            locationKey: 'CU:Havana', participants: ['CU', 'US'], score: 6.5, newestEvidenceAt: now,
            relations: [{ initiators: ['US'], targets: ['CU'], posture: 'offensive' }],
        },
        {
            id: 'a4', type: 'Geopolitical Tension', headline: 'Cuba marks revolution anniversary amid questions over US strikes',
            locationKey: 'CU:Havana', participants: ['CU', 'US'], score: 4.0, newestEvidenceAt: now,
            relations: [{ initiators: ['CU', 'US'], targets: ['CU', 'US'], posture: 'offensive' }],
        },
        {
            id: 'a5', type: 'Armed Conflict', headline: 'IRGC says Israel ministry of defence, US bases in Qatar and UAE targeted',
            locationKey: 'AE:Dubai', participants: ['IL', 'US', 'QA', 'AE'], parties: ['IRGC', 'Iran', 'Israel', 'United States', 'Qatar', 'United Arab Emirates'],
            score: 7.0, newestEvidenceAt: now,
            relations: [{ initiators: ['IR'], targets: ['AE', 'IL', 'QA', 'US'], posture: 'offensive' }],
        },
    ];
    attachStorylines(rows, [], now);
    // Core coalition must stay strictly 3 countries (IL, IR, US) — never absorbing GB, CU, or AE!
    assert.equal(rows[0].storyline.key, 'coalition/IL/IR/US');
    assert.equal(rows[0].storyline.label, 'Israel · Iran · United States');
    assert.equal(rows[1].storyline.key, 'coalition/IL/IR/US');
    // Cuba must stay its own independent bilateral storyline
    assert.equal(rows[2].storyline.key, 'security/CU/US');
    assert.equal(rows[3].storyline.key, 'security/CU/US');
    // UAE/Qatar targeted by IR attaches as spillover under coalition/IL/IR/US, not as coalition core country
    assert.equal(rows[4].storyline.key, 'coalition/IL/IR/US');
    assert.equal(rows[4].storyline.memberRole, 'spillover');
});
