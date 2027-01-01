const test = require('node:test');
const assert = require('node:assert/strict');
const { projectOf, gameProjects, versionOf, releasesForGame, latestRelease, latestReleases, feedSignature, READERS } = require('../services/project-releases');

const release = (tag, publishedAt, extra = {}) => ({ tag, publishedAt, url: `https://example.org/${tag}`, ...extra });

test('a link leads to its project, whatever page of it', () => {
  assert.equal(projectOf('https://github.com/Someone/MoonDiver/releases/latest').key, 'github.com/someone/moondiver');
  assert.equal(projectOf('https://gitlab.com/group/sub/moon-diver/-/releases').key, 'gitlab.com/group/sub/moon-diver');
  assert.equal(projectOf('https://gamebanana.com/mods/123').key, 'gamebanana.com/mods/123');
  assert.equal(projectOf('https://www.nexusmods.com/moondiver/mods/45?tab=files').key, 'nexusmods.com/moondiver/mods/45');
  assert.equal(projectOf('https://github.com/ArchipelagoMW/Archipelago/releases'), null);
  assert.equal(projectOf('https://example.org/moon-diver'), null);
});

test('a game follows its own sites, not the trackers nor the dead links', () => {
  const projects = gameProjects({ resources: {
    officialSite: { url: 'https://github.com/a/moon' },
    sites: [{ url: 'https://github.com/A/Moon/releases' }, { url: 'https://github.com/b/old', isObsolete: true }],
    trackers: [{ url: 'https://github.com/c/tracker' }]
  } });
  assert.deepEqual(projects.map(p => p.key), ['github.com/a/moon']);
});

test('versions are read from tags of every shape, with the game they belong to', () => {
  const read = text => { const v = versionOf(text); return v && [v.label, v.parts.join('.'), v.stream]; };
  assert.deepEqual(read('v4.0.1'), ['v4.0.1', '4.0.1', '']);
  assert.deepEqual(read('moon2-v3.1.5'), ['v3.1.5', '3.1.5', 'moon2']);
  assert.deepEqual(read('release/v1.6'), ['v1.6', '1.6.0', '']);
  assert.deepEqual(read('0.5.3-Beta'), ['0.5.3-Beta', '0.5.3', '']);
  assert.deepEqual(read('v0.4.0-alpha5'), ['v0.4.0-alpha5', '0.4.0', '']);
  assert.deepEqual(read('v0.4.0-rc.2-hotfix1'), ['v0.4.0-rc.2-hotfix1', '0.4.0', '']);
  // What separates the version from the rest of the title is not part of it
  assert.deepEqual(read('v0.6.0 beta (Windows)'), ['v0.6.0 beta', '0.6.0', '']);
  assert.deepEqual(read('0.1.0-alpha - First Release'), ['0.1.0-alpha', '0.1.0', '']);
  assert.deepEqual(read('v2'), ['v2', '2.0.0', '']);
  assert.equal(versionOf('Nightly-1a7419'), null);
  assert.equal(versionOf('first-release'), null);
});

test('the latest release is the last stable one, a pre-release only when there is no other', () => {
  const list = [release('v1.1.0-beta', '2030-03-01'), release('v1.0.0', '2030-02-01'), release('v0.9.0', '2030-01-01')];
  assert.equal(latestRelease(list).tag, 'v1.0.0');
  assert.equal(latestRelease([release('v0.2.0', '2030-01-01', { prerelease: true })]).tag, 'v0.2.0');
  assert.equal(latestRelease([release('experimental', '2030-01-01')]), null);
});

