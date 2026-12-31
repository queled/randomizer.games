const test = require('node:test');
const assert = require('node:assert/strict');
const { historySignals, staleTexts, crowdedYears, compareCandidates } = require('../helpers/history-signals');
const { styleProblems } = require('../scripts/check-histories');
const { remainingUpdates, updateDossier } = require('../scripts/history-candidates');

const text = (fr, en = fr) => ({ fr, en });
const event = (date, title = 'Débuts', body = 'Première version.') => ({ date, title: text(title), text: text(body) });
const SITE = 'https://github.com/someone/moon';
const game = { id: 'moon', name: 'Moon Diver', resources: { sites: [{ url: SITE, name: 'Moon' }] } };
const history = { intro: text('Moon Diver a son randomizer.'), events: [event('2029')], sources: [{ label: 'GitHub', url: SITE }] };
const review = { reviewed: '2030-01-10T00:00:00Z' };
const project = releases => ({ key: 'github.com/someone/moon', host: 'github', name: 'someone/moon', games: ['moon'], releases });
const release = (tag, publishedAt, extra = {}) => ({ tag, publishedAt, url: SITE, ...extra });
const now = new Date('2030-02-01');
const types = options => historySignals({ game, history, review, now, ...options }).map(s => s.type);

test('a new major version calls for a review, a minor one or a fix does not', () => {
  const old = release('v1.3.3', '2029-12-01');
  assert.deepEqual(types({ projects: [project([release('v2.0.0', '2030-01-20'), old])] }), ['major-version']);
  assert.deepEqual(types({ projects: [project([release('v1.4.0', '2030-01-20'), old])] }), []);
  assert.deepEqual(types({ projects: [project([release('v2.0.0-beta', '2030-01-20'), old])] }), []);
  // Released before the review: the history had the chance to tell it
  assert.deepEqual(types({ projects: [project([release('v2.0.0', '2030-01-05'), old])] }), []);
  // Dated tags: a new year is no major version
  assert.deepEqual(types({ projects: [project([release('2030.1.20', '2030-01-20'), release('2029.12.1', '2029-12-01')])] }), []);
});

test('versions of two games in one repository are not compared', () => {
  const releases = [release('moon-v1.1', '2030-01-20'), release('moon-v1.0', '2029-12-01'), release('sun-v3.0', '2030-01-21')];
  assert.deepEqual(types({ projects: [{ ...project(releases), games: ['moon', 'sun'] }] }), []);
});

test('minor versions wait until the history is old enough', () => {
  const releases = [release('v1.4.0', '2030-01-20', { notes: 'x'.repeat(2000) }), release('v1.3.0', '2029-12-01')];
  assert.deepEqual(types({ projects: [project(releases)], now: new Date('2030-03-01') }), []);
  assert.deepEqual(types({ projects: [project(releases)], now: new Date('2030-05-01') }), ['minor-versions']);
});

test('a randomizer the history does not cite is reported once', () => {
  const other = 'https://gamebanana.com/mods/99';
  const withLink = { ...game, resources: { sites: [...game.resources.sites, { url: other, name: 'Other' }] } };
  assert.deepEqual(types({ game: withLink }), ['uncited-randomizer']);
  assert.deepEqual(types({ game: { ...withLink, randomizer: { updatedDate: '2030-01-15' } } }), ['new-randomizer']);
  assert.deepEqual(types({ game: withLink, review: { ...review, links: ['gamebanana.com/mods/99'] } }), []);
  // A deleted repository has nothing left to tell
  const gone = { key: 'github.com/someone/gone', host: 'github', name: 'someone/gone', games: ['moon'], releases: [], error: 'github.com : HTTP 404' };
  assert.deepEqual(types({ game: { ...game, resources: { sites: [...game.resources.sites, { url: 'https://github.com/someone/gone' }] } }, projects: [gone] }), []);
  // A download or a chat gives nothing to write
  assert.deepEqual(types({ game: { ...game, resources: { sites: [...game.resources.sites, { url: 'https://discord.gg/abc' }] } } }), []);
});

test('a first tournament calls for a review once it has started', () => {
  const firstTournament = { name: 'Moon Cup', startDate: '2030-01-25' };
  assert.deepEqual(types({ firstTournament }), ['first-tournament']);
  assert.deepEqual(types({ firstTournament: { ...firstTournament, startDate: '2030-03-01' } }), []);
  assert.deepEqual(types({ firstTournament: { ...firstTournament, startDate: '2029-06-01' } }), []);
});

test('texts that go stale and crowded years are found', () => {
  const stale = { ...history, events: [event('2029', 'Dernière version', 'La version 1.2 sort le 3 mai 2029 ; c\'est la plus récente au 4 juin 2029.')] };
  assert.ok(staleTexts(stale).length);
  assert.deepEqual(staleTexts(history), []);
  assert.deepEqual(staleTexts({ ...history, events: [event('2029', 'Version 1.0', 'La version 1.0 sort le 3 mai 2029.')] }), []);
  const month = name => text(`${name} 2029`);
  const crowded = { ...history, events: [event(month('Mai')), event(month('Juin')), event('2029')] };
  assert.deepEqual(crowdedYears(crowded), [{ year: '2029', count: 3, max: 2 }]);
  assert.deepEqual(crowdedYears(history), []);
});

test('the strongest signal comes first, then the oldest review', () => {
  const candidate = (id, score, reviewed) => ({ id, reviewed, signals: [{ score }] });
  const list = [candidate('a', 20, '2030-01-01'), candidate('b', 100, '2030-01-05'), candidate('c', 20, '2029-01-01')];
  assert.deepEqual(list.sort(compareCandidates).map(c => c.id), ['b', 'c', 'a']);
});

test('check-histories refuses an update that piles events up', () => {
  assert.deepEqual(styleProblems(history), []);
  assert.deepEqual(styleProblems({ ...history, events: [event('2028'), event('2029')] }, history), []);
  assert.equal(styleProblems({ ...history, events: [event('2027'), event('2028'), event('2029')] }, history).length, 1);
});

test('a history reviewed since the dossiers were written is no longer to do', () => {
  const dossiers = { generatedAt: '2030-01-10T06:30:00.000Z', updates: [{ id: 'moon' }, { id: 'Sun' }, { id: 'star' }] };
  const reviews = { moon: { reviewed: '2030-01-10T06:30:00.000Z' }, sun: { reviewed: '2029-12-01T00:00:00Z' } };
  assert.deepEqual(remainingUpdates(dossiers, reviews).map(u => u.id), ['Sun', 'star']);
});

test('a dossier lists the releases beyond the first ones, so a first release can be found', async () => {
  const release = i => ({ tag: `moon-v${i}.0`, title: `Moon ${i}.0`, publishedAt: new Date(Date.UTC(2029, 0, 1) + i * 86400000) });
  const project = count => ({ host: 'gitlab', key: 'gitlab.com/a/b', name: 'a/b', releases: Array.from({ length: count }, (_, i) => release(count - i)) });
  const dossier = async count => (await updateDossier({
    game: { id: 'moon', name: 'Moon' }, reviewed: '2029-01-01', signals: [], projects: [project(count)]
  })).projects[0];
  const long = await dossier(25);
  assert.equal(long.releases.length, 20);
  assert.equal(long.olderReleases.length, 5);
  assert.equal(long.olderReleases.at(-1), '2029-01-02 | moon-v1.0 | Moon 1.0');
  assert.equal(long.incomplete, undefined);
  assert.equal((await dossier(3)).olderReleases, undefined);
  assert.equal((await dossier(100)).incomplete, true);
});
