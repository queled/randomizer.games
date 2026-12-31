const test = require('node:test');
const assert = require('node:assert/strict');
const { autoLinkTargetsQuery, isAutoLinkDue, isFinishedTournament, autoLinkLimits, keepSureProposals } = require('../helpers/auto-link-targets');

test('a tournament imported in the last 24 hours is linked whatever its state', () => {
  const now = Date.parse('2026-06-02T00:00:00Z');
  const since = new Date('2026-06-01T00:00:00Z');
  const clauses = autoLinkTargetsQuery(now).$or;
  assert.deepEqual(clauses.find((clause) => clause.createdAt), { createdAt: { $gte: since } });
  assert.deepEqual(clauses.find((clause) => clause['source.importedAt']), { 'source.importedAt': { $gte: since } });
});

test('an event over but never closed waits for its weekly refresh, unless a race was just played', () => {
  const now = Date.parse('2026-06-02T00:00:00Z');
  const over = { state: 'active', startDate: '2025-01-10', endDate: '2025-02-10', createdAt: '2025-01-01', source: { importedAt: '2026-05-30' } };
  assert.equal(isAutoLinkDue(over, { now }), false);
  assert.equal(isAutoLinkDue(over, { now, playedLately: true }), true);
  assert.equal(isAutoLinkDue({ ...over, source: { importedAt: '2026-06-01T06:00:00Z' } }, { now }), true);
  assert.equal(isAutoLinkDue({ ...over, createdAt: '2026-06-01T06:00:00Z' }, { now }), true);
  assert.equal(isAutoLinkDue({ ...over, startDate: '2026-05-20', endDate: '2026-07-01' }, { now }), true);
});

test('finished tournament: higher scores asked, and no room its match winner lost', () => {
  assert.equal(isFinishedTournament({ state: 'complete' }), true);
  assert.equal(isFinishedTournament({ state: 'underway' }), false);
  assert.equal(isFinishedTournament({ state: 'created' }), false);

  const limits = { threshold: 300, minGap: 50 };
  assert.deepEqual(autoLinkLimits({ state: 'complete' }, limits), { threshold: 320, minGap: 80 });
  assert.deepEqual(autoLinkLimits({ state: 'underway' }, limits), limits);

  const proposals = [{ raceUrl: 'a' }, { raceUrl: 'b', otherWinner: true }];
  assert.deepEqual(keepSureProposals({ state: 'complete' }, proposals), [{ raceUrl: 'a' }]);
  assert.equal(keepSureProposals({ state: 'underway' }, proposals).length, 2);
});
