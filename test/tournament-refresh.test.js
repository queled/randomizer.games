const test = require('node:test');
const assert = require('node:assert/strict');
const { isOver, isRefreshDue, playedLatelyIds } = require('../helpers/tournament-refresh');

const now = Date.parse('2026-06-30T12:00:00Z');
const ago = hours => new Date(now - hours * 60 * 60 * 1000);
const running = { startDate: '2026-06-01', endDate: '2026-07-20' };
const over = { startDate: '2025-01-10', endDate: '2025-02-10' };

test('over: finished for the site, and no race played lately', () => {
  assert.equal(isOver({ state: 'active', ...over }, false, now), true);
  assert.equal(isOver({ state: 'active', ...over }, true, now), false);
  assert.equal(isOver({ state: 'active', ...running }, false, now), false);
});

test('start.gg: read at every run while played, once a week when never closed', () => {
  const event = (dates, hours) => ({ startggId: 1, state: 'active', ...dates, source: { importedAt: ago(hours) } });
  assert.equal(isRefreshDue(event(running, 0.25), { now }), true);
  assert.equal(isRefreshDue(event(over, 24), { now }), false);
  assert.equal(isRefreshDue(event(over, 7 * 24), { now }), true);
  assert.equal(isRefreshDue(event(over, 24), { now, playedLately: true }), true);
  assert.equal(isRefreshDue({ startggId: 1, state: 'active', ...over }, { now }), true);
});

test('Challonge: its own pace while played, once a week when over or awaiting review', () => {
  const bracket = (state, dates, hours) => ({ challongeId: 1, state, ...dates, challongeSyncedAt: ago(hours) });
  assert.equal(isRefreshDue(bracket('underway', running, 12), { now, challongeHours: 24 }), false);
  assert.equal(isRefreshDue(bracket('underway', running, 12), { now, challongeHours: 6 }), true);
  assert.equal(isRefreshDue(bracket('underway', over, 48), { now, challongeHours: 24 }), false);
  assert.equal(isRefreshDue(bracket('awaiting_review', running, 48), { now, challongeHours: 24, playedLately: true }), false);
  assert.equal(isRefreshDue(bracket('awaiting_review', running, 7 * 24), { now, challongeHours: 24 }), true);
  assert.equal(isRefreshDue(bracket('underway', over, 7 * 24), { now, challongeHours: 240 }), false);
  assert.equal(isRefreshDue({ challongeId: 1, state: 'underway', ...running }, { now }), true);
});

test('played lately: the tournaments of the races started in the last week', async () => {
  let asked;
  const Race = { distinct: async (field, query) => { asked = [field, query]; return ['t2']; } };
  assert.deepEqual(await playedLatelyIds([{ _id: 't1' }, { _id: 't2' }], Race, now), new Set(['t2']));
  assert.deepEqual(asked, ['tournamentId', { tournamentId: { $in: ['t1', 't2'] }, startedAt: { $gte: ago(7 * 24) } }]);
});
