const test = require('node:test');
const assert = require('node:assert/strict');
const { parseStandings, parseRacetimeAccount, keepStandings, eventOfBracket, bracketFilter } = require('../helpers/midos-qualifiers');

const HEAD = ['Qualifier Rank', 'Runner', 'Qualifiers Entered', 'Qualifiers Finished', 'Qualifier Points']
  .map(h => `<th class="numeric">${h}</th>`).join('');
const row = (rank, player, entered, finished, points) =>
  `<tr><td class="numeric">${rank}</td><td>${player}</td><td class="numeric">${entered}</td><td class="numeric">${finished}</td><td class="numeric">${points}</td></tr>`;
const page = rows => `<table><thead><tr>${HEAD}</tr></thead><tbody>${rows}</tbody></table>`;

test('standings: players with a Mido\'s House account, a racetime.gg profile only, or deleted', () => {
  assert.deepEqual(parseStandings(page(
    row(1, '<a href="/user/123"><bdi>Player &amp; One</bdi></a>', 6, 5, '4000.50')
    + row(2, '<a href="https://racetime.gg/user/aBc123/player-two">Player Two</a>', 3, 2, '900.00')
    + row(3, '<em>deleted user</em>', 1, 0, '0.00')
  )), [
    { rank: 1, name: 'Player & One', userId: null, midosUserId: '123', entered: 6, finished: 5, points: 4000.5 },
    { rank: 2, name: 'Player Two', userId: 'aBc123', midosUserId: null, entered: 3, finished: 2, points: 900 },
    { rank: 3, name: 'deleted user', userId: null, midosUserId: null, entered: 1, finished: 0, points: 0 }
  ]);
});

test('standings: nothing before the first race, nor on a page with other columns', () => {
  assert.deepEqual(parseStandings(page('<tr><td colspan="5"><i>(no signups yet)</i></td></tr>')), []);
  assert.deepEqual(parseStandings('<table><tr><th>Runner</th></tr><tr><td>Player One</td></tr></table>'), []);
});

test('racetime.gg account of a profile, if it shows one', () => {
  assert.equal(parseRacetimeAccount('<p>racetime.gg: <a href="https://racetime.gg/user/aBc123"><bdi>Player One</bdi></a></p>'), 'aBc123');
  assert.equal(parseRacetimeAccount('<p>No account</p>'), null);
});

test('standings cut down to the players signed up do not replace the full ones', () => {
  const list = n => Array.from({ length: n }, (_, i) => ({ rank: i + 1 }));
  const full = list(100);
  const fewer = list(95);
  assert.equal(keepStandings(full, fewer), fewer);
  assert.equal(keepStandings(full, list(32)), full);
  assert.equal(keepStandings(full, []), full);
  const first = list(3);
  assert.equal(keepStandings(undefined, first), first);
  assert.deepEqual(keepStandings(undefined, []), []);
});

const MAIN = { startggId: 7, name: 'Standard Tournament Season 10 - Main Tournament', gameId: 'oot', startDate: '2027-02-01T19:00:00Z' };

test('the main bracket continues the qualifiers, not its side events nor other seasons and games', () => {
  assert.equal(eventOfBracket(MAIN), 's/10');
  assert.equal(eventOfBracket({ ...MAIN, name: 'Standard Tournament Season 10 Challenge Cup' }), null);
  assert.equal(eventOfBracket({ ...MAIN, name: 'Standard Tournament Season 1' }), null);
  assert.equal(eventOfBracket({ ...MAIN, gameId: 'other' }), null);
  assert.equal(eventOfBracket({ ...MAIN, startDate: '2027-08-01T19:00:00Z' }), null);
  assert.equal(eventOfBracket({ ...MAIN, startDate: null }), null);
});

test('a bracket is saved on the tournament of its qualifiers, unless it already has its own', async () => {
  const model = (own, qualifiers) => ({
    exists: async () => own,
    findOne: () => ({ select: () => ({ lean: async () => qualifiers }) })
  });
  assert.deepEqual(await bracketFilter(model(null, { _id: 'q' }), MAIN), { _id: 'q' });
  assert.deepEqual(await bracketFilter(model({ _id: 'x' }, { _id: 'q' }), MAIN), { startggId: 7 });
  assert.deepEqual(await bracketFilter(model(null, null), MAIN), { startggId: 7 });
  assert.deepEqual(await bracketFilter(model(null, { _id: 'q' }), { ...MAIN, name: 'Other event' }), { startggId: 7 });
});
