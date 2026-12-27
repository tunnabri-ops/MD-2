'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('../src/server');

test('server: studio page, health, convert text and base64, errors', async (t) => {
  const server = await startServer(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const home = await fetch(base + '/');
  assert.equal(home.status, 200);
  assert.match(await home.text(), /MD-2/);

  const health = await (await fetch(base + '/api/health')).json();
  assert.equal(health.ok, true);
  assert.ok(health.formats.includes('docx'));

  const converted = await (await fetch(base + '/api/convert', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '<h1>Hi</h1><p>There.</p>', format: 'html', chunks: true }),
  })).json();
  assert.match(converted.markdown, /# Hi/);
  assert.ok(Array.isArray(converted.chunks));

  const base64 = await (await fetch(base + '/api/convert', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename: 'data.csv', contentBase64: Buffer.from('a,b\n1,2\n').toString('base64') }),
  })).json();
  assert.equal(base64.format, 'csv');
  assert.match(base64.markdown, /\| 1 \| 2 \|/);

  const empty = await fetch(base + '/api/convert', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(empty.status, 400);

  const missing = await fetch(base + '/nope');
  assert.equal(missing.status, 404);
});
