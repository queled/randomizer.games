const test = require('node:test');
const assert = require('node:assert/strict');
const { autoLinkTargetsQuery, isFinishedTournament, autoLinkLimits, keepSureProposals } = require('../helpers/auto-link-targets');

test('a tournament imported in the last 24 hours is linked whatever its state', () => {
  const now = Date.parse('2026-06-02T00:00:00Z');
  const since = new Date('2026-06-01T00:00:00Z');
  const clauses = autoLinkTargetsQuery(now).$or;
  assert.deepEqual(clauses.find((clause) => clause.createdAt), { createdAt: { $gte: since } });
  assert.deepEqual(clauses.find((clause) => clause['source.importedAt']), { 'source.importedAt': { $gte: since } });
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
