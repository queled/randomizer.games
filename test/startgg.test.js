const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const StartGGAPI = require('../services/startgg');

const DAY_MS = 24 * 60 * 60 * 1000;
const entry = (id, name) => ({ entrantId: id, placement: 49, participants: [{ gamerTag: name }] });

test('running event with no set played yet: no rank, not start.gg\'s shared placement', () => {
  const event = {
    startDate: new Date(Date.now() - DAY_MS),
    endDate: new Date(Date.now() + 30 * DAY_MS),
    state: 'ACTIVE',
    standings: [entry('1', 'Alpha'), entry('2', 'Beta')],
    sets: [{ phase: { name: 'Groups' }, round: 1, winnerId: null, entrants: [{ id: '1' }, { id: '2' }] }]
  };
  assert.deepEqual(StartGGAPI.buildParticipants(event).map(p => p.finalRank), [null, null]);
});

test('finished event keeps start.gg\'s placements', () => {
  const event = {
    startDate: new Date(Date.now() - 60 * DAY_MS),
    endDate: new Date(Date.now() - 30 * DAY_MS),
    state: 'COMPLETED',
    standings: [{ ...entry('1', 'Alpha'), placement: 1 }, { ...entry('2', 'Beta'), placement: 2 }],
    sets: []
  };
  assert.deepEqual(StartGGAPI.buildParticipants(event).map(p => p.finalRank), [1, 2]);
});

const api = new StartGGAPI();

const entrant = (id, name, tags = [name]) => ({ id, name, participants: tags.map(gamerTag => ({ gamerTag, user: { id: `u-${gamerTag}` } })) });
const set = (phaseId, phaseName, a, b, winnerId) => ({
  id: `${phaseId}-${a}-${b}`, round: 1, state: 3, winnerId, displayScore: null,
  phaseGroup: { id: `g${phaseId}`, displayIdentifier: '1', phase: { id: phaseId, name: phaseName } },
  slots: [{ entrant: { id: a } }, { entrant: { id: b } }]
});

// Swiss, then Gold for the two best and Silver for the two others: start.gg puts the later
// phase (Silver) on top of Gold
function swissThenParallel(goldName, silverName) {
  return {
    id: 1, name: 'Main', state: 'COMPLETED',
    phases: [
      { id: 10, name: 'Swiss', phaseOrder: 1 },
      { id: 20, name: goldName, phaseOrder: 2 },
      { id: 30, name: silverName, phaseOrder: 3 }
    ],
    sets: { nodes: [
      set(10, 'Swiss', 'a', 'c', 'a'), set(10, 'Swiss', 'b', 'd', 'b'),
      set(10, 'Swiss', 'a', 'd', 'a'), set(10, 'Swiss', 'b', 'c', 'b'),
      set(20, goldName, 'a', 'b', 'a'),
      set(30, silverName, 'c', 'd', 'c')
    ] },
    standings: { nodes: [
      { placement: 1, entrant: entrant('c', 'Cleo') },
      { placement: 2, entrant: entrant('d', 'Dorian') },
      { placement: 3, entrant: entrant('a', 'Ada') },
      { placement: 4, entrant: entrant('b', 'Bram') }
    ] }
  };
}

test('parallel brackets: Gold ranks above Silver whatever their phase order', () => {
  const { standings } = api.formatEvent(swissThenParallel('Gold Bracket', 'Silver Bracket'));
  assert.deepEqual(standings.map(s => [s.entrantName, s.placement]), [['Ada', 1], ['Bram', 2], ['Cleo', 3], ['Dorian', 4]]);
});

test('parallel brackets without telling names: the one whose players won more in the Swiss comes first', () => {
  const { standings } = api.formatEvent(swissThenParallel('Bracket One', 'Bracket Two'));
  assert.deepEqual(standings.map(s => s.entrantName), ['Ada', 'Bram', 'Cleo', 'Dorian']);
});

test('parallel brackets of unclear order keep start.gg\'s placements', () => {
  const event = swissThenParallel('Bracket One', 'Bracket Two');
  // Everyone won once in the Swiss: same strength, no telling names
  event.sets.nodes = event.sets.nodes.filter(s => !(s.slots[0].entrant.id === 'a' && s.slots[1].entrant.id === 'd'))
    .filter(s => !(s.slots[0].entrant.id === 'b' && s.slots[1].entrant.id === 'c'));
  event.sets.nodes.push(set(10, 'Swiss', 'c', 'b', 'c'), set(10, 'Swiss', 'd', 'a', 'd'));
  const { standings } = api.formatEvent(event);
  assert.deepEqual(standings.map(s => [s.entrantName, s.placement]), [['Cleo', 1], ['Dorian', 2], ['Ada', 3], ['Bram', 4]]);
});

