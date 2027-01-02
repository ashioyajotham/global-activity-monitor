'use strict';

/**
 * public/sitrep.js — Keyless, Evidence-Grounded Conflict & Insurgency SITREP Engine
 *
 * Pure UMD module (runs identically in browser and Node unit tests).
 * Aggregates corroborated dispatches across a kinetic conflict storyline into:
 *   - Active Sites & Front Expansion (NEW <12h flags + deduplicated theater anchors)
 *   - Territorial Control Shifts & Asymmetric/Insurgency Tactics
 *   - Force Movements & Operational Posture Shifts
 *   - Evidence-Linked Reported Assets, Platforms, Munitions & Armed Units
 *   - Per-Incident Attributed Impacts (never blindly summed across outlets)
 *   - Clean copy-ready Markdown SITREP export
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Sitrep = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const KINETIC_CATEGORIES = new Set([
    'Armed Conflict',
    'Military Operations',
    'Terrorism & Insurgency',
  ]);

  const SITE_PRECISIONS = new Set([
    'geonames-city',
    'subnational-theater',
    'maritime-theater',
    'place-candidate',
    'verified-sensor',
  ]);

  // ── Dynamic Platform / Weapon / Unit Extractors (Zero Theater Hardcoding) ──
  // Dynamic designator regexes capture exact military platform codes from any country/era.
  const DYNAMIC_DESIGNATORS = [
    {
      domain: 'air',
      re: /\b((?:F-?1[4568]|F-?22|F-?35|FA-?18|B-?1B?|B-?2|B-?52|A-?10|Su-?\d{2}|MiG-?\d{2}|Tu-?\d{2,3}|J-?\d{2}|KC-?\d{2,3}|RC-?135|C-?17|C-?130|C-?5M?|A400M|E-?[23678]|P-?8A?|MQ-?\d+|RQ-?\d+|CH-?\d+|UH-?\d+|AH-?\d+|Mi-?\d{1,2}|Ka-?\d{2})(?:[A-Z])?)\b/g,
      normalize: s => {
        const up = s.toUpperCase();
        if (up === 'A400M') return 'A400M';
        return up.replace(/^([A-Z]+)(\d)/, '$1-$2');
      },
    },
    {
      domain: 'air',
      re: /\b(Shahed(?:-\d+)?|Geran(?:-\d+)?|Mohajer(?:-\d+)?|Bayraktar(?:\s+TB2)?|Lancet|Orlan(?:-\d+)?|Switchblade|MQ-9\s+Reaper|Global\s+Hawk|Eurofighter(?:\s+Typhoon)?|Rafale|Gripen|Chinook|Black\s+Hawk|Apache|Osprey|Heron)\b/gi,
      normalize: s => s.replace(/\s+/g, ' ').trim(),
    },
    {
      domain: 'strikeAd',
      re: /\b(GBU-?\d+|JDAM|AGM-?\d+|AIM-?\d+|S-?[345]00|THAAD|PAC-?3|MIM-?104|NASAMS|IRIS-?T|ATACMS|HIMARS|Storm\s+Shadow|SCALP|Taurus|Tomahawk|Kalibr|Kinzhal|Iskander|Patriot|Iron\s+Dome|David'?s\s+Sling|Arrow(?:-\d)?|Pantsir|Khorramshahr|Fattah|Sejjil|Qassam|Katyusha|Grad|Hellfire|Javelin|Stinger)\b/gi,
      normalize: s => s.replace(/\s+/g, ' ').trim(),
    },
    {
      domain: 'naval',
      re: /\b((?:USS|HMS|FS|INS|IRIS|JS)\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\b/g,
      normalize: s => s.replace(/\s+/g, ' ').trim(),
    },
    {
      domain: 'groundUnits',
      re: /\b(T-?(?:64|72|80|90)|Leopard(?:\s*2)?|Abrams|M1A\d|Bradley|Stryker|Challenger(?:\s*2)?|Merkava|BMP-?[123]|BTR-?\d{2}|Caesar\s+howitzer|PzH\s*2000)\b/gi,
      normalize: s => s.replace(/\s+/g, ' ').trim(),
    },
  ];

  // Clean canonical domain classes (works across any conventional war or insurgency)
  const ASSET_CLASSES = [
    // Air & Aviation
    { domain: 'air', label: 'Fighter jets', re: /\b(?:fighter\s+jets?|warplanes?|combat\s+(?:jets?|aircraft)|strike\s+aircraft|fighter\s+aircraft)\b/i },
    { domain: 'air', label: 'Stealth / heavy bombers', re: /\b(?:stealth\s+bombers?|heavy\s+bombers?|strategic\s+bombers?|bombers?)\b/i },
    { domain: 'air', label: 'Attack / mil helicopters', re: /\b(?:attack\s+helicopters?|gunships?|military\s+helicopters?|choppers?)\b/i },
    { domain: 'air', label: 'Attack / combat drones', re: /\b(?:one-way\s+attack\s+drones?|kamikaze\s+drones?|attack\s+drones?|combat\s+drones?|armed\s+drones?|suicide\s+drones?|drone\s+(?:strikes?|attacks?|swarms?))\b/i },
    { domain: 'air', label: 'FPV drones', re: /\bFPV\s+drones?\b/i },
    { domain: 'air', label: 'Recon / surveillance aircraft', re: /\b(?:reconnaissance\s+(?:aircraft|planes?|drones?)|surveillance\s+(?:aircraft|planes?|drones?)|spy\s+planes?|AWACS|early[- ]warning\s+aircraft)\b/i },
    { domain: 'air', label: 'Refueling tankers', re: /\b(?:refuel(?:ing|ling)\s+(?:tankers?|aircraft|planes?)|aerial\s+tankers?)\b/i },
    { domain: 'air', label: 'Military transport / airlift', re: /\b(?:military\s+(?:transport|cargo)\s+(?:aircraft|planes?)|airlift)\b/i },
    { domain: 'air', label: 'Drones / UAVs', re: /\b(?:drones?|UAVs?|unmanned\s+aerial)\b/i },

    // Missiles, Munitions & Air Defense
    { domain: 'strikeAd', label: 'Ballistic missiles', re: /\b(?:ballistic\s+missiles?|MRBMs?|IRBMs?|ICBMs?)\b/i },
    { domain: 'strikeAd', label: 'Cruise missiles', re: /\bcruise\s+missiles?\b/i },
    { domain: 'strikeAd', label: 'Hypersonic missiles', re: /\bhypersonic\s+missiles?\b/i },
    { domain: 'strikeAd', label: 'Anti-ship missiles', re: /\banti-?ship\s+(?:ballistic\s+)?missiles?\b/i },
    { domain: 'strikeAd', label: 'Bunker-buster bombs', re: /\bbunker[- ]buster\s+bombs?\b/i },
    { domain: 'strikeAd', label: 'Glide / guided bombs', re: /\b(?:glide\s+bombs?|precision[- ]guided\s+(?:bombs?|munitions?)|heavy\s+bombs?)\b/i },
    { domain: 'strikeAd', label: 'Air defence / interception', re: /\b(?:air\s+defen[cs]es?|missile\s+defen[cs]es?|surface-to-air\s+missiles?|anti-?aircraft|intercept(?:s|ed|ing|ion)?\s+(?:missiles?|drones?|rockets?))\b/i },
    { domain: 'strikeAd', label: 'Artillery / shelling', re: /\b(?:artillery(?:\s+(?:fire|strikes?|shells?|shelling))?|howitzers?|heavy\s+shelling|shelled|shelling)\b/i },
    { domain: 'strikeAd', label: 'Rockets / MLRS', re: /\b(?:rocket\s+(?:barrage|fire|attacks?|salvo|strikes?)|MLRS|multiple\s+rocket\s+launchers?|rockets?\s+(?:fired|launched))\b/i },
    { domain: 'strikeAd', label: 'Mortar fire', re: /\b(?:mortar\s+(?:shells?|fire|attacks?|rounds?|strikes?)|mortars?)\b/i },
    { domain: 'strikeAd', label: 'Missiles', re: /\bmissiles?\b/i },

    // Naval & Maritime
    { domain: 'naval', label: 'Carrier strike group', re: /\b(?:carrier\s+strike\s+group|aircraft\s+carriers?)\b/i },
    { domain: 'naval', label: 'Destroyers / frigates', re: /\b(?:guided[- ]missile\s+destroyers?|destroyers?|frigates?|corvettes?)\b/i },
    { domain: 'naval', label: 'Submarines', re: /\bsubmarines?\b/i },
    { domain: 'naval', label: 'Warships / naval vessels', re: /\b(?:warships?|naval\s+(?:vessels?|ships?|fleet|forces?)|patrol\s+(?:boats?|vessels?)|fast\s+attack\s+craft)\b/i },
    { domain: 'naval', label: 'Sea drones / USVs', re: /\b(?:sea\s+drones?|naval\s+drones?|unmanned\s+surface\s+vessels?|USVs?)\b/i },
    { domain: 'naval', label: 'Naval mines', re: /\b(?:naval\s+mines?|sea\s+mines?|limpet\s+mines?)\b/i },
    { domain: 'naval', label: 'Commercial tankers / vessels', re: /\b(?:oil\s+tankers?|commercial\s+(?:vessels?|ships?)|merchant\s+(?:vessels?|ships?)|cargo\s+ships?|container\s+ships?)\b/i },

    // Ground Hardware & Armed Formations
    { domain: 'groundUnits', label: 'Main battle tanks', re: /\b(?:main\s+battle\s+tanks?|armored\s+tanks?|armoured\s+tanks?|tanks?\s+(?:deployed|entered|advanced|destroyed|hit|shelled|rolled))\b/i },
    { domain: 'groundUnits', label: 'Armored vehicles / APCs', re: /\b(?:armou?red\s+(?:vehicles?|personnel\s+carriers?|columns?|convoys?)|APCs?|IFVs?)\b/i },
    { domain: 'groundUnits', label: 'Military convoys', re: /\b(?:military\s+convoys?|troop\s+convoys?|supply\s+convoys?|security\s+convoys?)\b/i },
    { domain: 'groundUnits', label: 'Technicals / gun trucks', re: /\b(?:technicals?|gun\s+trucks?|armed\s+pickups?)\b/i },
    { domain: 'groundUnits', label: 'Special forces / commandos', re: /\b(?:special\s+forces|commandos?|paratroopers?|marines?|elite\s+units?)\b/i },
    { domain: 'groundUnits', label: 'IRGC / Quds Force', re: /\b(?:IRGC|Revolutionary\s+Guards?|Quds\s+Force)\b/i },
    { domain: 'groundUnits', label: 'IDF', re: /\b(?:IDF|Israel\s+Defen[cs]e\s+Forces)\b/ },
    { domain: 'groundUnits', label: 'CENTCOM / AFRICOM', re: /\b(?:CENTCOM|AFRICOM|EUCOM)\b/ },
    { domain: 'groundUnits', label: 'SNA (Somali National Army)', re: /\b(?:SNA|Somali\s+National\s+Army)\b/ },
    { domain: 'groundUnits', label: 'ATMIS / AUSSOM', re: /\b(?:ATMIS|AUSSOM|AMISOM)\b/ },
    { domain: 'groundUnits', label: 'Al-Shabaab', re: /\bAl[- ]Shabaab\b/i },
    { domain: 'groundUnits', label: 'RSF', re: /\b(?:RSF|Rapid\s+Support\s+Forces)\b/ },
    { domain: 'groundUnits', label: 'SAF (Sudanese Armed Forces)', re: /\b(?:Sudanese\s+[Aa]rmed\s+[Ff]orces|Sudan'?s?\s+[Aa]rmy|SAF)\b/ },
    { domain: 'groundUnits', label: 'Hamas / Qassam Brigades', re: /\b(?:Hamas|Al-?Qassam\s+Brigades?)\b/i },
    { domain: 'groundUnits', label: 'Hezbollah', re: /\bHezbollah\b/i },
    { domain: 'groundUnits', label: 'Houthis (Ansar Allah)', re: /\b(?:Houthis?|Ansar\s+Allah)\b/i },
    { domain: 'groundUnits', label: 'M23', re: /\bM23\b/ },
    { domain: 'groundUnits', label: 'Boko Haram / ISWAP', re: /\b(?:Boko\s+Haram|ISWAP)\b/i },
    { domain: 'groundUnits', label: 'ISIS / Daesh', re: /\b(?:ISIS|ISIL|Islamic\s+State|Daesh)\b/i },
    { domain: 'groundUnits', label: 'JNIM / Al-Qaeda', re: /\b(?:JNIM|Al[- ]Qaeda|AQIM)\b/i },
    { domain: 'groundUnits', label: 'BLA / TTP', re: /\b(?:BLA|Baloch(?:istan)?\s+Liberation\s+Army|TTP|Tehrik-?e-?Taliban)\b/i },
    { domain: 'groundUnits', label: 'PKK / SDF', re: /\b(?:PKK|SDF|Syrian\s+Democratic\s+Forces)\b/ },
    { domain: 'groundUnits', label: 'PMF / Iraqi Militias', re: /\b(?:PMF|Popular\s+Mobilization|Kataib\s+Hezbollah)\b/i },
    { domain: 'groundUnits', label: 'Wagner / Africa Corps', re: /\b(?:Wagner(?:\s+Group)?|Africa\s+Corps)\b/i },
    { domain: 'groundUnits', label: 'Fano / OLA', re: /\b(?:Fano\s+militia|\bFano\b|Oromo\s+Liberation\s+Army|\bOLA\b)\b/ },
    { domain: 'groundUnits', label: 'Myanmar Resistance / AA', re: /\b(?:Arakan\s+Army|People'?s\s+Defen[cs]e\s+Force|Kachin\s+Independence\s+Army|Three\s+Brotherhood\s+Alliance)\b/i },
    { domain: 'groundUnits', label: 'Taliban', re: /\bTaliban\b/i },
  ];

  // Force Movement & Operational Posture Patterns
  const MOVEMENT_PATTERNS = [
    {
      kind: 'Deployment',
      tone: 'deploy',
      re: /\b(?:deploys?|deployed|deploying|deployment\s+of|dispatches?|dispatched|repositions?|repositioned|repositioning|stations?|stationed|amass(?:es|ed|ing)|mass(?:es|ed|ing)\s+(?:troops|forces|armou?r)|mobiliz(?:es?|ed|ing)\s+(?:reserves?|troops|forces)|reinforc(?:es?|ed|ing)\s+(?:troops|forces|positions?|garrison)|airlifts?|airlifted|surges?\s+(?:troops|forces|jets|aircraft)|sails?\s+(?:toward|into|to)|enters?\s+(?:the\s+)?(?:Red\s+Sea|Strait\s+of\s+Hormuz|Persian\s+Gulf|Gulf\s+of\s+Oman|Eastern\s+Mediterranean|Black\s+Sea)|moves?\s+(?:warships?|carrier|troops|forces|missiles?|batter(?:y|ies)|jets?)\s+(?:to|toward|into|near))\b/i,
    },
    {
      kind: 'Advance',
      tone: 'advance',
      re: /\b(?:advanc(?:es?|ed|ing)\s+(?:on|toward|into|near)|push(?:es|ed|ing)\s+(?:into|toward)|launches?\s+(?:a\s+|new\s+)?ground\s+(?:offensive|incursion|operation|assault)|ground\s+(?:troops|forces)\s+enter(?:s|ed|ing)?|cross(?:es|ed|ing)\s+(?:the\s+)?border\s+(?:into|near)|convoy\s+(?:moves?|advanc(?:es?|ing)|heads?))\b/i,
    },
    {
      kind: 'Withdrawal',
      tone: 'withdraw',
      re: /\b(?:withdraws?|withdrew|withdrawing|withdrawal\s+from|pulls?\s+(?:back|out)|pulled\s+(?:back|out)|retreats?|retreated|retreating|abandons?\s+(?:base|post|checkpoint|positions?)|evacuat(?:es?|ed|ing)\s+(?:[a-z]+\s+){0,2}(?:base|embassy|consulate|staff|diplomats?|personnel|civilians?|residents?))\b/i,
    },
    {
      kind: 'Airspace / Logistics',
      tone: 'logistics',
      re: /\b(?:clos(?:es?|ed|ing)\s+(?:its\s+)?airspace|airspace\s+(?:closure|closed|ban)|suspends?\s+(?:flights?|airport\s+operations?|check-in)|diverts?\s+flights?|halts?\s+(?:shipping|flights?|transit)|naval\s+blockade|blockad(?:es?|ed|ing)\s+(?:port|strait|city|route)|cuts?\s+(?:off\s+)?(?:supply\s+(?:line|route)s?|highway|main\s+road|corridor)|seals?\s+(?:the\s+)?border)\b/i,
    },
  ];

  // Territorial Control Shifts (insurgency & conventional frontline changes)
  const CONTROL_OBJECT_RE = /\b(?:town|village|district|sub-?district|locality|settlement|base|military\s+base|camp|outpost|checkpoint|airstrip|airport|airbase|port|harbou?r|border\s+crossing|bridge|highway|main\s+road|supply\s+route|corridor|compound|barrack(?:s)?|headquarters|garrison|capital|quarter|neighbou?rhood|city|oil\s+field|mine|key\s+position|stronghold)\b/i;
  const CONTROL_SHIFT_PATTERNS = [
    {
      kind: 'Retaken',
      tone: 'retaken',
      re: /\b(?:retakes?|retook|retaken|recaptures?|recaptured|reclaims?|reclaimed|liberates?|liberated|regains?\s+control\s+of|regained\s+control\s+of)\b/i,
    },
    {
      kind: 'Captured',
      tone: 'captured',
      re: /\b(?:seizes?|seized|captures?|captured|overruns?|overran|takes?\s+control\s+of|took\s+control\s+of|falls?\s+to|fell\s+to)\b/i,
    },
    {
      kind: 'Besieged',
      tone: 'besieged',
      re: /\b(?:besieges?|besieged|under\s+siege|encircles?|encircled|cuts?\s+off|cut\s+off|blockad(?:es?|ed))\b/i,
    },
  ];

  // Asymmetric & Insurgency Tactics
  const ASYMMETRIC_TACTICS = [
    { label: 'VBIED / Car Bomb', re: /\b(?:car\s+bombs?|truck\s+bombs?|VBIEDs?|vehicle[- ]borne\s+improvised)\b/i },
    { label: 'IED / Roadside Bomb', re: /\b(?:roadside\s+bombs?|IEDs?|improvised\s+explosive|landmines?|booby[- ]trap(?:s|ped)?)\b/i },
    { label: 'Suicide Attack', re: /\b(?:suicide\s+(?:bomb(?:er|ing|ings)?|attack(?:s|er)?|vest))\b/i },
    { label: 'Ambush / Convoy Attack', re: /\b(?:ambush(?:es|ed|ing)?|attack(?:s|ed)?\s+(?:on\s+)?(?:a\s+|an\s+|the\s+)?(?:military\s+|security\s+|supply\s+)?convoy)\b/i },
    { label: 'Base / Checkpoint Raid', re: /\b(?:raid(?:s|ed|ing)?\s+(?:on\s+)?(?:a\s+|an\s+|the\s+)?(?:military\s+|army\s+|police\s+|security\s+)?(?:base|camp|outpost|checkpoint|post|barrack)|storms?\s+(?:a\s+|the\s+)?(?:base|camp|checkpoint|compound))\b/i },
    { label: 'Drone / Mortar Harassment', re: /\b(?:drone\s+(?:attacks?|strikes?|swarms?)|mortar\s+(?:attacks?|fire|shells?|strikes?))\b/i },
    { label: 'Targeted Assassination', re: /\b(?:assassinat(?:es?|ed|ion)|targeted\s+killing)\b/i },
    { label: 'Hostage / Abduction', re: /\b(?:hostages?|abduct(?:s|ed|ion)|kidnap(?:s|ped|ping))\b/i },
    { label: 'Infrastructure Sabotage', re: /\b(?:sabotag(?:e|ed|ing)|blows?\s+up\s+(?:pipeline|bridge|power|rail)|strikes?\s+(?:on\s+)?(?:refinery|oil\s+facility|power\s+(?:plant|grid)|nuclear\s+(?:site|facility)|port|airport))\b/i },
    { label: 'Maritime Boarding / Seizure', re: /\b(?:board(?:s|ed|ing)\s+(?:a\s+|the\s+)?(?:ship|vessel|tanker)|seiz(?:es?|ed)\s+(?:a\s+|the\s+)?(?:ship|vessel|tanker)|hijack(?:s|ed|ing)\s+(?:a\s+|the\s+)?(?:ship|vessel|tanker))\b/i },
  ];

  const IMPACT_RE = /\b((?:at\s+least\s+)?(?:\d{1,4}|dozens?\s+of|scores?\s+of|hundreds?\s+of|thousands?\s+of)\s+(?:[a-z]+\s+){0,2}(?:killed|dead|deaths?|wounded|injured|displaced|missing|captured|hostages?|drone\s+attacks?|air\s?strikes?|missiles?))\b/i;

  function haversineKm(lat1, lng1, lat2, lng2) {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLng = (lng2 - lng1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) ** 2 +
      Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function isKineticStoryline(members) {
    return Array.isArray(members) && members.some(m => KINETIC_CATEGORIES.has(m?.type));
  }

  function isSitePin(act) {
    if (!act || !Number.isFinite(act.lat) || !Number.isFinite(act.lng)) return false;
    if (SITE_PRECISIONS.has(act.locationPrecision)) return true;
    const reg = String(act.region || '').trim().toLowerCase();
    const country = String(act.theater?.name || '').trim().toLowerCase();
    return Boolean(reg && country && reg !== country && !reg.includes('unverified'));
  }

  function cleanHeadline(act) {
    if (!act) return 'Unknown';
    if (act.eventTitle) return act.eventTitle;
    return String(act.headline || act.brief || act.region || act.name || 'Unknown')
      .replace(/^[^:]{0,80}\blive(?: updates?)?\s*:\s*(?=.{15})/i, '')
      .trim();
  }

  function incidentCorpus(act) {
    const parts = [act.eventTitle, act.headline, act.brief];
    if (Array.isArray(act.highlights)) parts.push(...act.highlights);
    if (Array.isArray(act.topArticles)) {
      for (const a of act.topArticles) {
        if (a?.title) parts.push(a.title);
        if (a?.snippet) parts.push(a.snippet);
      }
    }
    return parts.filter(Boolean).join('. ');
  }

  function incidentLeadText(act) {
    const leadArt = Array.isArray(act.topArticles) ? act.topArticles[0] : null;
    return [act.eventTitle, act.headline, act.brief, leadArt?.title, leadArt?.snippet]
      .filter(Boolean)
      .join('. ');
  }

  function incidentOrigins(act) {
    const origins = new Set();
    if (Array.isArray(act.topArticles)) {
      for (const a of act.topArticles) {
        const key = (a?.origin || a?.source || '').trim().toLowerCase();
        if (key) origins.add(key);
      }
    }
    if (!origins.size) {
      const n = Math.max(1, Number(act.sourceDiversity) || 1);
      for (let i = 0; i < n; i++) origins.add(`${act.id}:src:${i}`);
    }
    return origins;
  }

  function incidentMotionText(act) {
    const firstBrief = String(act.brief || '').split(/(?<=[.!?])\s+/)[0] || '';
    return [act.eventTitle, act.headline, firstBrief].filter(Boolean).join('. ');
  }

  function extractImpactLabel(act) {
    const evImp = act.event?.impact ? String(act.event.impact).trim() : '';
    if (evImp && !/^(?:unknown|none|n\/a|unspecified|unconfirmed|null)$/i.test(evImp)) return evImp;
    if (Array.isArray(act.highlights)) {
      const hi = act.highlights.find(h =>
        !/^(?:unknown|none)$/i.test(String(h || '').trim()) &&
        /\b(?:\d+|dozens?|scores?|hundreds?|thousands?)\b/i.test(h) &&
        /\b(?:killed|dead|injured|wounded|displaced|drone|missile|strike|hostage|captured)\b/i.test(h)
      );
      if (hi) return String(hi).trim();
    }
    const m = incidentMotionText(act).match(IMPACT_RE);
    return m ? m[1].trim() : null;
  }

  function buildTheaterSitrep(storyId, activities, { now = new Date().toISOString() } = {}) {
    if (!storyId || !Array.isArray(activities)) return null;
    const members = activities.filter(a => a?.storyline?.id === storyId);
    if (!members.length || !isKineticStoryline(members)) return null;

    const nowMs = Date.parse(now) || Date.now();
    const sorted = [...members].sort((a, b) =>
      (Date.parse(b.newestEvidenceAt || b.lastChecked || 0) || 0) -
      (Date.parse(a.newestEvidenceAt || a.lastChecked || 0) || 0) ||
      (Number(b.score) || 0) - (Number(a.score) || 0)
    );
    const lead = members.find(a => a.id === a.storyline?.leadId) || sorted[0];
    const story = lead.storyline;

    // 1. Operational Tempo & Span
    const timestamps = members
      .map(m => Date.parse(m.newestEvidenceAt || m.lastChecked || ''))
      .filter(Number.isFinite);
    const earliestStoryMs = timestamps.length ? Math.min(...timestamps) : nowMs;
    const latestStoryMs = timestamps.length ? Math.max(...timestamps) : nowMs;
    const storySpanMs = latestStoryMs - earliestStoryMs;

    const coreCount = members.filter(m => !m.storyline?.memberRole || m.storyline.memberRole === 'core').length;
    const spilloverCount = members.length - coreCount;
    const confirmedCount = members.filter(m => m.evidenceState === 'confirmed').length;
    const maxScore = Math.max(...members.map(m => Number(m.score) || 0));
    const maxSurge = Math.max(0, ...members.map(m => Number(m.signalBreakdown?.surgeRatio) || 0));
    const isAnomalous = members.some(m => m.signalBreakdown?.isAnomalous);

    // Child promoted fronts & parent theater links
    const parentLead = story.parentStoryId
      ? activities.find(a => a.storyline?.id === story.parentStoryId && a.id === a.storyline.leadId) ||
        activities.find(a => a.storyline?.id === story.parentStoryId)
      : null;
    const childFrontsMap = new Map();
    for (const other of activities) {
      if (other?.storyline?.parentStoryId === story.id && !childFrontsMap.has(other.storyline.id)) {
        const cLead = activities.find(x => x.storyline?.id === other.storyline.id && x.id === x.storyline.leadId) || other;
        childFrontsMap.set(other.storyline.id, {
          storyId: other.storyline.id,
          label: other.storyline.label,
          kind: other.storyline.kind,
          count: other.storyline.count,
          leadId: cLead.id,
        });
      }
    }

    // 2. Active Sites & Geographic Anchors
    const siteMap = new Map();
    for (const act of sorted) {
      if (!Number.isFinite(act.lat) || !Number.isFinite(act.lng)) continue;
      const name = String(act.region || act.theater?.name || 'Unknown').trim();
      const countryCode = act.theater?.code || '';
      const key = `${name.toLowerCase()}::${countryCode}`;
      const ts = Date.parse(act.newestEvidenceAt || act.lastChecked || '') || nowMs;
      const isCore = !act.storyline?.memberRole || act.storyline.memberRole === 'core';
      const existing = siteMap.get(key);
      if (!existing) {
        siteMap.set(key, {
          key,
          name,
          countryCode,
          countryName: act.theater?.name || '',
          lat: Number(act.lat),
          lng: Number(act.lng),
          isSiteSpecific: isSitePin(act),
          memberRole: isCore ? 'core' : (act.storyline.memberRole || 'spillover'),
          maxScore: Number(act.score) || 0,
          incidentIds: [act.id],
          latestMs: ts,
          earliestMs: ts,
        });
      } else {
        existing.incidentIds.push(act.id);
        existing.maxScore = Math.max(existing.maxScore, Number(act.score) || 0);
        if (isCore) existing.memberRole = 'core';
        if (isSitePin(act)) existing.isSiteSpecific = true;
        if (ts > existing.latestMs) existing.latestMs = ts;
        if (ts < existing.earliestMs) existing.earliestMs = ts;
      }
    }

    const rawSites = [...siteMap.values()];
    const hasOlderSite = rawSites.length > 1 && rawSites.some(s => (nowMs - s.earliestMs) > 12 * 3600000);
    const sites = rawSites
      .map(s => ({
        ...s,
        latestAt: new Date(s.latestMs).toISOString(),
        earliestAt: new Date(s.earliestMs).toISOString(),
        isNew12h: hasOlderSite && (nowMs - s.earliestMs) <= 12 * 3600000,
      }))
      .sort((a, b) =>
        Number(b.memberRole === 'core') - Number(a.memberRole === 'core') ||
        Number(b.isSiteSpecific) - Number(a.isSiteSpecific) ||
        b.maxScore - a.maxScore ||
        b.latestMs - a.latestMs
      );

    // Deduplicated geographic anchors for Live ADS-B radius queries (merge within 120 km)
    const anchors = [];
    for (const s of sites) {
      if (anchors.length >= 8) break;
      if (anchors.some(a => haversineKm(a.lat, a.lng, s.lat, s.lng) < 120)) continue;
      anchors.push({ lat: s.lat, lng: s.lng, name: s.name });
    }

    let bounds = null;
    if (sites.length) {
      const lats = sites.map(s => s.lat);
      const lngs = sites.map(s => s.lng);
      const minLat = Math.min(...lats), maxLat = Math.max(...lats);
      const minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
      bounds = {
        minLat, maxLat, minLng, maxLng,
        centerLat: Number(((minLat + maxLat) / 2).toFixed(4)),
        centerLng: Number(((minLng + maxLng) / 2).toFixed(4)),
      };
    }

    // 3. Reported Assets, Platforms & Armed Units (Evidence-Linked)
    const assetMaps = { air: new Map(), strikeAd: new Map(), naval: new Map(), groundUnits: new Map() };
    const recordAsset = (domain, rawLabel, act, isSpecific = false) => {
      const label = String(rawLabel || '').trim();
      if (!label) return;
      const key = label.toLowerCase().replace(/[\s-]+/g, '');
      const bucket = assetMaps[domain];
      if (!bucket) return;
      const origins = incidentOrigins(act);
      const ts = Date.parse(act.newestEvidenceAt || act.lastChecked || '') || nowMs;
      const existing = bucket.get(key);
      if (!existing) {
        bucket.set(key, {
          key: `${domain}:${key}`,
          domain,
          label,
          isSpecific,
          incidentIds: new Set([act.id]),
          origins: new Set(origins),
          latestMs: ts,
        });
      } else {
        existing.incidentIds.add(act.id);
        for (const o of origins) existing.origins.add(o);
        if (isSpecific && !existing.isSpecific) {
          existing.label = label;
          existing.isSpecific = true;
        }
        if (ts > existing.latestMs) existing.latestMs = ts;
      }
    };

    // 4. Force Movements, Territorial Control Shifts & Asymmetric Tactics
    const movements = [];
    const controlShifts = [];
    const tacticMap = new Map();
    const impacts = [];

    for (const act of sorted) {
      const corpus = incidentCorpus(act);
      const motionText = incidentMotionText(act);
      const leadText = incidentLeadText(act);
      const ts = Date.parse(act.newestEvidenceAt || act.lastChecked || '') || nowMs;
      const origins = incidentOrigins(act);

      // Assets: dynamic designators first
      for (const dyn of DYNAMIC_DESIGNATORS) {
        dyn.re.lastIndex = 0;
        let m;
        while ((m = dyn.re.exec(corpus)) !== null) {
          recordAsset(dyn.domain, dyn.normalize(m[1]), act, true);
        }
      }
      // Assets: canonical domain classes
      for (const cls of ASSET_CLASSES) {
        if (cls.re.test(corpus)) {
          recordAsset(cls.domain, cls.label, act, false);
        }
      }

      // Movements & operational posture (headline + first brief sentence only; never flag hypothetical reviews/warnings)
      if (!['review', 'warning'].includes(act.event?.development)) {
        for (const mp of MOVEMENT_PATTERNS) {
          if (mp.re.test(motionText)) {
            movements.push({
              kind: mp.kind,
              tone: mp.tone,
              situationId: act.id,
              title: cleanHeadline(act),
              region: act.region || act.theater?.name || 'Unknown',
              evidenceState: act.evidenceState,
              sourceCount: act.sourceDiversity || origins.size || 1,
              at: act.newestEvidenceAt || act.lastChecked || now,
            });
            break;
          }
        }
      }

      // Territorial control shifts (require verb + tactical objective in same sentence of headline/brief)
      const sentences = motionText.split(/(?<=[.!?])\s+/);
      for (const sent of sentences) {
        if (!CONTROL_OBJECT_RE.test(sent)) continue;
        const shiftHit = CONTROL_SHIFT_PATTERNS.find(cp => cp.re.test(sent));
        if (shiftHit) {
          controlShifts.push({
            kind: shiftHit.kind,
            tone: shiftHit.tone,
            situationId: act.id,
            title: cleanHeadline(act),
            region: act.region || act.theater?.name || 'Unknown',
            evidenceState: act.evidenceState,
            sourceCount: act.sourceDiversity || origins.size || 1,
            at: act.newestEvidenceAt || act.lastChecked || now,
          });
          break;
        }
      }

      // Asymmetric / insurgency tactics
      for (const tp of ASYMMETRIC_TACTICS) {
        if (tp.re.test(corpus)) {
          const existing = tacticMap.get(tp.label);
          if (!existing) {
            tacticMap.set(tp.label, {
              label: tp.label,
              incidentIds: new Set([act.id]),
              origins: new Set(origins),
              latestMs: ts,
            });
          } else {
            existing.incidentIds.add(act.id);
            for (const o of origins) existing.origins.add(o);
            if (ts > existing.latestMs) existing.latestMs = ts;
          }
        }
      }

      // Per-incident attributed impact (strictly never summed across incidents)
      const impactText = extractImpactLabel(act);
      if (impactText) {
        impacts.push({
          situationId: act.id,
          region: act.region || act.theater?.name || 'Unknown',
          impact: impactText,
          score: Number(act.score) || 0,
          evidenceState: act.evidenceState,
          sourceCount: act.sourceDiversity || origins.size || 1,
          at: act.newestEvidenceAt || act.lastChecked || now,
        });
      }
    }

    const finalizeBucket = map => [...map.values()]
      .map(x => ({
        key: x.key,
        domain: x.domain,
        label: x.label,
        isSpecific: x.isSpecific,
        incidentIds: [...x.incidentIds],
        sourceCount: x.origins.size,
        latestAt: new Date(x.latestMs).toISOString(),
      }))
      .sort((a, b) =>
        b.incidentIds.length - a.incidentIds.length ||
        b.sourceCount - a.sourceCount ||
        Number(b.isSpecific) - Number(a.isSpecific) ||
        a.label.localeCompare(b.label)
      )
      .slice(0, 10);

    const assets = {
      air: finalizeBucket(assetMaps.air),
      strikeAd: finalizeBucket(assetMaps.strikeAd),
      naval: finalizeBucket(assetMaps.naval),
      groundUnits: finalizeBucket(assetMaps.groundUnits),
    };
    const totalAssets = assets.air.length + assets.strikeAd.length + assets.naval.length + assets.groundUnits.length;

    const tactics = [...tacticMap.values()]
      .map(x => ({
        label: x.label,
        incidentIds: [...x.incidentIds],
        sourceCount: x.origins.size,
        latestAt: new Date(x.latestMs).toISOString(),
      }))
      .sort((a, b) => b.incidentIds.length - a.incidentIds.length || b.sourceCount - a.sourceCount)
      .slice(0, 8);

    return {
      storyId: story.id,
      storyKey: story.key,
      label: story.label,
      kind: story.kind,
      type: story.type,
      countries: story.countries || [],
      leadId: lead.id,
      generatedAt: now,
      tempo: {
        total: members.length,
        core: coreCount,
        spillover: spilloverCount,
        confirmed: confirmedCount,
        developing: members.length - confirmedCount,
        maxScore,
        maxSurge,
        isAnomalous,
        since: story.since || new Date(earliestStoryMs).toISOString(),
        latestAt: new Date(latestStoryMs).toISOString(),
      },
      parentFront: parentLead ? { storyId: story.parentStoryId, label: story.parentStoryLabel || parentLead.storyline?.label, leadId: parentLead.id } : null,
      childFronts: [...childFrontsMap.values()],
      sites,
      anchors,
      bounds,
      assets,
      totalAssets,
      movements: movements.slice(0, 12),
      controlShifts: controlShifts.slice(0, 10),
      tactics,
      impacts: impacts.slice(0, 8),
      dispatches: sorted.map(act => ({
        id: act.id,
        title: cleanHeadline(act),
        region: act.region || act.theater?.name || 'Unknown',
        countryCode: act.theater?.code || '',
        type: act.type || 'Unclassified',
        score: Number(act.score) || 0,
        evidenceState: act.evidenceState,
        confidence: act.confidence,
        sourceCount: act.sourceDiversity || 1,
        memberRole: act.storyline?.memberRole || 'core',
        subTheater: act.storyline?.subTheater || null,
        at: act.newestEvidenceAt || act.lastChecked || now,
        impact: extractImpactLabel(act),
        topSource: act.topArticles?.[0]?.source || null,
      })),
    };
  }

  function formatMarkdown(sitrep, adsb = null) {
    if (!sitrep) return '';
    const lines = [];
    const stamp = String(sitrep.generatedAt || new Date().toISOString()).replace('T', ' ').slice(0, 16) + ' UTC';
    lines.push(`# THEATER SITREP — ${sitrep.label}`);
    lines.push(`*Generated ${stamp} · ${sitrep.tempo.core} core${sitrep.tempo.spillover ? `, ${sitrep.tempo.spillover} spillover` : ''} · ${sitrep.tempo.confirmed} confirmed / ${sitrep.tempo.developing} developing · Peak ${sitrep.tempo.maxScore.toFixed(1)}/10*`);
    lines.push('');

    if (sitrep.sites.length) {
      lines.push('## Active Sites');
      for (const s of sitrep.sites.slice(0, 10)) {
        const tag = s.isNew12h ? ' [NEW <12h]' : '';
        const role = s.memberRole !== 'core' ? ` (${s.memberRole})` : '';
        lines.push(`- **${s.name}**${s.countryCode ? ` (${s.countryCode})` : ''}${role}${tag} — ${s.incidentIds.length} report${s.incidentIds.length === 1 ? '' : 's'}, max ${s.maxScore.toFixed(1)}/10`);
      }
      lines.push('');
    }

    if (sitrep.controlShifts.length) {
      lines.push('## Territorial Control Shifts');
      for (const c of sitrep.controlShifts) {
        lines.push(`- **[${c.kind}]** ${c.region}: ${c.title} (${c.evidenceState === 'confirmed' ? `Confirmed, ${c.sourceCount} src` : `Developing, ${c.sourceCount} src`})`);
      }
      lines.push('');
    }

    if (sitrep.movements.length) {
      lines.push('## Force Movements & Posture');
      for (const m of sitrep.movements) {
        lines.push(`- **[${m.kind}]** ${m.region}: ${m.title} (${m.sourceCount} src)`);
      }
      lines.push('');
    }

    if (sitrep.totalAssets > 0 || sitrep.tactics.length) {
      lines.push('## Reported Platforms, Units & Tactics (Evidence-Cited)');
      const groups = [
        ['Air / Aviation', sitrep.assets.air],
        ['Missiles / Drones / Air Defense', sitrep.assets.strikeAd],
        ['Naval / Maritime', sitrep.assets.naval],
        ['Ground Hardware & Units', sitrep.assets.groundUnits],
      ];
      for (const [title, list] of groups) {
        if (!list.length) continue;
        lines.push(`- **${title}:** ${list.map(x => `${x.label} (${x.incidentIds.length})`).join(', ')}`);
      }
      if (sitrep.tactics.length) {
        lines.push(`- **Asymmetric Tactics:** ${sitrep.tactics.map(t => `${t.label} (${t.incidentIds.length})`).join(', ')}`);
      }
      lines.push('');
    }

    if (adsb && adsb.available) {
      lines.push(`## Live Military Airspace (ADS-B · ${adsb.radiusKm} km radius · ${adsb.provider})`);
      lines.push('*Transponder-on military aviation only (tankers, ISR, UAVs, airlift); combat sorties typically fly dark.*');
      if (adsb.aircraft && adsb.aircraft.length) {
        for (const ac of adsb.aircraft.slice(0, 10)) {
          const alt = ac.onGround ? 'GND' : (ac.altFt != null ? `${ac.altFt.toLocaleString('en-US')} ft` : '—');
          const spd = ac.speedKt != null ? `${ac.speedKt} kt` : '—';
          const op = ac.operator ? ` · ${ac.operator}` : '';
          lines.push(`- **${ac.callsign}** (${ac.icaoType || 'MIL'} · ${ac.role}${op}) — ${alt}, ${spd}, ${ac.distanceKm} km from theater`);
        }
      } else {
        lines.push('- No transponder-on military aircraft currently detected within radius.');
      }
      lines.push('');
    }

    lines.push('## Attributed Dispatches (48h)');
    for (const d of sitrep.dispatches.slice(0, 12)) {
      const stateStr = d.evidenceState === 'confirmed' ? `Confirmed · ${d.sourceCount} src` : `Developing · ${d.sourceCount} src`;
      const imp = d.impact ? ` [${d.impact}]` : '';
      lines.push(`- **${d.score.toFixed(1)}/10 · ${d.region}:** ${d.title}${imp} (${stateStr})`);
    }
    return lines.join('\n');
  }

  return {
    KINETIC_CATEGORIES,
    isKineticStoryline,
    buildTheaterSitrep,
    formatMarkdown,
  };
});
