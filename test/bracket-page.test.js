const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// public/js/tournament-detail.js runs in the browser: its functions are read in a sandbox
// where window and document only take listeners
const page = (() => {
  const listeners = { addEventListener() {} };
  const context = { window: listeners, document: listeners, console };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/js/tournament-detail.js'), 'utf8'), context);
  return context;
})();

const winners = score => [...page.parseChallongeScores(score, 'complete').games].map(g => (g.p1 > g.p2 ? 1 : 2));

test('Challonge scores: one pair per game gives the series score and its best-of', () => {
  const parsed = page.parseChallongeScores('1-0,0-1,1-0', 'complete');
  assert.deepEqual([parsed.seriesP1, parsed.seriesP2, parsed.label, parsed.isMultiGame], [2, 1, 'BO3', true]);
});

test('Challonge scores: a series score alone is split into games, the decisive one last', () => {
  assert.deepEqual(winners('2-0'), [1, 1]);
  assert.deepEqual(winners('1-2'), [1, 2, 2]);
  const parsed = page.parseChallongeScores('3-2', 'complete');
  assert.deepEqual([parsed.label, parsed.games.length], ['BO5', 5]);
  assert.equal(page.parseChallongeScores('2-1', 'complete').games.at(-1).ambiguous, false);
});

test('Challonge scores: points past a best-of-9 are not split into games', () => {
  const parsed = page.parseChallongeScores('12-7', 'complete');
  assert.equal(parsed.isSeriesOnly, false);
  assert.deepEqual([parsed.seriesP1, parsed.seriesP2, parsed.games.length], [12, 7, 1]);
});

test('Challonge scores: race times and empty scores give nothing', () => {
  assert.equal(page.parseChallongeScores('5423-5610', 'complete'), null);
  assert.equal(page.parseChallongeScores('', 'complete'), null);
  assert.equal(page.parseChallongeScores('forfeit', 'complete'), null);
});

const match = (p1, p2, winner) => ({ player1Id: p1, player1Name: p1, player2Id: p2, player2Name: p2, winnerId: winner });

test('bracket with byes: each match goes in front of the next match its winner played', () => {
  // 3 matches feeding 4 (5 byes): Bea plays the 2nd next match, Hal the 4th, Kim the 1st
  const round = [match('Ann', 'Bea', 'Bea'), match('Gus', 'Hal', 'Hal'), match('Jo', 'Kim', 'Kim')];
  const next = [match('Kim', 'Lia', null), match('Max', 'Bea', null), match('Ned', 'Oto', null), match('Hal', 'Pia', null)];
  const slots = page.slotsFromProgression(round, next);
  assert.deepEqual([...slots].map(m => m && m.winnerId), ['Kim', null, null, 'Bea', null, null, 'Hal', null]);
});

test('bracket with byes: nothing moves while a match is undecided, or in a full round', () => {
  const next = [match('Kim', 'Lia', null), match('Max', 'Bea', null), match('Ned', 'Oto', null)];
  assert.equal(page.slotsFromProgression([match('Ann', 'Bea', 'Bea'), match('Jo', 'Kim', null)], next), null);
  // Twice as many matches as the next round: the usual 2-to-1 layout
  const full = [match('A', 'B', 'A'), match('C', 'D', 'C'), match('E', 'F', 'E'), match('G', 'H', 'G')];
  assert.equal(page.slotsFromProgression(full, [match('A', 'C', null), match('E', 'G', null)]), null);
});

test('a winner picked without a score: 1-0 instead of 0-0', () => {
  const won = { ...match('Ann', 'Bea', 'Bea'), state: 'complete', scoresCsv: '0-0' };
  const open = { ...match('Jo', 'Kim', null), state: 'open', scoresCsv: '0-0' };
  const scored = { ...match('Gus', 'Hal', 'Gus'), state: 'complete', scoresCsv: '2-1' };
  page.scoreUnreportedWins([won, open, scored], []);
  assert.deepEqual([won, open, scored].map(m => m.scoresCsv), ['0-1', '0-0', '2-1']);
});
