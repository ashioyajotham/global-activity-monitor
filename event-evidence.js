'use strict';

// A person's status or a camp's name is context, even when it occurs in a headline.
const displacement = /\b(?:displace[sd]? (?:over |nearly |at least )?(?:\d[\d,]*|hundreds|thousands|families|residents|people)|(?:\d[\d,]*|hundreds|thousands|millions)(?: of)?(?: [\w-]+){0,3} (?:newly |forcibly )?(?:displaced|flee|fled|forced to flee)|(?:are|were|newly|forcibly) displaced|displaced by (?:floods|fighting|war|violence)|(?:new |fresh |forced |mass )displacement|(?:influx|surge|arrival) of (?:\w+ ){0,3}refugees|refugees (?:arrive|flee|cross|stream)\w*)\b/i;
const deprivation = /\b(?:(?:runs?|ran|running) out of (?:clean |drinking )?(?:water|food|medicine|supplies)|(?:water|food|shelter|medicine) shortages?|(?:aid|relief)(?: deliveries| supplies| access)? (?:halted|blocked|suspended|cut off)|(?:suspends?|blocks?|halts?) (?:food |humanitarian )?aid|(?:declares?|confirms?) (?:a )?famine|famine (?:declared|confirmed|spreads|hits)|widespread starvation|humanitarian (?:catastrophe|emergency)|(?:worsening|deepening) humanitarian crisis|(?:tents?|homes?|shelters?) (?:damaged|destroyed|flooded))\b/i;
const disputed = /\b(?:no|not|without|denies|deny|denied|refutes?|disputes?|no evidence of|no reports of|risk of|fears? of|could|might|may face|may trigger|would|if|anniversary of)\b[^.!?;]{0,75}\b(?:displac\w*|starvation|famine|refugees?|humanitarian catastrophe|humanitarian emergency|shortages?)\b|\b(?:mass displacement|famine|starvation)\b[^.!?;]{0,35}\b(?:denied|disputed|averted|ruled out)\b/i;

function humanitarianEvidence(title, snippet) {
    if (disputed.test(title)) return null;
    for (const sentence of [title, ...snippet.split(/[.!?;]/)]) {
        if (disputed.test(sentence)) continue;
        const match = sentence.match(displacement) || sentence.match(deprivation);
        if (match) return match[0];
    }
    return null;
}

const policy = /\b(?:enacts?|enacted|passes|passed|adopts?|adopted|approves?|approved|implements?|implemented|imposes?|imposed|lifts?|lifted|repeals?|repealed|signs?|signed|introduces?|introduced)\b[^.!?;]{0,55}\b(?:border|immigration|asylum|refugee|defen[cs]e|security|emergency|energy|export|import|migration|military)\b[^.!?;]{0,35}\b(?:policy|law|bill|rules?|regulations?|restrictions?|ban|controls?|reform|decree)\b/i;
function policyMeasure(title) {
    if (/\b(?:could|may|might|would|plans? to|set to|urged to|fails? to|refuses? to|not|denies|proposes?|sanctions?|embargo|treaty|bilateral|ceasefire)\b/i.test(title)) return null;
    const restriction = /\b(?:(?:bans?|banned|restricts?|suspends?) (?:the )?(?:exports?|imports?) of|(?:tightens?|eases?) (?:border|immigration|asylum) (?:checks|controls|rules))\b/i;
    return title.match(policy)?.[0] || title.match(restriction)?.[0] || null;
}

function grounded(entry, article) {
    if (!entry || !entry.relevant) return !!entry;
    const normalize = s => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const quote = normalize(entry.evidenceQuote);
    return !!quote && [article.title, article.snippet].some(s => normalize(s).includes(quote));
}

module.exports = { humanitarianEvidence, policyMeasure, grounded };
