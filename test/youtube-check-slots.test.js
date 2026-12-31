const test = require('node:test');
const assert = require('node:assert');
const { isCheckDue } = require('../services/youtube');

const HALF_HOUR = 30 * 60 * 1000;

test('each linked video is checked exactly once over the 48 runs of a day', () => {
  const start = Date.UTC(2030, 0, 1, 8, 12);
  for (let i = 0; i < 500; i++) {
    const id = `video${String(i).padStart(6, '0')}`;
    const due = Array.from({ length: 48 }, (_, run) => isCheckDue(id, start + run * HALF_HOUR)).filter(Boolean);
    assert.strictEqual(due.length, 1);
  }
});

test('checks are spread over the day', () => {
  const now = Date.UTC(2030, 0, 1, 8, 12);
  const due = Array.from({ length: 4800 }, (_, i) => `video${String(i).padStart(6, '0')}`).filter(id => isCheckDue(id, now));
  assert.ok(due.length > 0 && due.length < 300, `${due.length} videos in one run`);
});
