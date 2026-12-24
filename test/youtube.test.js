const test = require('node:test');
const assert = require('node:assert/strict');
const { videoId, channelId, broadcastAt } = require('../services/youtube');

test('video and channel ids from YouTube links', () => {
  assert.equal(videoId('https://www.youtube.com/watch?v=abcdefghijk&t=10s'), 'abcdefghijk');
  assert.equal(videoId('https://youtu.be/abcdefghijk'), 'abcdefghijk');
  assert.equal(videoId('https://www.youtube.com/live/abcdefghijk'), 'abcdefghijk');
  assert.equal(videoId('https://www.twitch.tv/videos/123'), null);
  assert.equal(channelId('https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv'), 'UCabcdefghijklmnopqrstuv');
});

test('a broadcast covering the race start links to that moment', () => {
  const video = { id: 'abcdefghijk', liveStreamingDetails: { actualStartTime: '2025-01-01T20:00:00Z', actualEndTime: '2025-01-01T23:00:00Z' } };
  assert.equal(broadcastAt(video, '2025-01-01T20:10:00Z'), 'https://www.youtube.com/watch?v=abcdefghijk&t=600s');
  // Started late, after the scheduled time
  assert.equal(broadcastAt(video, '2025-01-01T19:30:00Z'), 'https://www.youtube.com/watch?v=abcdefghijk&t=0s');
  assert.equal(broadcastAt(video, '2025-01-01T23:30:00Z'), null);
  assert.equal(broadcastAt({ id: 'abcdefghijk' }, '2025-01-01T20:10:00Z'), null);
});

const { raceIndex, matchVideo, matchScheduleUploads } = require('../helpers/youtube-restreams');

const race = (id, start, a, b) => ({ _id: id, startedAt: start, entrants: [{ userName: a }, { userName: b }], tournament: {} });
const RACES = raceIndex([
  race('r1', '2025-03-01T20:00:00Z', 'Alpha', 'Bravo'),
  race('r2', '2025-03-01T21:00:00Z', 'Alpha', 'Bravo'),
  race('r3', '2025-03-08T20:00:00Z', 'Charlie', 'Delta')
]);
const CHANNEL = { title: 'Restream Channel', handle: 'restreamchannel' };

test('an archived broadcast is the restream of every race it covers, at its start', () => {
  const video = { id: 'abcdefghijk', snippet: { title: 'Event: Final - Alpha vs Bravo' },
    liveStreamingDetails: { actualStartTime: '2025-03-01T19:50:00Z', actualEndTime: '2025-03-01T22:30:00Z' } };
  assert.deepEqual(matchVideo(video, RACES, CHANNEL).map(f => [f.race._id, f.vodUrl]), [
    ['r1', 'https://www.youtube.com/watch?v=abcdefghijk&t=600s'],
    ['r2', 'https://www.youtube.com/watch?v=abcdefghijk&t=4200s']
  ]);
});

test('an upload counts when it fits one race only, and never on a player\'s channel', () => {
  const upload = title => ({ id: 'abcdefghijk', snippet: { title, publishedAt: '2025-03-10T12:00:00Z' } });
  assert.deepEqual(matchVideo(upload('Charlie vs Delta'), RACES, CHANNEL).map(f => f.race._id), ['r3']);
  // Two games of the same players: no way to tell which
  assert.deepEqual(matchVideo({ ...upload('Alpha vs Bravo'), snippet: { title: 'Alpha vs Bravo', publishedAt: '2025-03-02T12:00:00Z' } }, RACES, CHANNEL), []);
  assert.deepEqual(matchVideo(upload('Charlie vs Delta'), RACES, { title: 'Charlie', handle: 'charlie' }), []);
});

