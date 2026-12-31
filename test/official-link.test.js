const test = require('node:test');
const assert = require('node:assert/strict');
const { officialLink } = require('../helpers/official-link');

const summary = (url) => {
  const link = officialLink(url);
  return link && `${link.action} ${link.place}`;
};

test('the button of a game page says where it leads and what to do there', () => {
  // The front page of a site of its own
  assert.equal(summary('https://www.example.com'), 'visit example.com');
  assert.equal(summary('https://example.com/en/'), 'visit example.com');
  assert.equal(summary('https://someone.github.io/moon-randomizer/'), 'visit someone.github.io');
  // A page of it
  assert.equal(summary('https://example.com/moon/settings'), 'view example.com');
  assert.equal(summary('https://example.com/?game=moon'), 'view example.com');
  // Something to download
  assert.equal(summary('https://example.com/files/moon.ZIP'), 'download example.com');
  assert.equal(summary('https://example.com/downloads/moon-randomizer'), 'download example.com');
  assert.equal(summary('https://forge.example.org/someone/moon/releases'), 'download forge.example.org');
});

test('platforms go by their name', () => {
  assert.equal(summary('https://github.com/someone/moon'), 'view GitHub');
  assert.equal(summary('https://github.com/someone/moon/releases/latest'), 'download GitHub');
  assert.equal(summary('https://gitlab.com/someone/moon/-/releases'), 'download GitLab');
  assert.equal(summary('https://www.nexusmods.com/moon/mods/12'), 'download Nexus Mods');
  assert.equal(summary('https://someone.itch.io/moon'), 'view itch.io');
  // Not the platform itself
  assert.equal(summary('https://notgithub.com/someone/moon'), 'view notgithub.com');
});

test('no button without a web address', () => {
  assert.equal(officialLink(''), null);
  assert.equal(officialLink(undefined), null);
  assert.equal(officialLink('moon randomizer'), null);
  assert.equal(officialLink('javascript:alert(1)'), null);
  assert.equal(officialLink(' https://example.com/moon ').url, 'https://example.com/moon');
});
