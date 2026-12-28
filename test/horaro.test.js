const test = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const horaro = require('../services/horaro');

const EVENT = { id: 'abc', slug: 'demo' };
const block = (slug, start) => `<li itemprop="subEvent" itemscope><h3><a href="/demo/${slug}"><span itemprop="name">X</span></a>
  <span itemprop="startDate"><time datetime="${start}">Day</time></span></h3></li>`;
const PAGE = `<a href="/demo/menu" class="dropdown-item">Menu</a><ul>${block('one', '2030-01-01T10:00:00+01:00')}${block('two', '2030-06-01T10:00:00+02:00')}</ul>`;

/** Replaces axios.get: `answers` maps the end of a URL to its body, or to an HTTP error status */
function mockAxios(t, answers) {
  t.mock.method(console, 'log', () => {});
  t.mock.method(axios, 'get', async (url) => {
    const answer = answers[Object.keys(answers).find(end => url.endsWith(end))];
    if (typeof answer === 'number') throw Object.assign(new Error(`status ${answer}`), { response: { status: answer } });
    return { data: answer };
  });
}

test('event page: slug and start of each schedule, menu links aside', () => {
  assert.deepStrictEqual(horaro.parseEventPage(PAGE, 'demo'), [
    { slug: 'one', start: '2030-01-01T10:00:00+01:00' },
    { slug: 'two', start: '2030-06-01T10:00:00+02:00' }
  ]);
  assert.throws(() => horaro.parseEventPage('<html></html>', 'demo'));
});

test('API down: schedules come from the public pages', async (t) => {
  const schedule = { slug: 'one', columns: ['Game'], items: [] };
  mockAxios(t, { '/events/abc/schedules': 500, '/demo': PAGE, '/schedules/id1': 500, '/demo/one.json': { schedule } });
  assert.strictEqual((await horaro.listSchedules(EVENT)).length, 2);
  assert.deepStrictEqual(await horaro.getSchedule(EVENT, { slug: 'one' }), schedule);
  assert.deepStrictEqual(await horaro.getSchedule(EVENT, { id: 'id1', slug: 'one' }), schedule);
});

test('other API errors are not hidden, nor an unreadable export', async (t) => {
  mockAxios(t, { '/events/abc/schedules': 404, '/demo/one.json': '<html></html>' });
  await assert.rejects(horaro.listSchedules(EVENT), /404/);
  await assert.rejects(horaro.getSchedule(EVENT, { slug: 'one' }), /illisible/);
});