test('uploads of a schedule go to its races in order, "Game N" to that game of the series', () => {
  const entry = (room, startAt, a, b) => ({ roomUrl: `https://racetime.gg/game/${room}`, startAt, entrants: [a, b], restreams: [{ language: 'English' }] });
  const tournament = {
    name: 'Example Rando Winter 2025 Tournament',
    matches: [{ raceUrls: ['/game/swiss'] }, { raceUrls: ['/game/g1', '/game/g2', '/game/g3'] }],
    midosHouse: { pastRestreams: [
      entry('swiss', '2025-03-01T20:00:00Z', 'Alpha', 'Bravo'),
      entry('g2', '2025-04-02T20:00:00Z', 'Alpha', 'Bravo'),
      entry('g3', '2025-04-03T20:00:00Z', 'Alpha', 'Bravo')
    ] }
  };
  const upload = (id, title, publishedAt, duration) => ({ id, snippet: { title, publishedAt }, contentDetails: { duration } });
  const found = matchScheduleUploads(tournament, [
    upload('v1', 'Alpha vs Bravo. Example 2025 Tournament', '2025-06-01T12:00:00Z', 'PT2H30M10S'),
    // The same video again
    upload('v2', 'Alpha vs Bravo. Example 2025 Tournament', '2025-06-20T12:00:00Z', 'PT2H30M12S'),
    upload('v3', 'Alpha vs Bravo. Example 2025 Tournament Game 3', '2025-07-01T12:00:00Z', 'PT2H10M'),
    upload('v4', 'Alpha vs Bravo. Example 2025 Tournament Game 2', '2025-07-01T12:00:00Z', 'PT2H40M'),
    // Another year, another tournament
    upload('v5', 'Alpha vs Bravo. Example 2024 Tournament', '2025-07-02T12:00:00Z', 'PT2H')
  ], 'English');
  assert.deepEqual(found.map(f => [f.video.id, f.roomUrl.split('/').pop()]).sort(), [['v1', 'swiss'], ['v3', 'g3'], ['v4', 'g2']]);
});

test('among games of the same players, the day or the game number of the title picks the race', () => {
  const tournament = { matches: [{ raceUrls: ['/game/one', '/game/two'] }] };
  const games = raceIndex([
    { _id: 'g1', url: '/game/one', startedAt: '2025-03-01T20:00:00Z', entrants: [{ userName: 'Alpha' }, { userName: 'Bravo' }], tournament },
    { _id: 'g2', url: '/game/two', startedAt: '2025-03-04T02:00:00Z', entrants: [{ userName: 'Alpha' }, { userName: 'Bravo' }], tournament }
  ]);
  const upload = title => ({ id: 'abcdefghijk', snippet: { title, publishedAt: '2025-03-10T12:00:00Z' } });
  assert.deepEqual(matchVideo(upload('Event: Final - Alpha vs Bravo (G2)'), games, CHANNEL).map(f => f.race._id), ['g2']);
  // Evening of the 3rd in America, the 4th in UTC
  assert.deepEqual(matchVideo(upload('Event: Final - Alpha vs Bravo (03/03/2025)'), games, CHANNEL).map(f => f.race._id), ['g2']);
  assert.deepEqual(matchVideo(upload('Event: Final - Alpha vs Bravo'), games, CHANNEL), []);
});

