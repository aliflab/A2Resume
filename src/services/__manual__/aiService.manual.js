/**
 * Manual smoke test for aiService. Not imported by the app and not part of the
 * build -- run it by hand from the browser console (see CLAUDE.md).
 *
 * Exercises every wired provider independently with a trivial prompt + schema.
 * Prints masked keys only; key values are never logged.
 */

import { callStructured, testConnection, SUPPORTED_PROVIDERS } from '../aiService.js';
import { getApiKeys } from '../apiKeyService.js';

const SCHEMA = {
  type: 'object',
  properties: {
    capital: { type: 'string' },
    population_millions: { type: 'number' },
  },
  required: ['capital', 'population_millions'],
};

const SYSTEM_PROMPT = 'You are a precise data extractor. Reply with JSON only.';
const USER_PROMPT = 'What is the capital of Japan and its population in millions?';

const mask = (key) => (key ? `${key.slice(0, 4)}…${key.slice(-2)} (${key.length} chars)` : '(unset)');

/**
 * Time limits, broken replies and the key test, with `fetch` stubbed. No key,
 * no network; also runs under Node.
 */
export async function testOffline() {
  const results = [];
  const check = (name, ok, detail) => {
    results.push(Boolean(ok));
    console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}`, ok ? '' : (detail ?? ''));
  };
  const original = globalThis.fetch;
  const REPLY = JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }] });

  /** Headers arrive at once; `write` then drives the body. Aborting breaks the body, as in a real fetch. */
  const stub = (status, write) => {
    globalThis.fetch = async (_url, { signal }) =>
      new Response(
        new ReadableStream({
          start(controller) {
            signal.addEventListener('abort', () => controller.error(signal.reason));
            write(controller);
          },
        }),
        { status }
      );
  };
  const send = (controller, text) => {
    controller.enqueue(new TextEncoder().encode(text));
    controller.close();
  };
  const call = (options) =>
    callStructured({ provider: 'deepseek', apiKey: 'test', userPrompt: 'x', timeoutMs: 100, ...options }).then(
      (r) => r.data,
      (err) => err.code ?? err.name
    );

  try {
    stub(200, () => {});
    const stalled = await Promise.race([call(), new Promise((r) => setTimeout(r, 1000, 'still waiting'))]);
    check('a reply that starts and then stalls times out', stalled === 'timeout', stalled);

    stub(200, (c) => setTimeout(send, 30, c, REPLY));
    check('a slow reply inside the limit still works', (await call())?.ok === true);

    stub(200, (c) => c.error(new TypeError('network error')));
    const dropped = await call();
    check('a connection lost mid-reply is a network error, not a bad answer', dropped === 'network', dropped);

    stub(401, (c) => c.error(new TypeError('network error')));
    const rejected = await call();
    check('a rejected key is still reported as one when its body is lost', rejected === 'auth', rejected);

    stub(200, () => {});
    const cancel = new AbortController();
    setTimeout(() => cancel.abort(), 20);
    const stopped = await call({ signal: cancel.signal });
    check('cancelling mid-reply is a cancel, not a timeout', stopped === 'AbortError', stopped);

    for (const [provider, status, error] of [
      ['openai', 429, { code: 'insufficient_quota' }],
      ['kimi', 429, { type: 'exceeded_current_quota_error' }],
      ['deepseek', 402, { message: 'Insufficient Balance' }],
      ['claude', 400, { message: 'Your credit balance is too low to access the Anthropic API.' }],
    ]) {
      let requests = 0;
      globalThis.fetch = async () => {
        requests += 1;
        return new Response(JSON.stringify({ error }), { status });
      };
      const code = await call({ provider });
      check(`${provider}: no credit stops after one request and says so`, code === 'quota' && requests === 1, { code, requests });
    }

    for (const provider of SUPPORTED_PROVIDERS) {
      let body = null;
      globalThis.fetch = async (_url, init) => {
        body = JSON.parse(init.body);
        return new Response('{}', { status: 400 });
      };
      await testConnection({ provider, apiKey: 'test' });
      const limit = body.max_completion_tokens ?? body.max_tokens ?? body.generationConfig?.maxOutputTokens;
      check(`${provider}: the key test leaves room to think`, limit >= 1024, limit);
    }
  } finally {
    globalThis.fetch = original;
  }

  const failed = results.filter((ok) => !ok).length;
  console.log(failed ? `FAIL: ${failed}/${results.length}` : `PASS: ${results.length}/${results.length}`);
  return failed === 0;
}

/**
 * Run both checks against one provider.
 * @param {'gemini'|'openai'|'deepseek'|'kimi'|'claude'} provider
 * @param {string} apiKey
 */
export async function testProvider(provider, apiKey) {
  console.group(`[${provider}] ${mask(apiKey)}`);
  const result = { provider, connection: null, structured: null };

  try {
    const started = performance.now();
    result.connection = await testConnection({ provider, apiKey });
    const ms = Math.round(performance.now() - started);
    console.log(result.connection.success ? `✅ connection ok (${ms}ms)` : '❌ connection failed', result.connection);
  } catch (err) {
    result.connection = { success: false, error: err.message, code: err.code };
    console.error('❌ testConnection threw', err);
  }

  try {
    const started = performance.now();
    const { data, model } = await callStructured({
      provider,
      apiKey,
      systemPrompt: SYSTEM_PROMPT,
      userPrompt: USER_PROMPT,
      schema: SCHEMA,
    });
    const ms = Math.round(performance.now() - started);
    result.structured = { success: true, model, data };
    console.log(`✅ callStructured ok via ${model} (${ms}ms)`, data);
  } catch (err) {
    result.structured = { success: false, error: err.message, code: err.code, model: err.model };
    console.error('❌ callStructured failed', err);
  }

  console.groupEnd();
  return result;
}

/**
 * Test every wired provider. Pass keys explicitly, or omit to read them from
 * localStorage via apiKeyService.
 * @param {Partial<Record<string, string>>} [keys]
 */
export async function runAll(keys) {
  const source = keys || getApiKeys();
  const results = [];

  for (const provider of SUPPORTED_PROVIDERS) {
    const apiKey = (source[provider] || '').trim();
    if (!apiKey) {
      console.warn(`[${provider}] skipped — no key`);
      results.push({ provider, skipped: true });
      continue;
    }
    results.push(await testProvider(provider, apiKey));
  }

  console.table(
    results.map((r) => ({
      provider: r.provider,
      connection: r.skipped ? 'skipped' : r.connection?.success ? 'ok' : 'FAIL',
      structured: r.skipped ? 'skipped' : r.structured?.success ? 'ok' : 'FAIL',
      model: r.structured?.model || r.connection?.model || '',
    }))
  );

  return results;
}

export default { runAll, testProvider };