test('a repository of several games only answers with the releases that name the game', () => {
  const moon = { id: 'moon2', name: 'Moon Diver 2' };
  const fork = { key: 'github.com/a/archipelago', name: 'a/Archipelago', games: ['moon2', 'sun'], releases: [release('moon2-v1.2', '2030-01-01'), release('sun-v3.0', '2030-02-01')] };
  assert.deepEqual(releasesForGame(fork, moon).map(r => r.tag), ['moon2-v1.2']);
  // Nothing says which game a bare version is for
  assert.deepEqual(releasesForGame({ ...fork, releases: [release('v1.2', '2030-01-01')] }, moon), []);
  // A randomizer made for several games has one version for all
  const shared = { key: 'github.com/a/moon-randomizer', name: 'a/moon-randomizer', games: ['moon1', 'moon2'], releases: [release('1.4', '2030-01-01')] };
  assert.deepEqual(latestReleases(moon, [shared, fork]).map(r => [r.project, r.version]), [['a/moon-randomizer', '1.4'], ['a/Archipelago', 'v1.2']]);
});

test('the feed signature changes with a new or an edited release', () => {
  const entry = (tag, updated) => `<entry><id>tag:github.com,2008:Repository/1/${tag}</id><updated>${updated}</updated></entry>`;
  const before = feedSignature(entry('v1', '2030-01-01'));
  assert.equal(before, feedSignature(entry('v1', '2030-01-01')));
  assert.notEqual(before, feedSignature(entry('v2', '2030-02-01') + entry('v1', '2030-01-01')));
  assert.notEqual(before, feedSignature(entry('v1', '2030-01-02')));
});

test('GitHub releases carry their publication date, and stop when the quota is spent', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify([
    { tag_name: 'v1.0', name: 'Moon', published_at: '2030-01-05T00:00:00Z', created_at: '2030-01-01T00:00:00Z', html_url: 'https://github.com/new/Moon/releases/tag/v1.0', body: 'x'.repeat(5000) },
    { tag_name: 'v1.1', draft: true, published_at: null, html_url: 'https://github.com/new/Moon/releases/tag/v1.1' }
  ]), { headers: { 'x-ratelimit-remaining': '2' } }));
  const api = { remaining: Infinity };
  const read = await READERS.github({ key: 'github.com/old/moon', name: 'old/Moon' }, api, null);
  assert.equal(read.name, 'new/Moon');
  assert.deepEqual(read.releases.map(r => [r.tag, r.publishedAt, r.notes.length]), [['v1.0', '2030-01-05T00:00:00Z', 3000]]);
  await assert.rejects(READERS.github({ key: 'github.com/old/moon', name: 'old/Moon' }, api, null), { code: 'QUOTA' });
});

test('GameBanana is asked again when it answers an empty page', async t => {
  const answers = ['', JSON.stringify({ _sName: 'Moon Mod', _sVersion: '1.5', _tsDateAdded: 1890000000, _tsDateUpdated: 1900000000 }), JSON.stringify({ _aRecords: [] })];
  t.mock.method(globalThis, 'fetch', async () => new Response(answers.shift()));
  const read = await READERS.gamebanana({ key: 'gamebanana.com/mods/1', name: '1' });
  assert.equal(read.name, 'Moon Mod');
  assert.deepEqual(read.releases.map(r => r.tag), ['1.5']);
});

test('the text of a mod is kept without its tags', async t => {
  const answers = [
    { _sName: 'Moon Mod', _sVersion: '1.5', _tsDateAdded: 1890000000, _sText: '<p>Moon &amp; <b class="x">Sun</b></p>&lt;Star&gt;' },
    { _aRecords: [{ _sVersion: '1.5', _sName: 'Update', _tsDateAdded: 1900000000, _sText: 'One<br>Two', _aChangeLog: [{ cat: 'Addition', text: 'Three' }] }] }
  ];
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify(answers.shift())));
  const read = await READERS.gamebanana({ key: 'gamebanana.com/mods/1', name: '1' });
  assert.equal(read.description, 'Moon & Sun\n<Star>');
  assert.deepEqual(read.releases.map(r => [r.tag, r.notes]), [['1.5', 'One\nTwo\n- Addition: Three']]);
});
