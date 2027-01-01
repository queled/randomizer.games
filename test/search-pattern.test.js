const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { searchPattern, withoutAccents } = require('../helpers/search-pattern');

const finds = (query, text) => new RegExp(searchPattern(query), 'i').test(text);

test('accents make no difference, in the query or in the text', () => {
  for (const query of ['creme brulee', 'Crème Brûlée', 'CRÈME BRÛLÉE', 'creme\u0300 bru\u0302le\u0301e']) {
    for (const text of ['Crème brûlée', 'CREME BRULEE', 'une CRÈME BRÛLÉE !', 'cre\u0300me bru\u0302le\u0301e']) {
      assert.ok(finds(query, text), `${query} / ${text}`);
    }
  }
  assert.ok(finds('pho', 'Phở'));
  assert.ok(!finds('creme', 'crime'));
});

test('a mark that makes another letter still counts', () => {
  assert.ok(finds('й', 'й'));
  assert.ok(!finds('й', 'и'));
  assert.ok(finds('が', 'が'));
  assert.ok(!finds('が', 'か'));
  assert.ok(finds('한글', '한글'));
});

test('the other characters stand for themselves', () => {
  assert.ok(finds('seed (1+1)', 'Seed (1+1)?'));
  assert.ok(!finds('a.c', 'abc'));
  assert.ok(finds('[x]\\', '[X]\\'));
});

test('a lone accent is nothing to look for', () => {
  assert.equal(withoutAccents('e\u0301').length, 1);
  assert.equal(withoutAccents(''), '');
});

test('the page highlights with the same pattern', () => {
  const page = fs.readFileSync(path.join(__dirname, '../public/js/search.js'), 'utf8');
  const code = page.slice(page.indexOf('const withoutAccents'), page.indexOf('// Numbers in the site'));
  const inPage = vm.runInNewContext(`${code}; searchPattern`);
  const query = 'AbCdefghijklmnopqrstuvwxyz é (1+1) й が';
  assert.equal(inPage(query), searchPattern(query));
});
