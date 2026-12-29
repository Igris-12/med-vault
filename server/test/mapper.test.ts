import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { extract } from '../src/labs/pdf.js';
import { permitted, suggest, fixture } from '../src/ai/mapper.js';
import { configured } from '../src/ai/openai.js';

const row = extract('owner', 'report', readFileSync('test/fixtures/feb.pdf')).rows[0];
const input = permitted(row);
const [label, result, unit] = input.row.map((t) => [t.id]);
const good = { label, result, unit, date: [] };
for (const mode of ['json_text', 'json_schema']) {
  test('HTTP contract ' + mode, async (t) => {
    let status = 200,
      count = 0,
      content = JSON.stringify({ mapping: good }),
      finish = 'stop',
      retryAfter = '0';
    let delay = false;
    const model = 'local-' + mode;
    const server = createServer(async (req, res) => {
      count++;
      assert.equal(req.url, '/v1/chat/completions');
      assert.equal(req.method, 'POST');
      assert.equal(req.headers.authorization, mode === 'json_text' ? undefined : 'Bearer synthetic');
      let body = '';
      for await (const chunk of req) body += chunk;
      const payload = JSON.parse(body);
      assert.equal(payload.model, model);
      assert.equal(payload.response_format?.type, mode === 'json_schema' ? 'json_schema' : undefined);
      assert.deepEqual(JSON.parse(payload.messages[1].content), input);
      assert.equal(input.row.length, 3);
      assert.ok(!body.includes('owner') && !body.includes('2026-02-11'));
      if (delay) return;
      res.writeHead(status, { 'Retry-After': retryAfter });
      res.end(JSON.stringify({ choices: [{ finish_reason: finish, message: { content } }] }));
    }).listen(0, '127.0.0.1');
    t.after(() => {
      server.close();
      server.closeAllConnections();
    });
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const env = {
      AI_BASE_URL:
        'http://127.0.0.1:' + address.port + '/v1/' + (mode === 'json_text' ? '' : 'chat/completions/'),
      AI_MODEL: model,
      AI_OUTPUT_MODE: mode,
      AI_MODE: 'openai',
      AI_API_KEY: mode === 'json_text' ? '' : 'synthetic',
      AI_TIMEOUT_MS: '3000',
    };
    assert.equal(await configured({ ...env, AI_MODE: 'disabled' }).map(input), null);
    assert.equal(count, 0);
    const mapper = configured(env);
    assert.deepEqual(await suggest(row, mapper), {
      ids: good,
      label: 'Hemoglobin',
      result: '132',
      unit: 'g/L',
      status: 'review',
    });
    content = '{"mapping":null}';
    assert.equal(await mapper.map(input), null);
    finish = 'length';
    await assert.rejects(mapper.map(input), /Incompatible/);
    finish = 'stop';
    content = '{';
    await assert.rejects(mapper.map(input), /Incompatible/);
    content = JSON.stringify({ mapping: { ...good, result: ['132'] } });
    await assert.rejects(mapper.map(input), /Invalid token/);
    status = 401;
    let before = count;
    await assert.rejects(mapper.map(input), /401/);
    assert.equal(count - before, 1);
    status = 429;
    retryAfter = '30';
    before = count;
    await assert.rejects(mapper.map(input), /unavailable/);
    assert.equal(count - before, 1);
    status = 503;
    retryAfter = '0';
    before = count;
    await assert.rejects(mapper.map(input), /unavailable/);
    assert.equal(count - before, 3);
    delay = true;
    await assert.rejects(configured({ ...env, AI_TIMEOUT_MS: '80' }).map(input), /timeout/);
  });
}
test('reject invalid IDs, altered values, reused cells, missing fields and insecure hosted settings', async () => {
  for (const bad of [
    { ...good, result: label },
    { ...good, value: '123' },
    { ...good, result: ['1:999'] },
    { ...good, result: unit, unit: result },
    { label },
  ]) {
    await assert.rejects(fixture(() => bad).map(input), /Invalid token/);
  }
  assert.throws(
    () => configured({ AI_MODE: 'openai', AI_BASE_URL: 'https://example.org/v1', AI_MODEL: 'example' }),
    /key/,
  );
});
