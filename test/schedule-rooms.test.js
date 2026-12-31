const test = require('node:test');
const assert = require('node:assert/strict');
const { planRoomLinks } = require('../helpers/schedule-rooms');

const name = url => url.split('/').pop();
const listed = (startggSetId, room) => ({ startggSetId, roomUrl: room ? `https://racetime.gg/category/${room}` : null });
const race = (room, fields = {}) => ({ url: `/category/${room}`, status: 'finished', ...fields });
const fromSite = (room, startggSetId, fields = {}) => race(room, { tournamentId: 't1', startggSetId, matchConfidence: 900, ...fields });
const match = (startggSetId, rooms = [], displayScore = null) => ({
  startggSetId, displayScore, state: displayScore ? 3 : 2, raceUrl: rooms[0] && `/category/${rooms[0]}`, raceUrls: rooms.map(room => `/category/${room}`)
});

function plan(races, stored, matches) {
  const { pending, moved, replaced } = planRoomLinks({ races, stored, matches, tournamentId: 't1' });
  return {
    pending: pending.map(r => `${r.startggSetId}:${name(r.roomUrl)}`),
    moved: moved.map(r => name(r.url)),
    replaced: replaced.map(r => name(r.url))
  };
}
const NOTHING = { pending: [], moved: [], replaced: [] };

test('a listed room is linked to its set, once', () => {
  assert.deepEqual(plan([listed('1', 'aaa')], [race('aaa')], [match('1')]), { ...NOTHING, pending: ['1:aaa'] });
  assert.deepEqual(plan([listed('1', 'aaa')], [race('aaa', { tournamentId: 't1' })], [match('1')]), { ...NOTHING, pending: ['1:aaa'] });
  assert.deepEqual(plan([listed('1', 'aaa')], [fromSite('aaa', '1')], [match('1', ['aaa'])]), NOTHING);
});

test('nothing to link: room not open or not in the base, taken elsewhere, unknown set', () => {
  assert.deepEqual(plan([listed('1', null)], [], [match('1')]), NOTHING);
  assert.deepEqual(plan([listed('1', 'aaa')], [], [match('1')]), NOTHING);
  assert.deepEqual(plan([listed('1', 'aaa')], [race('aaa', { tournamentId: 't2' })], [match('1')]), NOTHING);
  assert.deepEqual(plan([listed('1', 'aaa')], [race('aaa', { tournamentId: 't1', matchId: 'm1' })], [match('1')]), NOTHING);
  assert.deepEqual(plan([listed('1', 'aaa'), listed(null, 'bbb')], [race('aaa'), race('bbb')], [match('2'), match(null)]), NOTHING);
});

test('a room the auto-link put on another match moves, one linked by hand stays', () => {
  const matches = [match('1'), match('2', ['aaa'])];
  assert.deepEqual(plan([listed('1', 'aaa')], [fromSite('aaa', '2', { matchConfidence: 450 })], matches), { ...NOTHING, pending: ['1:aaa'], moved: ['aaa'] });
  assert.deepEqual(plan([listed('1', 'aaa')], [fromSite('aaa', '2', { matchConfidence: 999 })], matches), NOTHING);
});

test('played again after a cancelled room: the new one replaces it, the set over or not', () => {
  const old = fromSite('old', '1', { status: 'cancelled' });
  for (const score of [null, 'Aaa 1 - Bbb 0', 'Aaa 2 - Bbb 1']) {
    assert.deepEqual(plan([listed('1', 'new')], [old, race('new')], [match('1', ['old'], score)]), { ...NOTHING, pending: ['1:new'], replaced: ['old'] });
  }
  // The new room was already linked beside it (a place left in a series)
  assert.deepEqual(plan([listed('1', 'new')], [old, fromSite('new', '1')], [match('1', ['old', 'new'], 'Aaa 2 - Bbb 0')]), { ...NOTHING, replaced: ['old'] });
});

test('a cancelled room stays while the site lists it, or gives no other one', () => {
  const old = fromSite('old', '1', { status: 'cancelled' });
  const matches = [match('1', ['old'], 'Aaa 1 - Bbb 0'), match('2')];
  assert.deepEqual(plan([listed('1', 'old')], [old], matches), NOTHING);
  assert.deepEqual(plan([listed('1', 'old'), listed('1', 'new')], [old, race('new')], matches), { ...NOTHING, pending: ['1:new'] });
  assert.deepEqual(plan([listed('1', null)], [old], matches), NOTHING);
  assert.deepEqual(plan([listed('1', 'new')], [old], matches), NOTHING);
  assert.deepEqual(plan([listed('2', 'new')], [old, race('new')], matches), { ...NOTHING, pending: ['2:new'] });
});

test('result set aside: the finished room leaves a set over that holds more rooms than games', () => {
  const old = fromSite('old', '1');
  const single = score => plan([listed('1', 'new')], [old, race('new')], [match('1', ['old'], score)]);
  assert.deepEqual(single('Aaa 1 - Bbb 0'), { ...NOTHING, pending: ['1:new'], replaced: ['old'] });
  assert.deepEqual(single('Aaa W - Bbb L'), { ...NOTHING, pending: ['1:new'], replaced: ['old'] });
  // Not over yet, or a place left for both
  assert.deepEqual(single(null), { ...NOTHING, pending: ['1:new'] });
  assert.deepEqual(single('Aaa 2 - Bbb 0'), { ...NOTHING, pending: ['1:new'] });
  // In a series: first game played again
  assert.deepEqual(
    plan([listed('1', 'new'), listed('1', 'two')], [old, race('new'), fromSite('two', '1')], [match('1', ['old', 'two'], 'Aaa 2 - Bbb 0')]),
    { ...NOTHING, pending: ['1:new'], replaced: ['old'] }
  );
});

test('a race the site no longer lists stays when the series counts it', () => {
  const series = (score, info = '') => plan(
    [listed('1', 'one'), listed('1', 'two')],
    [fromSite('one', '1'), fromSite('two', '1'), fromSite('three', '1', { info })],
    [match('1', ['one', 'two', 'three'], score)]
  );
  assert.deepEqual(series('Aaa 0 - Bbb 3'), NOTHING);
  assert.deepEqual(series('Aaa 0 - Bbb 1', 'Round 1 - Aaa vs Bbb, game 3'), NOTHING);
  assert.deepEqual(series('Aaa 0 - Bbb 2'), { ...NOTHING, replaced: ['three'] });
});

test('two finished rooms no longer listed, one too many: no way to tell which', () => {
  const stored = [fromSite('one', '1'), fromSite('two', '1'), race('new')];
  assert.deepEqual(plan([listed('1', 'new')], stored, [match('1', ['one', 'two'], 'Aaa 2 - Bbb 0')]), { ...NOTHING, pending: ['1:new'] });
});

test('only links made from the site follow it: not those made by hand or by the auto-link', () => {
  for (const matchConfidence of [999, 450]) {
    const old = fromSite('old', '1', { status: 'cancelled', matchConfidence });
    assert.deepEqual(plan([listed('1', 'new')], [old, race('new')], [match('1', ['old'])]), { ...NOTHING, pending: ['1:new'] });
  }
});
