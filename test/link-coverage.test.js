const test = require('node:test');
const assert = require('node:assert/strict');
const { computeLinkCoverage, summarizeCoverage } = require('../services/link-coverage');

const collection = docs => ({ find: () => ({ select: () => ({ lean: async () => docs }) }) });
const coverageOf = async (tournament, { races = [], matches = [] } = {}) => {
  const coverage = await computeLinkCoverage({
    tournaments: [{ _id: 't1', ...tournament }],
    Race: collection(races.map(race => ({ tournamentId: 't1', status: 'finished', ...race }))),
    Match: collection(matches.map(match => ({ tournamentId: 't1', player1Name: 'Aaa', player2Name: 'Bbb', ...match })))
  });
  return coverage.get('t1');
};
const set = (startggSetId, fields = {}) => ({ startggSetId, state: 3, displayScore: 'Aaa 1 - Bbb 0', player1: { name: 'Aaa' }, player2: { name: 'Bbb' }, ...fields });

test('start.gg: a set counts as linked by its own race or by the race naming it', async () => {
  const coverage = await coverageOf(
    { startggId: 1, matches: [set('1', { raceUrl: '/category/aaa' }), set('2'), set('3')] },
    { races: [{ url: '/category/aaa', startggSetId: '1' }, { url: '/category/bbb', startggSetId: '2' }] }
  );
  assert.equal(coverage.playedMatches, 3);
  assert.equal(coverage.linkedMatches, 2);
  assert.equal(coverage.missingMatches, 1);
  assert.equal(coverage.percent, 66);
  assert.equal(coverage.status, 'partial');
  assert.equal(coverage.orphanRaces, 0);
  assert.equal(coverage.rebuilt, false);
});

test('forfeits, sets gone through alone, unplayed and unnamed ones are left out', async () => {
  const coverage = await coverageOf({
    startggId: 1,
    matches: [
      set('1', { raceUrl: '/category/aaa' }), set('2', { displayScore: 'DQ' }), set('3', { withdrawnEntrantId: '9' }),
      set('4', { state: 1 }), set('5', { player2: { name: 'TBD' } })
    ]
  });
  assert.equal(coverage.playedMatches, 1);
  assert.equal(coverage.status, 'complete');
});

test('Challonge: matches come from their own collection', async () => {
  const coverage = await coverageOf({ challongeId: 1 }, {
    matches: [{ _id: 'm1', raceUrl: '/category/aaa' }, { _id: 'm2' }, { _id: 'm3' }],
    races: [{ url: '/category/aaa', matchId: 'm1' }, { url: '/category/bbb', matchId: 'm2' }]
  });
  assert.equal(coverage.playedMatches, 3);
  assert.equal(coverage.linkedMatches, 2);
  assert.equal(coverage.rebuilt, false);
});

test('rebuilt from its races: matches list them by URL, none is an orphan', async () => {
  const coverage = await coverageOf(
    { matches: [set(undefined, { raceUrls: ['/category/aaa', '/category/bbb'] }), set(undefined, { raceUrl: '/category/ccc' }), set(undefined)] },
    { races: [{ url: '/category/aaa' }, { url: '/category/bbb' }, { url: '/category/ccc' }] }
  );
  assert.equal(coverage.rebuilt, true);
  assert.equal(coverage.playedMatches, 3);
  assert.equal(coverage.linkedMatches, 2);
  assert.equal(coverage.orphanRaces, 0);
});

test('orphans: attached to the tournament, to no match; not a qualifier, a tie-break or a cancelled room', async () => {
  const coverage = await coverageOf({ startggId: 1, matches: [] }, {
    races: [
      { url: '/category/aaa' }, { url: '/category/bbb', tournamentPhase: 'Qualifications' },
      { url: '/category/ccc', tiebreak: true }, { url: '/category/ddd', status: 'cancelled' }
    ]
  });
  assert.equal(coverage.orphanRaces, 1);
  assert.equal(coverage.qualifierRaces, 1);
  assert.equal(coverage.tiebreakRaces, 1);
  assert.equal(coverage.status, 'empty');
});

test('totals: tournaments never raced on racetime.gg do not weigh on the percentage', () => {
  const entry = (playedMatches, linkedMatches, status, orphanRaces = 0) => ({ playedMatches, linkedMatches, status, orphanRaces });
  const summary = summarizeCoverage(new Map([['a', entry(10, 10, 'complete')], ['b', entry(10, 5, 'partial', 2)], ['c', entry(30, 0, 'none')], ['d', entry(0, 0, 'empty')]]));
  assert.deepEqual(summary, { playedMatches: 20, linkedMatches: 15, orphanRaces: 2, partial: 1, complete: 1, none: 1, percent: 75 });
});
