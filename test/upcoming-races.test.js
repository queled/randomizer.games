const test = require('node:test');
const assert = require('node:assert');
const { upcomingRaces } = require('../helpers/upcoming-races');

const now = Date.parse('2030-05-10T12:00:00Z');
const stream = slug => ({ language: 'English', url: `https://twitch.tv/${slug}`, sourceUrl: `https://twitch.tv/${slug}` });

test('a channel SpeedGaming announces joins the race the schedule lists, once', () => {
  const tournament = {
    midosHouse: { schedule: [{ startggSetId: '1', startAt: new Date('2030-05-10T18:00:00Z'), entrants: ['Alpha', 'Beta'], restreams: [stream('frenchchannel')] }] },
    speedgamingSchedule: [{ startggSetId: '1', startAt: new Date('2030-05-10T18:00:00Z'), entrants: ['Alpha', 'Beta'], restreams: [stream('speedgaming'), stream('FrenchChannel')] }]
  };
  const [race, ...rest] = upcomingRaces(tournament, now);
  assert.strictEqual(rest.length, 0);
  assert.deepStrictEqual(race.restreams.map(s => s.url), ['https://twitch.tv/frenchchannel', 'https://twitch.tv/speedgaming']);
  assert.strictEqual(tournament.midosHouse.schedule[0].restreams.length, 1);
});

test('a match the schedule does not list is added, by players when it has no set', () => {
  const tournament = {
    midosHouse: { schedule: [{ startAt: new Date('2030-05-11T18:00:00Z'), entrants: ['Gamma', 'Delta'], restreams: [] }] },
    speedgamingSchedule: [
      { startAt: new Date('2030-05-11T18:30:00Z'), entrants: ['delta', 'Gamma'], restreams: [stream('speedgaming2')] },
      { startAt: new Date('2030-05-10T20:00:00Z'), entrants: ['Alpha', 'Beta'], restreams: [stream('speedgaming')] },
      { startAt: new Date('2030-05-09T20:00:00Z'), entrants: ['Old', 'Match'], restreams: [stream('speedgaming')] }
    ]
  };
  const races = upcomingRaces(tournament, now);
  assert.deepStrictEqual(races.map(r => r.entrants[0]), ['Alpha', 'Gamma']);
  assert.strictEqual(races[1].restreams[0].url, 'https://twitch.tv/speedgaming2');
});