test('late uploads without a schedule: the bracket\'s teams, else the series of the same players', () => {
  const upload = (id, title, publishedAt) => ({ id, snippet: { title, publishedAt } });
  const race = (url, startedAt, ...names) => ({ url, startedAt, entrants: names.map(userName => ({ userName })) });
  // Teams of the bracket: a week of the regular season, then the playoffs' series
  const league = {
    name: 'Example Rando League Season 3',
    matches: [
      { raceUrls: ['/game/week'], player1: { name: 'Red Team' }, player2: { name: 'Blue Team' } },
      { raceUrls: ['/game/p1', '/game/p2'], player1: { name: 'Blue Team' }, player2: { name: 'Red Team' } }
    ]
  };
  const leagueRaces = [
    race('/game/week', '2025-03-01T20:00:00Z', 'Alpha', 'Bravo', 'Charlie', 'Delta'),
    race('/game/p1', '2025-05-01T20:00:00Z', 'Alpha', 'Echo', 'Charlie', 'Delta'),
    race('/game/p2', '2025-05-03T20:00:00Z', 'Alpha', 'Bravo', 'Foxtrot', 'Delta')
  ];
  const found = matchScheduleUploads(league, [
    upload('v1', 'Red Team vs Blue Team. Playoffs 2 Example Rando League S3', '2025-08-01T12:00:00Z'),
    upload('v2', 'Blue Team vs Red Team. Week 1 Example Rando League S3', '2025-06-01T12:00:00Z'),
    // Another season
    upload('v3', 'Red Team vs Blue Team. Playoffs 1 Example Rando League S2', '2025-08-01T12:00:00Z')
  ], null, { races: leagueRaces });
  assert.deepEqual(found.map(f => [f.video.id, f.roomUrl]).sort(), [['v1', '/game/p2'], ['v2', '/game/week']]);
  // A room already linked on the channel is not given again: the next one in order
  assert.deepEqual(matchScheduleUploads(league, [upload('v2', 'Blue Team vs Red Team. Example Rando League S3', '2025-06-01T12:00:00Z')],
    null, { races: leagueRaces, taken: new Set(['/game/week']) }).map(f => f.roomUrl), ['/game/p1']);

  // No bracket: the races of two players, those days apart one series; a name of generic words, with its year
  const main = { name: 'Main Tournament 2025' };
  const mainRaces = [
    race('/game/group', '2025-05-01T20:00:00Z', 'Alpha', 'Bravo'),
    race('/game/f1', '2025-06-20T20:00:00Z', 'Alpha', 'Bravo'),
    race('/game/f2', '2025-06-22T20:00:00Z', 'Bravo', 'Alpha')
  ];
  assert.deepEqual(matchScheduleUploads(main, [
    upload('v4', 'Alpha vs Bravo. Finals 2 Example Tournament 2025', '2026-02-01T12:00:00Z'),
    upload('v5', 'Alpha vs Bravo. Example Tournament 2025', '2026-01-01T12:00:00Z'),
    upload('v6', 'Alpha vs Bravo. Example Tournament', '2026-01-01T12:00:00Z')
  ], null, { races: mainRaces }).map(f => [f.video.id, f.roomUrl]).sort(), [['v4', '/game/f2'], ['v5', '/game/group']]);
});

test('late uploads of a Challonge bracket: the games of a match, or of a group a game a match, are one series, however far apart', () => {
  const upload = (id, title, publishedAt) => ({ id, snippet: { title, publishedAt } });
  const race = (url, startedAt, match, group) => ({ url, startedAt, match, group, entrants: [{ userName: 'Alpha' }, { userName: 'Bravo' }] });
  const main = { name: 'Main Tournament 2025' };
  const races = [
    race('/game/g1', '2025-05-01T20:00:00Z', 'm1', 1),
    race('/game/g2', '2025-05-14T20:00:00Z', 'm2', 1),
    race('/game/p1', '2025-05-18T20:00:00Z', 'm9'),
    race('/game/p2', '2025-05-30T20:00:00Z', 'm9')
  ];
  const found = matchScheduleUploads(main, [
    upload('v1', 'Alpha vs Bravo. Group A match 1 Example Tournament 2025', '2025-08-01T12:00:00Z'),
    upload('v2', 'Alpha vs Bravo. Group A Example Tournament 2025', '2025-08-02T12:00:00Z'),
    upload('v3', 'Alpha vs Bravo. Round 1 Game 1 Example Tournament 2025', '2025-08-03T12:00:00Z'),
    upload('v4', 'Alpha vs Bravo. Round 1 Game 2 Example Tournament 2025', '2025-08-04T12:00:00Z')
  ], null, { races });
  assert.deepEqual(found.map(f => [f.video.id, f.roomUrl]).sort(),
    [['v1', '/game/g1'], ['v2', '/game/g2'], ['v3', '/game/p1'], ['v4', '/game/p2']]);

  // Two series of several games in the same group
  const twice = [
    race('/game/a1', '2025-05-01T20:00:00Z', 'm1', 1),
    race('/game/a2', '2025-05-02T20:00:00Z', 'm1', 1),
    race('/game/b1', '2025-05-15T20:00:00Z', 'm2', 1),
    race('/game/b2', '2025-05-16T20:00:00Z', 'm2', 1)
  ];
  assert.deepEqual(matchScheduleUploads(main, [upload('v5', 'Alpha vs Bravo. Match 2 Example Tournament 2025', '2025-08-01T12:00:00Z')],
    null, { races: twice }).map(f => f.roomUrl), ['/game/b2']);
});

