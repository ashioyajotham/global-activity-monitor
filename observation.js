'use strict';

// Deliberate allowlist shared by local history and the sampled Pages archive.
function observation(s) {
    const story = s.storyline;
    const driver = s.topArticles?.find(a => a.id === s.scoreBasis?.id);
    return {
        incident: s.id, story: story?.id ?? null, storyKey: story?.key ?? null,
        lead: story ? story.leadId === s.id : true,
        category: s.type, region: s.region, score: s.score ?? null,
        verification: s.evidenceState, origins: s.sourceDiversity,
        newestEvidenceAt: s.newestEvidenceAt, headline: s.headline,
        basis: driver ? {
            id: driver.id, title: driver.title, publishedAt: driver.publishedAt,
            publisher: driver.source, engine: driver.classification?.engine,
            model: driver.classification?.model, reasons: driver.classification?.reasons,
            ties: s.scoreBasis.ties,
        } : null,
    };
}

module.exports = { observation };