test('team events: the players of a team are on each of its sets, solo entrants are left as they are', () => {
  const formatted = api.formatEvent({
    id: 2, name: 'Co-op', state: 'COMPLETED', phases: [],
    standings: { nodes: [
      { placement: 1, entrant: entrant('t1', 'Team Lantern', ['Ada', 'Bram']) },
      { placement: 2, entrant: entrant('s1', 'Cleo') }
    ] },
    sets: { nodes: [set(10, 'Bracket', 't1', 's1', 't1')] }
  });
  assert.deepEqual(formatted.sets[0].entrants.map(e => e.members), [['Ada', 'Bram'], undefined]);
  assert.deepEqual(StartGGAPI.buildParticipants(formatted).map(p => [p.name, p.team || null, p.finalRank]),
    [['Ada', 'Team Lantern', 1], ['Bram', 'Team Lantern', 1], ['Cleo', null, 2]]);
});

test('dates: start.gg seconds become dates, the tournament end goes to each event', () => {
  const formatted = api.formatTournament({
    id: 3, name: 'Echo Cup', slug: 'tournament/echo-cup', startAt: 1767225600, endAt: 1767830400,
    events: [{ id: 4, name: 'Main', startAt: 1767312000 }]
  });
  assert.equal(formatted.startDate.toISOString(), '2026-01-01T00:00:00.000Z');
  assert.equal(formatted.events[0].startDate.toISOString(), '2026-01-02T00:00:00.000Z');
  assert.equal(formatted.events[0].endDate.toISOString(), '2026-01-08T00:00:00.000Z');
  assert.equal(formatted.sourceUrl, 'https://start.gg/tournament/echo-cup');
});

test('event name: added to the tournament name unless the tournament already ends with it', () => {
  assert.equal(StartGGAPI.eventTournamentName('Echo League', 'Season 7'), 'Echo League - Season 7');
  assert.equal(StartGGAPI.eventTournamentName('Echo League Season 7', 'Season 7'), 'Echo League Season 7');
  assert.equal(StartGGAPI.eventTournamentName('Echo League', null), 'Echo League');
});

test('slug from a start.gg link, events page or event page alike', () => {
  assert.equal(StartGGAPI.extractSlugFromUrl('https://www.start.gg/tournament/echo-cup/events'), 'tournament/echo-cup');
  assert.equal(StartGGAPI.extractSlugFromUrl('https://start.gg/tournament/echo-cup/event/main/brackets/1/2'), 'tournament/echo-cup');
  assert.equal(StartGGAPI.extractSlugFromUrl('https://challonge.com/echo'), null);
});

test('query: passing failures are retried, final errors are not, a long outage stops the retries', async t => {
  const http = status => Object.assign(new Error(`HTTP ${status}`), { response: { status, data: {} } });
  const timeout = () => Object.assign(new Error('timeout'), { code: 'ECONNABORTED' });
  const ok = { data: { data: { tournament: { id: 1 } } } };
  let answers = [];
  let calls = 0;
  t.mock.method(axios, 'post', async () => {
    calls++;
    const answer = answers.shift();
    if (answer instanceof Error) throw answer;
    return answer;
  });
  t.mock.method(global, 'setTimeout', fn => setImmediate(fn));
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});
  const run = list => { answers = list; calls = 0; return api.query('{ x }'); };

  assert.deepEqual(await run([timeout(), http(520), ok]), { tournament: { id: 1 } });
  assert.equal(calls, 3);

  await assert.rejects(run([http(404), ok]), /HTTP 404/);
  assert.equal(calls, 1);
  await assert.rejects(run([{ data: { errors: [{ message: 'bad query' }] } }, ok]), /bad query/);
  assert.equal(calls, 1);

  await assert.rejects(run([http(503), http(503), http(503), ok]), /HTTP 503/);
  assert.equal(calls, 3);
  await assert.rejects(run([http(503), ok]), /HTTP 503/);
  assert.equal(calls, 1, 'start.gg is known to be down: no more waiting');

  await run([ok]);
  await run([http(503), ok]);
  assert.equal(calls, 2, 'retries are back once start.gg has answered');
});
