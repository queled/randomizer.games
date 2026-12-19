const test = require('node:test');
const assert = require('node:assert/strict');
const { problems } = require('../scripts/check-histories');
const { pending } = require('../scripts/history-candidates');

const good = {
  intro: { fr: 'Moon Diver a son randomizer.', en: 'Moon Diver has its randomizer.' },
  events: [{ date: '2025', title: { fr: 'Débuts', en: 'Beginnings' }, text: { fr: 'Première version.', en: 'First release.' } }],
  sources: [{ label: 'GitHub', url: 'https://example.org/moon-diver' }]
};

test('check-histories accepts a complete bilingual history', () => {
  assert.deepEqual(problems(good), []);
  // A date may also be a text in each language
  assert.deepEqual(problems({ ...good, events: [{ ...good.events[0], date: { fr: 'Avant', en: 'Before' } }] }), []);
});

test('check-histories flags what the site would show badly', () => {
  assert.deepEqual(problems({ ...good, intro: { fr: 'Seulement en français.' } }), ['intro : français et anglais attendus']);
  assert.deepEqual(problems({ ...good, sources: [] }), ['aucune source']);
  assert.deepEqual(problems({ ...good, sources: [{ label: 'Sans URL' }, ...good.sources] }), ['source sans libellé ou sans URL']);
  assert.deepEqual(problems({ ...good, events: [{ date: '2025' }] }), ['A history needs at least one event']);
  assert.equal(problems({ ...good, sources: [{ label: 'Bad', url: 'ftp://example.org' }] }).length, 1);
});

test('history-candidates lists games without history or skip entry, oldest first', () => {
  const games = [
    { id: 'b', createdAt: '2026-02-01' },
    { id: 'a', createdAt: '2026-01-01' },
    { id: 'done', createdAt: '2025-01-01' },
    { id: 'skipped', createdAt: '2025-01-01' },
    { id: 'off', createdAt: '2025-01-01', enabled: false }
  ];
  assert.deepEqual(pending(games, new Set(['done']), new Set(['skipped'])).map(g => g.id), ['a', 'b']);
});

test('history-candidates finds the GitHub repositories of a game, the Archipelago core aside', () => {
  const { githubRepos } = require('../scripts/history-candidates');
  assert.deepEqual(githubRepos([
    { url: 'https://github.com/someone/MoonDiverAP/releases/latest' },
    { url: 'https://github.com/someone/moondiverap#installing' },
    { url: 'https://github.com/ArchipelagoMW/Archipelago/releases' },
    { url: 'https://github.com/other/tracker.git' },
    { url: 'https://discord.gg/abc' }
  ]), ['someone/MoonDiverAP', 'other/tracker']);
});

test('history-candidates finds the GitLab projects of a game, subgroups included', () => {
  const { gitlabRepos } = require('../scripts/history-candidates');
  assert.deepEqual(gitlabRepos([
    { url: 'https://gitlab.com/someone/moon-diver-apworld/-/releases' },
    { url: 'https://gitlab.com/someone/moon-diver-apworld' },
    { url: 'https://gitlab.com/group/sub/tracker.git' },
    { url: 'https://github.com/someone/other' }
  ]), ['someone/moon-diver-apworld', 'group/sub/tracker']);
});