test('a late upload of another kind of event, or naming a team\'s runner', () => {
  const upload = (id, title, publishedAt) => ({ id, snippet: { title, publishedAt } });
  const race = (url, startedAt, ...names) => ({ url, startedAt, entrants: names.map(userName => ({ userName })) });
  const main = { name: 'Example Rando Main Tournament 2025' };
  const races = [race('/game/one', '2025-05-01T20:00:00Z', 'Alpha', 'Bravo')];
  assert.deepEqual(matchScheduleUploads(main, [upload('v1', 'Example Rando Crosskeys Tournament 2025: Alpha vs Bravo', '2025-08-01T12:00:00Z')], null, { races }), []);
  assert.deepEqual(matchScheduleUploads(main, [upload('v2', 'Alpha vs Bravo. SGLIVE 2025 Example Rando', '2025-08-01T12:00:00Z')], null, { races }), []);
  // SpeedGaming Live names its event by the game only
  assert.deepEqual(matchScheduleUploads({ name: '(online) Example Rando - SGL 2025' }, [upload('v2', 'Alpha vs Bravo. SGLIVE 2025 Online Example Rando Spoiler Log', '2025-08-01T12:00:00Z')],
    null, { races }).map(f => f.video.id), ['v2']);
  // Or by its description when the bracket keeps a plain title
  assert.deepEqual(matchScheduleUploads({ name: 'Example Rando Tournament 2025', description: '<p>Matcherino: https://matcherino.com/t/sglive25</p>' },
    [upload('v2', 'Alpha vs Bravo. SGLIVE 2025 Online Example Rando', '2025-08-01T12:00:00Z')], null, { races }).map(f => f.video.id), ['v2']);

  const league = {
    name: 'Example Rando League Season 3',
    matches: [{ raceUrls: ['/game/a', '/game/b'], player1: { name: 'Red Team' }, player2: { name: 'Blue Team' } }]
  };
  const leagueRaces = [race('/game/a', '2025-03-01T20:00:00Z', 'Alpha', 'Charlie'), race('/game/b', '2025-03-04T20:00:00Z', 'Bravo', 'Delta')];
  assert.deepEqual(matchScheduleUploads(league, [upload('v3', 'Example Rando League Season 3 Week 1: Red Team (@Bravo) vs. Blue Team', '2025-03-10T12:00:00Z')],
    null, { races: leagueRaces }).map(f => f.roomUrl), ['/game/b']);
});

test('the lengths of the videos and of the races tell the games apart', () => {
  const upload = (id, title, minutes) => ({ id, snippet: { title, publishedAt: '2025-08-01T12:00:00Z' }, contentDetails: { duration: `PT${minutes}M` } });
  const race = (url, day, minutes, matchId) => ({
    url, startedAt: `2025-05-${day}T20:00:00Z`, endedAt: new Date(Date.parse(`2025-05-${day}T20:00:00Z`) + minutes * 60000),
    match: matchId, group: 1, entrants: [{ userName: 'Alpha' }, { userName: 'Bravo' }]
  });
  const main = { name: 'Example Rando Tournament 2025' };
  const races = [race('/game/one', '01', 120, 'm1'), race('/game/two', '10', 80, 'm2')];
  const link = (list, of = races) => matchScheduleUploads(main, list, null, { races: of }).map(f => [f.video.id, f.roomUrl]).sort();
  const plain = 'Alpha vs Bravo. Group A Example Tournament 2025';

  // Too short for the first game: the second one
  assert.deepEqual(link([upload('v1', plain, 95)]), [['v1', '/game/two']]);
  // Shorter than both, or not the length of the game it numbers: none
  assert.deepEqual(link([upload('v1', plain, 70)]), []);
  assert.deepEqual(link([upload('v1', 'Alpha vs Bravo. Match 1 Example Tournament 2025', 95)]), []);
  // A first part is shorter than its race
  assert.deepEqual(link([upload('v1', `${plain} Part 1`, 30)]), [['v1', '/game/one']]);
  // Both games fit: none, unless another video takes one of them
  const close = [race('/game/one', '01', 100, 'm1'), race('/game/two', '10', 98, 'm2')];
  assert.deepEqual(link([upload('v1', plain, 110)], close), []);
  assert.deepEqual(link([upload('v1', plain, 110), upload('v2', 'Alpha vs Bravo Game 02 Example Tournament 2025', 112)], close),
    [['v1', '/game/one'], ['v2', '/game/two']]);
  assert.deepEqual(link([upload('v2', 'Alpha vs Bravo. [2] Example Tournament 2025', 112)], close), [['v2', '/game/two']]);
});
