const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { renderIntro, renderGameActions, renderGameFigures, renderSeries, renderTabs } = require('../services/seo-pages');
const { TEXTS } = require('../services/seo-texts');
const { officialLink } = require('../helpers/official-link');

const TEMPLATE = fs.readFileSync(path.join(__dirname, '..', 'public', 'game-detail.html'), 'utf8');
const LINK = officialLink('https://github.com/someone/moon/releases?a=1&b=2');

test('the introduction of the history presents the randomizer, in English when there is no translation', () => {
  const history = { intro: { en: 'Shuffles <every> item.', fr: 'Mélange chaque objet.' } };
  assert.equal(renderIntro(history, 'fr'), '<p id="game-intro" class="game-intro">Mélange chaque objet.</p>');
  assert.equal(renderIntro(history, 'de'), '<p id="game-intro" class="game-intro" lang="en">Shuffles &lt;every&gt; item.</p>');
  // Left empty, the paragraph is not shown
  assert.equal(renderIntro(null, 'en'), '<p id="game-intro" class="game-intro"></p>');
});

test('the main button leads to the randomizer, its label can be translated by the page', () => {
  const html = renderGameActions(LINK, { open: 'leaderboards', moreResources: true }, 'fr');
  assert.match(html, /^<a class="home-hero-btn home-hero-btn-primary" href="https:\/\/github\.com\/someone\/moon\/releases\?a=1&amp;b=2" target="_blank" rel="noopener noreferrer"/);
  assert.match(html, /data-i18n="gameDetail\.linkDownload" data-i18n-params="\{&quot;place&quot;:&quot;GitHub&quot;\}">Télécharger sur GitHub →<\/a>/);
  assert.match(html, /<button type="button" class="home-hero-btn" data-open-tab="resources"/);
});

test('"Get started" shows when the resources are elsewhere on the page', () => {
  assert.doesNotMatch(renderGameActions(LINK, { open: 'resources', moreResources: true }, 'en'), /<button/);
  assert.doesNotMatch(renderGameActions(LINK, { open: 'history', moreResources: false }, 'en'), /<button/);
  // Without an official link, it is the main button
  assert.match(renderGameActions(null, { open: 'resources', moreResources: true }, 'en'), /^<button type="button" class="home-hero-btn home-hero-btn-primary" data-open-tab="resources"/);
  assert.equal(renderGameActions(null, { open: 'history', moreResources: false }, 'en'), '');
});

test('the labels of the buttons are the same on the server and in the browser', () => {
  for (const [lang, texts] of Object.entries(TEXTS)) {
    const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'i18n', `${lang}.js`), 'utf8');
    const label = (key) => source.match(new RegExp(`^ {8}${key}: "(.*)",$`, 'm'))?.[1];
    assert.deepEqual(
      { visit: label('linkVisit'), download: label('linkDownload'), view: label('linkView') },
      texts.gameLink, lang
    );
    assert.equal(label('ctaStart'), texts.getStarted, lang);
    assert.equal(label('sameSeries'), texts.sameSeries, lang);
    assert.equal(label('released'), texts.released, lang);
  }
});

test('the figures are written whole, without the ones at zero', () => {
  const game = { official: { releaseYear: 1998 } };
  // French separates thousands with a narrow space
  assert.equal(
    renderGameFigures(game, { totalRaces: 26402, totalTournaments: 1 }, 'fr'),
    '<div class="game-overview-figures"><span>Sorti en 1998</span><span><strong>26\u202f402</strong> courses</span><span><strong>1</strong> tournoi</span></div>'
  );
  assert.match(renderGameFigures(game, { totalRaces: 26402, totalTournaments: 0 }, 'en'), /<strong>26,402<\/strong> races<\/span><\/div>$/);
  assert.equal(renderGameFigures({}, { totalRaces: 0, totalTournaments: 0 }, 'en'), '');
  assert.equal(renderGameFigures({}, null, 'en'), '');
});

test('the games of the series are links in the language of the page', () => {
  const html = renderSeries([{ id: 'moon2', name: 'Moon <Quest> II' }], 'fr');
  assert.match(html, /<h2 data-i18n="gameDetail\.sameSeries">Dans la même série<\/h2>/);
  assert.match(html, /<a class="series-card" href="\/fr\/games\/moon2">/);
  assert.match(html, /<span class="series-card-name">Moon &lt;Quest&gt; II<\/span>/);
  assert.equal(renderSeries([], 'fr'), '');
});

test('the page comes with its empty tabs hidden, open on the chosen one', () => {
  const html = renderTabs(TEMPLATE, { hidden: ['leaderboards', 'categories', 'stats'], open: 'history', next: 'history' });
  const buttons = [...html.matchAll(/<button class="(tab-btn[^"]*)" data-tab="(\w+)"[^>]*>/g)];
  assert.equal(buttons.length, 7);
  assert.deepEqual(buttons.filter(([tag]) => / hidden>/.test(tag)).map(([, , tab]) => tab), ['leaderboards', 'categories', 'stats']);
  assert.deepEqual(buttons.filter(([, classes]) => / active/.test(classes)).map(([, , tab]) => tab), ['history']);

  const contents = [...html.matchAll(/<div id="tab-content-(\w+)" class="tab-content" style="display:(\w+);"/g)];
  assert.equal(contents.length, 7);
  assert.deepEqual(contents.filter(([, , display]) => display === 'block').map(([, tab]) => tab), ['history']);
  assert.match(html, /<div class="tabs-container" data-next-tab="history">/);
});
