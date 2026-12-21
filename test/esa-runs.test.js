const test = require('node:test');
const assert = require('node:assert/strict');
const { eventOf, eventTag, scheduleRuns, parseUploadTitle, findUpload } = require('../scripts/sync-esa-runs');
const { parseCell, parseNames } = require('../services/horaro');

test('cells and runners of a Horaro row', () => {
  assert.deepEqual(parseCell('[Quest of Lumen](https://www.youtube.com/watch?v=abcdefghijk)'), { text: 'Quest of Lumen', url: 'https://www.youtube.com/watch?v=abcdefghijk' });
  assert.deepEqual(parseCell('Quest of Lumen'), { text: 'Quest of Lumen', url: null });
  assert.deepEqual(parseNames('[Runner A](https://twitch.tv/a), Runner B vs. [Runner C](https://twitch.tv/c)'), ['Runner A', 'Runner B', 'Runner C']);
});

test('marathon of a schedule: both streams share it', () => {
  assert.deepEqual(eventOf({ slug: '2030-summer1', name: '2030 - Summer (Stream One)' }), { short: 'ESASummer30', name: 'ESA Summer 2030' });
  assert.deepEqual(eventOf({ slug: '2030-summer2', name: '2030 - Summer (Stream Two)' }), { short: 'ESASummer30', name: 'ESA Summer 2030' });
  assert.deepEqual(eventOf({ slug: '2019-one', name: '2019 (Stream One)' }), { short: 'ESASummer19', name: 'ESA Summer 2019' });
  assert.deepEqual(eventOf({ slug: '2031-winter1', name: '2031 - Winter (Stream One)' }), { short: 'ESAWinter31', name: 'ESA Winter 2031' });
  assert.equal(eventOf({ slug: 'dhw19', name: '2019 Dreamhack Winter' }).name, 'ESA DreamHack Winter 2019');
  assert.equal(eventOf({ slug: 'unknown30', name: '2030 Charity' }).name, 'ESA 2030 Charity');
  assert.ok(eventTag({ slug: '2030-summer2' }).test('Quest of Lumen [Any%] by Runner A - #ESASummer30'));
  assert.equal(eventTag({ slug: 'unknown30', name: '2030 Charity' }), null);
});

test('randomizer runs of a schedule, known by game and category', () => {
  const schedule = {
    slug: '2030-summer1',
    name: '2030 - Summer (Stream One)',
    columns: ['Game', 'Player(s)', 'Platform', 'Category', 'hidden:ID'],
    items: [
      { scheduled_t: 1900000000, length_t: 3600, data: ['[Quest of Lumen](https://www.youtube.com/watch?v=abcdefghijk)', 'Runner A', 'PC', 'Randomizer (Any%)', 'x1'] },
      { scheduled_t: 1900003600, length_t: 1800, data: ['Star Hopper 2', 'Runner B', 'PC', 'Any%', 'x2'] },
      { scheduled_t: 1900005400, length_t: 3600, data: ['Quest of Lumen', 'Runner C vs. Runner D', 'PC', 'Randomizer (Any%)', 'x3'] }
    ]
  };
  const runs = scheduleRuns(schedule);
  assert.equal(runs.length, 2);
  assert.equal(runs[0].externalId, '2030-summer1/questoflumen/randomizerany');
  assert.equal(runs[0].link, 'https://www.youtube.com/watch?v=abcdefghijk');
  assert.equal(runs[0].event.name, 'ESA Summer 2030');
  assert.equal(runs[1].externalId, '2030-summer1/questoflumen/randomizerany#2');
  assert.deepEqual(runs[1].runners, ['Runner C', 'Runner D']);
});

test('upload of a run: its game, then its category', () => {
  assert.deepEqual(parseUploadTitle('#ESAMovember Speedruns - Quest of Lumen Randomizer [Any%] by Runner A'), { game: 'Quest of Lumen Randomizer', category: 'Any%' });
  assert.equal(parseUploadTitle('🔴 ESA Summer 2030 in aid of a charity'), null);
  const uploads = [
    'Quest of Lumen [Randomizer (Any%)] by Runner A - #ESASummer30',
    'Quest of Lumen [Randomizer (100%)] by Runner B - #ESASummer30',
    'Star Hopper 2 [Archipelago Randomizer] by Runner C - #ESASummer30'
  ].map((title, i) => ({ id: `v${i}`, title, parsed: parseUploadTitle(title) }));
  assert.equal(findUpload({ name: 'Quest of Lumen', category: 'Randomizer (100%)' }, uploads).id, 'v1');
  // "Randomizer" in the name of the schedule only
  assert.equal(findUpload({ name: 'Star Hopper 2 Randomizer', category: 'Any%' }, uploads).id, 'v2');
  // Two uploads of the game, neither of the category: unsure
  assert.equal(findUpload({ name: 'Quest of Lumen', category: 'Glitchless' }, uploads), null);
  assert.equal(findUpload({ name: 'Unknown Game', category: 'Any%' }, uploads), null);
});
