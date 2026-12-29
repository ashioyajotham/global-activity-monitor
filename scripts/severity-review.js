'use strict';
const fs = require('node:fs');
const { createHash } = require('node:crypto');

function replay(scans) {
    const unique = new Map();
    for (const scan of scans) {
        if (!['live','pages','local'].includes(scan.channel) || !Number.isFinite(Date.parse(scan.at)))
            throw Error('Invalid scan');
        for (const row of scan.observations) {
            const key = JSON.stringify([scan.channel,scan.at,scan.version,row.incident]);
            const id = createHash('sha256').update(key).digest('hex').slice(0,24);
            const entry = { id, channel:scan.channel, at:scan.at, version:scan.version, ...row };
            if (unique.has(id) && JSON.stringify(unique.get(id)) !== JSON.stringify(entry))
                throw Error('Conflicting scan ' + id);
            unique.set(id,entry);
        }
    }
    return [...unique.values()].sort((a,b) => Date.parse(a.at)-Date.parse(b.at) || a.id.localeCompare(b.id));
}

// Keep the first observation of each distinct scoring report per episode.
// Repeated scans must not give a long-lived headline extra votes.
function samples(rows) {
    const seen = new Set();
    return rows.filter(r => {
        if (!r.basis?.id || !Number.isFinite(r.score)) return false;
        const key = JSON.stringify([r.channel,r.version,r.story || r.incident,r.basis.id]);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

function blind(rows) {
    return samples(rows).map(r => ({ id:r.id, at:r.at, region:r.region,
        title:r.basis.title, publisher:r.basis.publisher, published:r.basis.publishedAt,
        rating:null, note:'' }));
}

const tiers = ['monitoring','elevated','critical'];
function evaluate(rows, labels) {
    const eligible = samples(rows), byId = new Map(eligible.map(r => [r.id,r]));
    const seen = new Set(), misses = [];
    const matrix = tiers.map(() => [0,0,0]);
    let n = 0, distance = 0;
    for (const label of labels) {
        const r = byId.get(label.id);
        if (!r || seen.has(label.id)) throw Error('Unknown or duplicate observation ' + label.id);
        seen.add(label.id);
        if (label.rating === null) continue;
        const expected = tiers.indexOf(label.rating);
        if (expected < 0) throw Error('Invalid rating for ' + label.id);
        const actual = r.score >= 7.5 ? 2 : r.score >= 4.5 ? 1 : 0;
        matrix[expected][actual]++;
        distance += Math.abs(actual-expected);
        n++;
        if (expected !== actual) misses.push({ id:r.id, engine:r.basis.engine, category:r.category,
            expected:label.rating, actual:tiers[actual], score:r.score });
    }
    return { eligible:eligible.length, rated:n, tiers, reviewerRowsByGamColumns:matrix,
        agreement:n ? (n-misses.length)/n : null, meanTierError:n ? distance/n : null, misses };
}

function reviewers(rows, first, second) {
    evaluate(rows,first);
    evaluate(rows,second);
    const other = new Map(second.map(r => [r.id,r.rating]));
    const paired = first.filter(r => r.rating && other.get(r.id));
    const differences = paired.filter(r => r.rating !== other.get(r.id)).map(r => r.id);
    return { paired:paired.length, agreement:paired.length ? 1-differences.length/paired.length : null, differences };
}

if (require.main === module) {
    const [mode, ...files] = process.argv.slice(2);
    const read = file => JSON.parse(fs.readFileSync(file,'utf8'));
    if (!['replay','blind','evaluate','reviewers'].includes(mode) || files.length < (mode === 'reviewers' ? 3 : mode === 'evaluate' ? 2 : 1))
        throw Error('Expected replay|blind|evaluate|reviewers [ratings.json] [second.json] observations.json ...');
    const labels = ['evaluate','reviewers'].includes(mode) && read(files.shift());
    const second = mode === 'reviewers' && read(files.shift());
    const rows = replay(files.flatMap(read));
    console.log(JSON.stringify(second ? reviewers(rows,labels,second) : labels ? evaluate(rows,labels) : mode === 'blind' ? blind(rows) : rows,null,2));
}
module.exports = { replay, blind, evaluate, reviewers };
