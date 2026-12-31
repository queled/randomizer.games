const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const PUBLIC = path.join(__dirname, '..', 'public');
const LANGUAGES = ['en', 'fr', 'es', 'de', 'it', 'pt'];

// { "section.key": text } of a language file, a browser script ("const fr = {…};")
function readTexts(lang) {
  const code = fs.readFileSync(path.join(PUBLIC, 'js', 'i18n', `${lang}.js`), 'utf8');
  const texts = {};
  const walk = (node, prefix) => {
    for (const [name, value] of Object.entries(node)) {
      if (typeof value === 'string') texts[prefix + name] = value;
      else walk(value, `${prefix}${name}.`);
    }
  };
  walk(vm.runInNewContext(`${code}\n;${lang};`), '');
  return texts;
}

const TEXTS = Object.fromEntries(LANGUAGES.map((lang) => [lang, readTexts(lang)]));

test('the six languages have the same texts', () => {
  const all = new Set(LANGUAGES.flatMap((lang) => Object.keys(TEXTS[lang])));
  const missing = LANGUAGES.flatMap((lang) => [...all].filter((key) => !(key in TEXTS[lang])).map((key) => `${lang}: ${key}`));
  assert.deepEqual(missing, []);
});

test('a text has the same {placeholders} in every language', () => {
  const placeholders = (text) => [...new Set(text.match(/\{\w+\}/g) || [])].sort().join(' ');
  const different = LANGUAGES.flatMap((lang) => Object.keys(TEXTS[lang])
    .filter((key) => placeholders(TEXTS[lang][key]) !== placeholders(TEXTS.en[key] || ''))
    .map((key) => `${lang}: ${key}`));
  assert.deepEqual(different, []);
});

test('the pages and their scripts only ask for texts that exist', () => {
  const files = [
    ...fs.readdirSync(PUBLIC).filter((name) => name.endsWith('.html')).map((name) => path.join(PUBLIC, name)),
    ...fs.readdirSync(path.join(PUBLIC, 'js')).filter((name) => name.endsWith('.js')).map((name) => path.join(PUBLIC, 'js', name))
  ];
  const unknown = files.flatMap((file) => {
    const code = fs.readFileSync(file, 'utf8');
    const asked = [
      ...code.matchAll(/data-i18n(?:-placeholder|-title|-page-title)?="([\w.]+)"/g),
      ...code.matchAll(/\b(?:t|tr|plural)\(\s*'(\w+(?:\.\w+)+)'/g)
    ].map((match) => match[1]);
    return [...new Set(asked)].filter((key) => !(key in TEXTS.en)).map((key) => `${path.basename(file)}: ${key}`);
  });
  assert.deepEqual(unknown, []);
});
