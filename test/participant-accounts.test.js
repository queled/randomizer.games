const test = require('node:test');
const assert = require('node:assert/strict');
const { countGroupedPlayers } = require('../helpers/participant-accounts');

test('grouped brackets count each player once, whatever the name in each bracket', () => {
  const participants = [
    { name: 'Alpha42', racetimeUserId: 'a', bracketChallongeId: 1 },
    { name: 'Bravo', bracketChallongeId: 1 },
    { name: 'Charlie', racetimeUserId: 'c', bracketChallongeId: 1 },
    { name: 'Alpha', racetimeUserId: 'a', bracketChallongeId: 2 },
    { name: 'bravo', bracketChallongeId: 2 }
  ];
  const challongeBrackets = [{ challongeId: 1 }, { challongeId: 2 }];
  assert.equal(countGroupedPlayers({ participants, challongeBrackets }), 3);
  assert.equal(countGroupedPlayers({ participants, challongeBrackets: [] }), null);
  assert.equal(countGroupedPlayers({ participants: participants.map(p => ({ ...p, team: 'T' })), challongeBrackets }), null);
});
