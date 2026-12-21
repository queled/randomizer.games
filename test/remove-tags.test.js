const test = require('node:test');
const assert = require('node:assert/strict');
const { removeTags } = require('../helpers/remove-tags');

test('tags are removed, the text between them is kept', () => {
  assert.equal(removeTags('<b>Spring</b> <i>Cup</i>'), 'Spring Cup');
  assert.equal(removeTags(''), '');
  assert.equal(removeTags(null), '');
});

test('no tag is left, even one split by another', () => {
  for (const html of ['<scr<b>ipt>Cup', '<<b>i>Cup<</b>/i>', '<<a>b<c>>Cup']) {
    assert.doesNotMatch(removeTags(html), /<[^>]*>/);
  }
});
