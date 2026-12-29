'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../public/forecast');
const start = '2026-12-26T12:00:00Z';
const deadline = '2027-01-10T15:00:00+03:00';
const input = { question: 'Will the bill pass?', probability: 0.7, deadline, criteria: 'Recorded final vote' };
const item = F.create(input, start, 'a');

test('forecast creation validates the question, odds and a strictly future deadline', () => {
  for (const change of [{ deadline: start }, { deadline: 'no' }, { probability: NaN }, { probability: 70 },
    { probability: -1 }, { probability: null }, { criteria: ' ' }, { question: '' }]) {
    assert.throws(() => F.create({ ...input, ...change }, start, 'x'));
  }
  assert.equal(item.deadline, '2027-01-10T12:00:00.000Z');
  assert.equal(F.status(item, start), 'open');
  assert.equal(F.status(item, deadline), 'due');
});

test('no automatic resolution, no premature negative outcomes, no retrospective changes', () => {
  for (const value of ['no','void']) assert.throws(() => F.resolve(item, value, 'pending', start));
  assert.throws(() => F.resolve(item, 'yes', ' ', start));
  assert.throws(() => F.resolve(item, 'yes', 'vote', '2026-01-01'));
  assert.throws(() => F.resolve(item, 'maybe', 'vote', deadline));
  const yes = F.resolve(item, 'yes', 'vote recorded', start);
  assert.throws(() => F.resolve(yes, 'no', 'updated', deadline));
  assert.equal(item.resolution, null);
  assert.equal(yes.probability, item.probability);
});

test('Brier counts only binary outcomes, including exact zero and one', () => {
  const yes = F.resolve(item, 'yes', 'vote recorded', deadline);
  const no = F.resolve(item, 'no', 'deadline passed', deadline);
  const unknown = F.resolve(item, 'void', 'records unavailable', deadline);
  assert.equal(F.summary([item, unknown], deadline).brier, null);
  const result = F.summary([item, yes, no, unknown], deadline);
  assert.equal(result.n, 2);
  assert.equal(result.void, 1);
  assert.equal(result.due, 1);
  assert.ok(Math.abs(result.brier - 0.29) < 1e-12);
  assert.equal(F.score({ ...yes, probability: 1 }), 0);
  assert.equal(F.score({ ...no, probability: 1 }), 1);
  assert.equal(F.score({ ...no, probability: 0 }), 0);
});

test('the stored dossier survives a rotating feed and omits private model data', () => {
  const act = { id: 'id', score: 5, topArticles: [{ id: 'a', title: 'Initial title', _triage: { secret: 'omit' } }] };
  const saved = JSON.stringify(F.snapshot(act, start));
  act.topArticles[0].title = 'Changed';
  assert.equal(JSON.parse(saved).sources[0].title, 'Initial title');
  assert.ok(!saved.includes('secret'));
});

const cuba = F.create({ ...input, probability: .8, question: 'Will US invade Cuba' }, start, 'cuba');
const at = '2026-12-28T12:00:00.000Z';
const story = { id: 'pair', label: 'Cuba · United States' };
const act = { id: 'incident', storyline: story, type: 'Armed Conflict', topArticles: [
  { id: 'new', title: 'Strike reported', publishedAt: at, _triage: 'omit' },
  { id: 'old', title: 'Prior story', publishedAt: start },
  { id: 'unknown', title: 'Unknown' },
  { id: 'future', title: 'Future', publishedAt: '2027-02-01' },
] };

test('standalone forecasts require both parties and only collect dated in-window reports once', () => {
    const items = F.collect(cuba, [act,act], at);
    assert.deepEqual(items.map(s => s.id), ['new']);
    assert.equal(items[0]._triage, undefined);
    assert.equal(F.collect(cuba,[act],at,items),items);
    assert.equal(F.match({...cuba,question:'Will Cuba see protests?'},act),false);
    assert.equal(F.match({...cuba,question:'Will Russia invade Cuba?'},act),false);
    assert.equal(F.match({...cuba,question:'Will the U.S. invade Cuba?'},act),true);
    assert.equal(F.collect(cuba,[act], '2027-02-10').length,1);
    assert.equal(F.status(cuba,at),'open');
    assert.equal(F.score(cuba),null);
    assert.deepEqual(F.collect(F.resolve(cuba,'yes','dated evidence',at),[act],at),[]);
});

test('explicit tracking overrides matching and skips original sources', () => {
    assert.equal(F.match({...cuba,watch:{id:'other'}},act),false);
    assert.equal(F.match({...item,watch:story},act),true);
    assert.deepEqual(F.collect({...item,snapshot:F.snapshot(act,start)},[act],at),[]);
});

test('probability history preserves the initial Brier score and original calibration', () => {
    const updated = F.revise(cuba,.95,'More reports',at);
    assert.equal(updated.probability,.8);
    assert.equal(updated.revisions[0].probability,.95);
    assert.throws(()=>F.revise(updated,.9,'late',deadline));
    const yes = F.resolve(updated,'yes','dated evidence',deadline);
    assert.throws(()=>F.revise(yes,.9,'closed',at));
    assert.equal(F.score(yes).toFixed(2),'0.04');
    assert.deepEqual(F.calibration([yes,cuba,F.resolve(cuba,'no','deadline',deadline),
        F.resolve(cuba,'void','ambiguous',deadline)]),[{pct:80,total:2,yes:1}]);
});

test('a standalone long-horizon watch tracks distinct early signs, setbacks and contested outcomes', () => {
    const r = F.create({ ...input, question:'AGI by 2030?', deadline:'2030-12-31T23:59:00Z',
        toward:'AI + benchmark record', away:'AI + failed replication',
        outcome:'AGI + independently verified' },start,'agi');
    const source = (id,title) => ({id,title,publishedAt:at});
    const search = (...titles) => F.collect(r,[{topArticles:titles.map((t,i)=>source(String(i),t))}],at);
    const good = 'New benchmark record for AI';
    const bad = 'AI trial reports failed replication';
    const observed = 'AGI independently verified by testing lab';
    const denied = 'Lab denies AGI independently verified';
    const assess = (...titles) => F.assessment(r,search(...titles),at);
    assert.equal(assess('AI advances','benchmark record','Rail benchmark record').label,'Monitoring');
    assert.equal(assess(good,good).steps.length,1);
    assert.equal(assess(good).label,'Early signal toward Yes');
    assert.equal(assess(bad).label,'Counterevidence reported');
    assert.equal(assess(good,bad).label,'Mixed signals');
    assert.equal(assess(observed).label,'Possible outcome reported');
    for (const title of [denied,observed+'?', 'Could AGI be independently verified?'])
        assert.equal(assess(title).label,'Uncertain report');
    assert.equal(F.assessment(r, [],r.deadline).label,'Deadline passed · outcome unclear');
    assert.equal(F.score(r),null);
    assert.equal(r.probability,.7);
    assert.throws(()=>F.indicators({outcome:'AGI + '}));
});

test('a strike does not match the invasion milestone and never auto-scores', () => {
    const r = {...cuba, indicators:F.indicators({toward:'Cuba + strike',outcome:'Cuba + ground invasion'})};
    const hits = F.collect(r,[{...act,topArticles:[{id:'a',title:'US strike on Cuba',publishedAt:at}]}],at);
    assert.equal(F.assessment(r,hits,at).label,'Early signal toward Yes');
    assert.equal(F.status(r,at),'open');
    assert.equal(F.score(r),null);
});
