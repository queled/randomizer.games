const test = require('node:test');
const assert = require('node:assert/strict');
const { findTiebreakRaces } = require('../services/tournament-tiebreaks');

// Minimal Race model: the first find() returns the linked races, the second the candidates
function fakeRace(linked, candidates) {
  const calls = [];
  return {
    calls,
    find(query) {
      calls.push(query);
      const rows = calls.length === 1 ? linked : candidates.filter((race) => (
        new Date(race.startedAt) >= query.startedAt.$gte && new Date(race.startedAt) <= query.startedAt.$lte
      ));
      return { select: () => ({ lean: async () => rows }) };
    }
  };
}

const tournament = {
  _id: 't1',
  name: 'Example Main Tournament 2026',
  startDate: new Date('2026-11-02T00:00:00Z'),
  endDate: new Date('2027-02-01T00:00:00Z'),
  game: { racetimeCategories: ['cat'] }
};

function linkedRace(startedAt) {
  return {
    category: 'cat',
    goal: 'Beat the game',
    startedAt,
    tournamentPhase: 'Groups',
    tournamentPool: '1',
    entrants: [{ userId: 'a' }, { userId: 'b' }]
  };
}

function candidate(url, startedAt, info) {
  return {
    _id: url,
    url,
    goal: 'Beat the game',
    info,
    startedAt,
    entrants: [{ userId: 'a', userName: 'Alpha' }, { userId: 'b', userName: 'Beta' }]
  };
}

test('a linked race without start date does not open the window to past years', async () => {
  const Race = fakeRace(
    [linkedRace(null), linkedRace(new Date('2026-11-10T00:00:00Z'))],
    [candidate('/cat/old', new Date('2025-11-23T00:00:00Z'), 'Alpha vs Beta Tiebreaker')]
  );
  const proposals = await findTiebreakRaces({ tournament, Race });
  assert.equal(Race.calls[1].startedAt.$gte.getUTCFullYear(), 2026);
  assert.deepEqual(proposals, []);
});

test('a tie-break naming another year is left to its own tournament', async () => {
  const Race = fakeRace(
    [linkedRace(new Date('2026-11-10T00:00:00Z'))],
    [
      candidate('/cat/other', new Date('2026-11-20T00:00:00Z'), 'Example Main Tournament 2025 - Alpha vs Beta Tiebreaker'),
      candidate('/cat/ours', new Date('2026-11-21T00:00:00Z'), 'Example Main Tournament 2026: Alpha vs Beta - tiebreaker')
    ]
  );
  const proposals = await findTiebreakRaces({ tournament, Race });
  assert.deepEqual(proposals.map((proposal) => proposal.raceUrl), ['/cat/ours']);
});

test('a finished tournament does not take tie-breaks played months after its end', async () => {
  const finished = { ...tournament, name: 'Example Turnier', startDate: new Date('2024-01-01T00:00:00Z'), endDate: new Date('2024-04-07T00:00:00Z') };
  const Race = fakeRace(
    [{ ...linkedRace(new Date('2024-02-01T00:00:00Z')) }],
    [candidate('/cat/later', new Date('2024-07-04T00:00:00Z'), 'Other Tourney 2024 - Group H - Tie Breaker Race')]
  );
  const proposals = await findTiebreakRaces({ tournament: finished, Race });
  assert.deepEqual(proposals, []);
});
