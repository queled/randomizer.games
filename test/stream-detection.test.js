const test = require('node:test');
const assert = require('node:assert/strict');
const {
  acronymsOf, categoryRules, catchAllRules, anywhereRules, isRandomizerStream, isRerun, isOriginalGame, isMultiworld, channelsNamed
} = require('../helpers/stream-detection');

// A game played in many ways, one mostly played randomized, and one with its own "AP"
const game = categoryRules([{ id: 'some-game', slugs: ['sgr'] }]);
const scene = categoryRules([{ id: 'oot' }]);
const gameWithAp = categoryRules([{ id: 'lol' }]);
const plays = (title, rules = game, tags = []) => isRandomizerStream({ title, tags }, rules);

test('a word of randomizers in the title is a proof', () => {
  for (const title of [
    'Some Game Randomizer #3', 'some game randomiser', 'SomeGameRandomizer', 'SomeRando with chat', 'SG2rando', 'SG2Rando', 'chill rando',
    'Randomized items, day 2', 'Archipelago with friends', 'Archepelago!', 'Multi-World night', '4 player AP', 'Solo archi day 3',
    'Keysanity run', '300 checks to go', 'ランダマイザー', 'Рандомайзер', 'SGR weekly', 'RandoABC', 'Nuzlocke random', 'SekaiLink night',
    'Our ABCPELAGO, day 2', 'Rändö'
  ]) assert.equal(plays(title), true, title);
});

test('a word that only looks like one is not', () => {
  for (const title of [
    'Explorando el mapa', 'Operando a noite', 'random encounters', 'Randolph plays', 'This is insanity', 'Japan trip', 'Snapshots', 'APEX',
    'seed shopping', 'Preparándonos', 'Pelago resort', ''
  ]) assert.equal(plays(title), false, title);
});

test('"AP" is not Archipelago after a number, nor in a game that has its own', () => {
  assert.equal(plays('Grinding 200 AP'), false);
  assert.equal(plays('full AP build', gameWithAp), false);
  assert.equal(plays('Archipelago', gameWithAp), true);
});

test('words with another meaning do not count in online games where things are drawn', () => {
  assert.equal(plays('Randomized items', gameWithAp), false);
  assert.equal(plays('Randomizer', gameWithAp), true);
});

test('a randomizer announced for later, or denied, is not played', () => {
  for (const title of [
    'Story mode, randomizer later', 'Chatting before the rando', 'Last tries before giga rando 4', 'Side quests | rando tomorrow',
    'Boss rush bis zum Randomizer', 'Non-randomizer edition', 'This is not a randomizer'
  ]) assert.equal(plays(title), false, title);
  for (const title of ['Randomizer after work', 'Randomizer race at 8pm']) assert.equal(plays(title), true, title);
});

test('tags and words of races are signs: one is enough only for a game mostly played randomized', () => {
  assert.equal(plays('Happy new year', game, ['Randomizer']), false);
  assert.equal(plays('Race night', game), false);
  assert.equal(plays('Race night', game, ['Randomizer']), true);
  assert.equal(plays('Async for the cup', game), true);
  assert.equal(plays('Happy new year', scene, ['Randomizer']), true);
  assert.equal(plays('Race night', scene), true);
  assert.equal(plays('Happy new year', scene), false);
});

test('"random" and a small "ap" only confirm a tag, in the category of a game', () => {
  for (const title of ['Every item is random', 'new year ap with friends']) {
    assert.equal(plays(title, game, ['Archipelago']), true, title);
    for (const rules of [game, scene]) assert.equal(plays(title, rules), false, title);
    assert.equal(plays(title, catchAllRules([]), ['Archipelago']), false, title);
  }
});

test('a run of the original game overrules the signs, not the proofs', () => {
  assert.equal(plays('Any% race night', scene, ['Randomizer']), false);
  assert.equal(plays('First playthrough', scene, ['Randomizer']), false);
  assert.equal(plays('Remake race night', scene), false);
  assert.equal(plays('Any% Randomizer', scene), true);
});

test('commands lined up in a title are like tags, those of a sentence are words', () => {
  assert.equal(plays('Happy new year | !archipelago !discord'), false);
  assert.equal(plays('Happy new year | !archipelago !discord', scene), true);
  assert.equal(plays('Happy new year | !archipelago !discord', game, ['Archipelago']), true);
  assert.equal(plays('!archipelago with friends'), true);
  assert.equal(plays('Evening walk❗Archi ❗Socials'), false);
  assert.equal(plays('Evening❗Archi❗| ❗Socials'), true);
});

test('the acronym of any randomizer counts in the category of every game', () => {
  const acronyms = acronymsOf([{ id: 'some-game', slugs: ['sg3r', 'sgr'] }]);
  const otherGame = categoryRules([{ id: 'other-game' }], acronyms);
  assert.equal(plays('SG3R day', otherGame), true);
  assert.equal(plays('SGR day', otherGame), false);
  // A tag tells of everything the channel plays
  assert.equal(plays('Second run', categoryRules([{ id: 'oot' }], acronyms), ['SG3R']), false);
});

test('a catch-all category knows the acronyms of every game, and only those without another meaning', () => {
  const games = [{ id: 'some-game', slugs: ['sgtwor', 'sg3r', 'sgr'] }];
  const rules = catchAllRules(games);
  assert.equal(plays('SG3R race', rules), true);
  assert.equal(plays('SG3R race', catchAllRules(games, ['sg3r'])), false);
  assert.equal(plays('sgtwor', rules), true);
  assert.equal(plays('SGR', rules), false);
  assert.equal(plays('chill rando', rules), true);
  // Nothing tells whether it has started, in the category of another game
  assert.equal(plays('Chatting | SG3R race at 8pm', rules, ['SG3R']), false);
  assert.equal(plays('SG3R at 60 fps', rules), true);
});

test('anywhere on Twitch, only the words without another meaning count', () => {
  const rules = anywhereRules([{ id: 'some-game', slugs: ['sg3r'] }]);
  for (const title of ['Some Game Randomizer', 'Archipelago', 'SG3R', 'ABC2 Rando']) assert.equal(plays(title, rules), true, title);
  for (const title of ['lobbies with randos', 'rando stuff', 'Randomized squad', 'full AP', 'async']) {
    assert.equal(plays(title, rules, ['Randomizer']), false, title);
  }
});

test('old streams shown again say so in their title', () => {
  for (const title of ['[RERUN] A vs B', 'Re-run: some game randomizer', '24/7 Abc watch party', 'REPLAY of the finals', 'reruns - NOT LIVE']) {
    assert.equal(isRerun(title), true, title);
  }
  for (const title of ['Some game randomizer', 'Race night | !replay !discord', undefined]) assert.equal(isRerun(title), false, title);
});

test('a title names a run of the original game, a multiworld, or other channels', () => {
  assert.equal(isOriginalGame('First playthrough with @Abc'), true);
  assert.equal(isOriginalGame('Chill with @Abc'), false);
  assert.equal(isMultiworld('Archipelago with @Abc'), true);
  assert.equal(isMultiworld('Randomizer race vs @Abc'), false);
  assert.equal(isMultiworld(undefined), false);
  assert.deepEqual(channelsNamed('Archipelago with @Abc_1 & @def !discord'), ['abc_1', 'def']);
  assert.deepEqual(channelsNamed(undefined), []);
});
