import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Type } from '@sinclair/typebox';
import {
  createFauxModelGateway,
  createModelGateway,
  fauxAssistantMessage,
  fauxToolCall,
  ModelGenerationError,
} from '../src/models.js';
import { teacherCorrectionInstructions } from '../src/teacher-retry.js';
import { calcVerifyTeacherTool, teacherToolInstructions } from '../src/teacher-tools.js';

const schema = Type.Object({ count: Type.Integer() }, { additionalProperties: false });
const request = { prompt: 'Count the examples.', schema };
const key = 'faux-engine-credential';
const byok = { provider: 'faux', modelId: 'faux-2', apiKey: key };

function result(value: Parameters<typeof fauxToolCall>[1]['value'], tool = 'emit_result') {
  return fauxAssistantMessage(fauxToolCall(tool, { value }), { stopReason: 'toolUse' });
}

function failure(code: ModelGenerationError['code']) {
  return (error: unknown) => {
    assert.ok(error instanceof ModelGenerationError);
    assert.equal(error.code, code);
    assert.equal(error.message, code);
    assert.ok(Number.isFinite(error.durationMs) && error.durationMs >= 0);
    assert.equal(error.cause, undefined);
    return true;
  };
}

test('model gateway stays offline without a key and does not call faux', async () => {
  const { gateway, state } = createFauxModelGateway({ readEnv: () => '  ' });
  const offline = { mode: 'offline', provider: null, modelId: null, source: 'none' };
  assert.deepEqual(await gateway.getStatus(), offline);
  assert.throws(() => gateway.setByok({ ...byok, apiKey: '\n' }), {
    message: 'model_key_required',
  });
  assert.throws(() => gateway.setByok({ ...byok, modelId: 'outside-catalog' }), {
    message: 'invalid_model_config',
  });
  await assert.rejects(gateway.generate(request), failure('model_offline'));
  gateway.setByok(byok);
  assert.deepEqual(await gateway.getStatus(), {
    mode: 'live',
    provider: 'faux',
    modelId: 'faux-2',
    source: 'byok',
  });
  gateway.clearByok();
  assert.deepEqual(await gateway.getStatus(), offline);
  assert.equal(state.callCount, 0);
});

test('model gateway accepts validated TypeBox output after one corrective retry', async () => {
  const { gateway, state, setResponses } = createFauxModelGateway();
  gateway.setByok(byok);
  setResponses([
    result({ count: '2' }),
    (_context, options, _state, model) => {
      assert.equal(options?.apiKey === key, true);
      assert.equal(options?.maxRetries, 0);
      assert.equal(options?.maxTokens, 512);
      assert.equal(model.id, 'faux-2');
      return result({ count: 2 });
    },
  ]);
  const output = await gateway.generate({ ...request, maxTokens: 512 });
  assert.deepEqual(output.value, { count: 2 });
  assert.ok(Number.isFinite(output.durationMs) && output.durationMs >= 0);
  assert.equal(state.callCount, 2);
});

test('model gateway stops after two invalid tool outputs and hides their values', async () => {
  const { gateway, state, setResponses } = createFauxModelGateway();
  gateway.setByok(byok);
  setResponses([result({ count: 1 }, 'wrong_tool'), result({ count: key }), result({ count: 3 })]);
  await assert.rejects(gateway.generate(request), failure('model_invalid_output'));
  assert.equal(state.callCount, 2);
});

test('model output diagnostics give a safe schema path for retry, failure and never reveal values or secret field names', async () => {
  const { gateway, state, setResponses } = createFauxModelGateway();
  gateway.setByok(byok);
  const outputSecret = 'faux-model-output-secret';
  const invalid = { count: 'not an integer', OPENROUTER_API_KEY: outputSecret };
  let retryFeedback = '';
  setResponses([
    result(invalid),
    (request) => {
      retryFeedback = request.messages
        .filter(({ role }) => role === 'toolResult')
        .map(({ content }) => JSON.stringify(content))
        .join('\n');
      return result(invalid);
    },
  ]);
  let failureReason: ModelGenerationError | undefined;
  await assert.rejects(gateway.generate(request), (error: unknown) => {
    if (!(error instanceof ModelGenerationError)) return false;
    failureReason = error;
    return error.code === 'model_invalid_output';
  });

  assert.match(retryFeedback, /invalid structured output at \$\.count: expected an integer/);
  assert.match(retryFeedback, /sensitive-field/);
  assert.ok(failureReason?.reasons.some((reason) => reason.includes('$.count')));
  assert.equal(JSON.stringify(failureReason?.reasons).includes(outputSecret), false);
  assert.equal(JSON.stringify(failureReason?.reasons).includes('OPENROUTER_API_KEY'), false);
  assert.equal(retryFeedback.includes(outputSecret), false);
  assert.equal(retryFeedback.includes('OPENROUTER_API_KEY'), false);
  assert.equal(state.callCount, 2);
});

test('model gateway hides provider errors and never retries them', async () => {
  const { gateway, state, setResponses } = createFauxModelGateway();
  gateway.setByok(byok);
  setResponses([
    fauxAssistantMessage('', { stopReason: 'error', errorMessage: `Provider echoed ${key}` }),
  ]);
  await assert.rejects(gateway.generate(request), failure('model_request_failed'));
  assert.equal(state.callCount, 1);
});

test('model gateway enforces a deadline even if a faux provider does not settle on abort', async () => {
  const { gateway, state, setResponses } = createFauxModelGateway();
  gateway.setByok(byok);
  let signal: AbortSignal | undefined;
  setResponses([
    (_context, options) => {
      signal = options?.signal;
      return new Promise(() => {});
    },
  ]);
  await assert.rejects(gateway.generate({ ...request, timeoutMs: 50 }), failure('model_timeout'));
  assert.equal(signal?.aborted, true);
  assert.equal(state.callCount, 1);
});

test('structured output strips blank optional fields and accepts direct unwrapped schema payloads', async () => {
  const { gateway, setResponses, state } = createFauxModelGateway();
  gateway.setByok(byok);
  const cardSchema = Type.Object(
    {
      text: Type.String({ minLength: 1 }),
      formula: Type.Optional(Type.String({ minLength: 1 })),
      hint: Type.Optional(Type.String({ minLength: 1 })),
    },
    { additionalProperties: false },
  );
  setResponses([
    result({ text: 'ok', formula: '', hint: null }),
    fauxAssistantMessage(fauxToolCall('emit_result', { text: 'direct', formula: '   ' }), {
      stopReason: 'toolUse',
    }),
  ]);
  const first = await gateway.generate({ schema: cardSchema, prompt: 'first', attempts: 1 });
  assert.deepEqual(first.value, { text: 'ok' });
  const second = await gateway.generate({ schema: cardSchema, prompt: 'second', attempts: 1 });
  assert.deepEqual(second.value, { text: 'direct' });
  assert.equal(state.callCount, 2);
});

test('a malformed bare object gets both envelope guidance and a safe schema path', async () => {
  const { gateway, setResponses, state } = createFauxModelGateway();
  gateway.setByok(byok);
  const rejectedValue = 'PRIVATE-COUNT-VALUE';
  setResponses([
    fauxAssistantMessage(fauxToolCall('emit_result', { count: rejectedValue }), {
      stopReason: 'toolUse',
    }),
    ({ messages }) => {
      const correction = JSON.stringify(messages);
      assert.match(correction, /emit_result must contain only the required value field/);
      assert.match(correction, /\$\.count: expected an integer/);
      assert.ok(!correction.includes(rejectedValue));
      return result({ count: 0 });
    },
  ]);
  assert.deepEqual((await gateway.generate(request)).value, { count: 0 });
  assert.equal(state.callCount, 2);
});

test('emit_result rejects mixed envelopes and bare sensitive fields even before a lossy normalizer', async () => {
  const { gateway, setResponses } = createFauxModelGateway();
  gateway.setByok(byok);
  const mixed = (value: Parameters<typeof fauxToolCall>[1]['value']) =>
    fauxAssistantMessage(fauxToolCall('emit_result', { count: 1, value }), {
      stopReason: 'toolUse',
    });
  setResponses([
    mixed({ password: 'faux-mixed-password' }),
    mixed({ count: 2 }),
    fauxAssistantMessage(
      fauxToolCall('emit_result', { count: 1, extra: { authorization: 'faux-bare-secret' } }),
      { stopReason: 'toolUse' },
    ),
  ]);
  const normalizeOutput = (value: unknown) => ({ count: (value as { count: unknown }).count });
  const generate = () => gateway.generate({ ...request, normalizeOutput, attempts: 1 });
  await assert.rejects(generate(), (error: unknown) => {
    assert.ok(error instanceof ModelGenerationError);
    assert.deepEqual(error.reasons, [
      'structured output contains a [sensitive-field]',
      'emit_result must contain only the required value field',
    ]);
    return true;
  });
  await assert.rejects(generate(), (error: unknown) => {
    assert.ok(error instanceof ModelGenerationError);
    assert.deepEqual(error.reasons, ['emit_result must contain only the required value field']);
    return true;
  });
  await assert.rejects(generate(), (error: unknown) => {
    assert.ok(error instanceof ModelGenerationError);
    assert.deepEqual(error.reasons, ['structured output contains a [sensitive-field]']);
    return true;
  });
});

function openAiToolCallStream(
  name: string,
  rawArguments: string,
  finishReason = 'tool_calls',
): Response {
  const chunks = [
    {
      id: 'chatcmpl-test',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'deepseek-flash',
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            tool_calls: [
              { index: 0, id: 'call_1', type: 'function', function: { name, arguments: '' } },
            ],
          },
          finish_reason: null,
        },
      ],
    },
    {
      id: 'chatcmpl-test',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'deepseek-flash',
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [{ index: 0, function: { arguments: rawArguments } }],
          },
          finish_reason: null,
        },
      ],
    },
    {
      id: 'chatcmpl-test',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'deepseek-flash',
      choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
    },
  ];
  const body = `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('')}data: [DONE]\n\n`;
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

test('malformed emit_result argumentsError produces a safe diagnostic without leaking raw text or secrets', async () => {
  const { gateway, setResponses, state } = createFauxModelGateway();
  gateway.setByok(byok);
  const rawSecret = 'raw-malformed-secret-value';
  const malformedCall = {
    ...fauxToolCall('emit_result', {}),
    argumentsError: `Unexpected end of JSON input\n\nReceived arguments:\n{"value":{"count":1,"note":"truncated ${rawSecret}`,
  };
  let retryMessages = '';
  setResponses([
    fauxAssistantMessage(malformedCall, { stopReason: 'toolUse' }),
    (context) => {
      retryMessages = JSON.stringify(context.messages);
      return result({ count: 3 });
    },
  ]);

  const output = await gateway.generate(request);
  assert.deepEqual(output.value, { count: 3 });
  assert.equal(state.callCount, 2);
  assert.match(retryMessages, /emit_result arguments were malformed JSON/);
  assert.doesNotMatch(retryMessages, /missing required field/);
  assert.equal(retryMessages.includes(rawSecret), false);
  assert.equal(retryMessages.includes('Received arguments'), false);
  assert.equal(retryMessages.includes('argumentsError'), false);
});

test('deepseek SSE stream recovers unescaped inner quotes and double-encoded JSON while redacting credentials', async () => {
  const secretKey = 'sk-deepseek-unit-test-secret';
  const rawLeakSentinel = 'PRIVATE-TRUNCATED-FRAGMENT';
  const textSchema = Type.Object(
    {
      title: Type.String({ minLength: 1 }),
      content: Type.String({ minLength: 1 }),
    },
    { additionalProperties: false },
  );
  const queued = [
    // 1. Unrecoverable truncated malformed JSON
    openAiToolCallStream('emit_result', `{"value":{"count":1,"note":"${rawLeakSentinel}`),
    // 2. Recoverable unescaped ASCII quotes inside Chinese/SQL prose (including comma between quotes)
    openAiToolCallStream(
      'emit_result',
      '{"value":{"title":"左连接","content":"把"左表", "右表"拼在一起，匹配不到填"NULL""}}',
    ),
    // 3. Double-encoded JSON string (pi-ai reports "Tool arguments must be a JSON object")
    openAiToolCallStream('emit_result', JSON.stringify(JSON.stringify({ value: { count: 7 } }))),
    // 4. Malformed JSON echoing the BYOK API key
    openAiToolCallStream('emit_result', `{"value":{"count":1,"note":"${secretKey}`),
    // 5. Unescaped-quote JSON echoing the BYOK API key (must still be rejected even after recovery)
    openAiToolCallStream(
      'emit_result',
      `{"value":{"title":"泄露","content":"把"${secretKey}"写出来"}}`,
    ),
    // 6. Double-encoded JSON echoing the BYOK API key
    openAiToolCallStream(
      'emit_result',
      JSON.stringify(JSON.stringify({ value: { count: 1, note: secretKey } })),
    ),
  ];
  const gateway = createModelGateway({
    async fetch() {
      const next = queued.shift();
      assert.ok(next, 'unexpected extra fetch');
      return next;
    },
  });
  gateway.setByok({ provider: 'deepseek', modelId: 'deepseek-flash', apiKey: secretKey });

  await assert.rejects(gateway.generate({ ...request, attempts: 1 }), (error: unknown) => {
    assert.ok(error instanceof ModelGenerationError);
    assert.equal(error.code, 'model_invalid_output');
    assert.deepEqual(error.reasons, [
      'emit_result arguments were malformed JSON; ensure valid JSON string escaping without unescaped double quotes',
    ]);
    assert.equal(JSON.stringify(error.reasons).includes(rawLeakSentinel), false);
    return true;
  });

  const repaired = await gateway.generate({
    prompt: 'Explain LEFT JOIN.',
    schema: textSchema,
    attempts: 1,
  });
  assert.deepEqual(repaired.value, {
    title: '左连接',
    content: '把"左表", "右表"拼在一起，匹配不到填"NULL"',
  });

  const recovered = await gateway.generate({ ...request, attempts: 1 });
  assert.deepEqual(recovered.value, { count: 7 });

  for (const callSchema of [schema, textSchema, schema]) {
    await assert.rejects(
      gateway.generate({ prompt: 'Check credential boundary.', schema: callSchema, attempts: 1 }),
      (error: unknown) => {
        assert.ok(error instanceof ModelGenerationError);
        assert.equal(error.code, 'model_invalid_output');
        assert.deepEqual(error.reasons, ['structured output contains a [sensitive-field]']);
        assert.equal(JSON.stringify(error.reasons).includes(secretKey), false);
        return true;
      },
    );
  }
});

test('deepseek SSE stream repairs trailing commas, array/object inner quotes, and extra root braces without fabricating truncated JSON', async () => {
  const secretKey = 'sk-deepseek-round3-secret';
  const richSchema = Type.Object(
    {
      title: Type.String({ minLength: 1 }),
      content: Type.String({ minLength: 1 }),
      options: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
    },
    { additionalProperties: false },
  );
  const queued = [
    // 1. Trailing commas + unescaped quotes at end of string ("NULL"")
    openAiToolCallStream(
      'emit_result',
      '{"value":{"title":"对比","content":"写着"NULL"", "options":["选"甲"", "选"乙"",],},}',
    ),
    // 2. Array string element with comma between quoted tokens + object string with `, "rank":`
    openAiToolCallStream(
      'emit_result',
      '{"value":{"title":"3" 管道","content":"比如把"score", "rank": 都算进去","options":["把"左表", "右表"全保留","只保留匹配行"]}}',
    ),
    // 3. Extra trailing closing brace after complete root object
    openAiToolCallStream('emit_result', '{"value":{"count":9}}}'),
    // 4. Double-encoded JSON string whose inner JSON also has a trailing comma
    openAiToolCallStream('emit_result', JSON.stringify('{"value":{"count":11,},}')),
    // 5. Repaired trailing-comma payload leaking BYOK credential must still be rejected
    openAiToolCallStream('emit_result', `{"value":{"count":1,"note":"${secretKey}",},}`),
    // 6. Repaired trailing-comma payload with sensitive field name must still be rejected
    openAiToolCallStream(
      'emit_result',
      '{"value":{"count":1,"OPENROUTER_API_KEY":"not-returned",},}',
    ),
    // 7. Genuinely truncated JSON must NOT fabricate missing closing braces
    openAiToolCallStream('emit_result', '{"value":{"count":12'),
  ];
  const gateway = createModelGateway({
    async fetch() {
      const next = queued.shift();
      assert.ok(next, 'unexpected extra fetch');
      return next;
    },
  });
  gateway.setByok({ provider: 'deepseek', modelId: 'deepseek-flash', apiKey: secretKey });

  assert.deepEqual(
    (await gateway.generate({ prompt: 'trailing', schema: richSchema, attempts: 1 })).value,
    { title: '对比', content: '写着"NULL"', options: ['选"甲"', '选"乙"'] },
  );

  assert.deepEqual(
    (await gateway.generate({ prompt: 'quotes', schema: richSchema, attempts: 1 })).value,
    {
      title: '3" 管道',
      content: '比如把"score", "rank": 都算进去',
      options: ['把"左表", "右表"全保留', '只保留匹配行'],
    },
  );

  assert.deepEqual((await gateway.generate({ ...request, attempts: 1 })).value, { count: 9 });
  assert.deepEqual((await gateway.generate({ ...request, attempts: 1 })).value, { count: 11 });

  await assert.rejects(gateway.generate({ ...request, attempts: 1 }), (error: unknown) => {
    assert.ok(error instanceof ModelGenerationError);
    assert.deepEqual(error.reasons, ['structured output contains a [sensitive-field]']);
    assert.equal(JSON.stringify(error.reasons).includes(secretKey), false);
    return true;
  });

  await assert.rejects(gateway.generate({ ...request, attempts: 1 }), (error: unknown) => {
    assert.ok(error instanceof ModelGenerationError);
    assert.ok(error.reasons.some((reason) => reason.includes('[sensitive-field]')));
    assert.equal(JSON.stringify(error.reasons).includes('OPENROUTER_API_KEY'), false);
    return true;
  });

  await assert.rejects(gateway.generate({ ...request, attempts: 1 }), (error: unknown) => {
    assert.ok(error instanceof ModelGenerationError);
    assert.deepEqual(error.reasons, [
      'emit_result arguments were malformed JSON; ensure valid JSON string escaping without unescaped double quotes',
    ]);
    return true;
  });
});

test('deepseek SSE stream repairs missing commas between properties and array elements without leaking credentials', async () => {
  const secretKey = 'sk-deepseek-round4-secret';
  const multiSchema = Type.Object(
    {
      count: Type.Integer(),
      title: Type.String({ minLength: 1 }),
      items: Type.Array(
        Type.Object({ name: Type.String({ minLength: 1 }) }, { additionalProperties: false }),
      ),
      tags: Type.Array(Type.String({ minLength: 1 })),
    },
    { additionalProperties: false },
  );
  const queued = [
    // 1. Missing commas after primitive, string, adjacent objects, and newline-separated array strings
    openAiToolCallStream(
      'emit_result',
      '{"value":{"count":2\n"title":"对比""items":[{"name":"甲"}\n{"name":"乙"}],"tags":["一"\n"二"]}}',
    ),
    // 2. Missing-comma payload echoing BYOK credential must still be rejected
    openAiToolCallStream(
      'emit_result',
      `{"value":{"count":2\n"title":"${secretKey}"\n"items":[{"name":"甲"}],"tags":["一"]}}`,
    ),
    // 3. Truncated missing-comma payload must NOT fabricate closing braces
    openAiToolCallStream('emit_result', '{"value":{"count":2\n"title":"未闭合'),
  ];
  const gateway = createModelGateway({
    async fetch() {
      const next = queued.shift();
      assert.ok(next, 'unexpected extra fetch');
      return next;
    },
  });
  gateway.setByok({ provider: 'deepseek', modelId: 'deepseek-flash', apiKey: secretKey });

  assert.deepEqual(
    (await gateway.generate({ prompt: 'missing commas', schema: multiSchema, attempts: 1 })).value,
    { count: 2, title: '对比', items: [{ name: '甲' }, { name: '乙' }], tags: ['一', '二'] },
  );

  await assert.rejects(
    gateway.generate({ prompt: 'missing comma secret', schema: multiSchema, attempts: 1 }),
    (error: unknown) => {
      assert.ok(error instanceof ModelGenerationError);
      assert.deepEqual(error.reasons, ['structured output contains a [sensitive-field]']);
      assert.equal(JSON.stringify(error.reasons).includes(secretKey), false);
      return true;
    },
  );

  await assert.rejects(
    gateway.generate({ prompt: 'truncated', schema: multiSchema, attempts: 1 }),
    (error: unknown) => {
      assert.ok(error instanceof ModelGenerationError);
      assert.deepEqual(error.reasons, [
        'emit_result arguments were malformed JSON; ensure valid JSON string escaping without unescaped double quotes',
      ]);
      return true;
    },
  );
});

test('systemPrompt reminds model to use Chinese quotes and teacherCorrectionInstructions gives targeted hints', async () => {
  const { gateway, setResponses } = createFauxModelGateway();
  gateway.setByok(byok);
  let systemContent = '';
  setResponses([
    (context) => {
      const sys = context.messages.find(({ role }) => role === 'system');
      systemContent = JSON.stringify(sys?.content ?? '');
      return result({ count: 1 });
    },
  ]);
  await gateway.generate({ ...request, attempts: 1 });
  assert.match(systemContent, /「」/);
  assert.match(systemContent, /“”/);

  const panelHint = teacherCorrectionInstructions([
    'model_invalid_output: invalid structured output at $.panels: too many items',
  ]);
  assert.match(panelHint, /板书数量超过上限/);

  const askHint = teacherCorrectionInstructions([
    'model_invalid_output: invalid structured output at $.next_ask: missing required field',
  ]);
  assert.match(askHint, /交权提问/);

  const lengthHint = teacherCorrectionInstructions([
    'model_invalid_output: invalid structured output at $.panels[0].content: string is too long',
  ]);
  assert.match(lengthHint, /超出字数上限/);
  assert.match(lengthHint, /500/);
  assert.match(lengthHint, /80/);

  const closeHint = teacherCorrectionInstructions(['close the lesson without handing off again']);
  assert.match(closeHint, /必须省略 next_ask/);

  const bindingHint = teacherCorrectionInstructions([
    'numeric binding at $.panels[0].content: undeclared key or malformed template',
  ]);
  assert.match(bindingHint, /bindings/);
});

test('empty emit_result recovers fenced JSON from text content or reports a clean empty-arguments diagnostic', async () => {
  const { gateway, setResponses } = createFauxModelGateway();
  gateway.setByok(byok);
  setResponses([
    // Pure empty emit_result with prose text -> clean empty-arguments diagnostic
    fauxAssistantMessage(
      [{ type: 'text', text: 'Here is my reasoning.' }, fauxToolCall('emit_result', {})],
      { stopReason: 'toolUse' },
    ),
    // Empty emit_result accompanied by fenced JSON text -> safe recovery
    fauxAssistantMessage(
      [
        { type: 'text', text: '```json\n{"value":{"count":5}}\n```' },
        fauxToolCall('emit_result', {}),
      ],
      { stopReason: 'toolUse' },
    ),
    // Empty emit_result accompanied by fenced JSON leaking the BYOK key -> rejected as sensitive
    fauxAssistantMessage(
      [
        { type: 'text', text: `{"value":{"count":5,"note":"${key}"}}` },
        fauxToolCall('emit_result', {}),
      ],
      { stopReason: 'toolUse' },
    ),
    // Truncated output hitting maxTokens
    fauxAssistantMessage(fauxToolCall('emit_result', {}), { stopReason: 'length' }),
  ]);

  await assert.rejects(gateway.generate({ ...request, attempts: 1 }), (error: unknown) => {
    assert.ok(error instanceof ModelGenerationError);
    assert.deepEqual(error.reasons, [
      'emit_result arguments were empty; pass the complete structured result inside the required value field',
    ]);
    return true;
  });

  assert.deepEqual((await gateway.generate({ ...request, attempts: 1 })).value, { count: 5 });

  await assert.rejects(gateway.generate({ ...request, attempts: 1 }), (error: unknown) => {
    assert.ok(error instanceof ModelGenerationError);
    assert.deepEqual(error.reasons, ['structured output contains a [sensitive-field]']);
    return true;
  });

  await assert.rejects(gateway.generate({ ...request, attempts: 1 }), (error: unknown) => {
    assert.ok(error instanceof ModelGenerationError);
    assert.deepEqual(error.reasons, [
      'emit_result output was truncated at the token limit; return a shorter, valid JSON object',
    ]);
    return true;
  });
});

test('teacher tool instructions discourage trivial arithmetic and recommend panel bindings', () => {
  const instructions = teacherToolInstructions([calcVerifyTeacherTool], 2);
  assert.match(instructions, /bindings/);
  assert.match(instructions, /口算|简单/);
  assert.match(calcVerifyTeacherTool.description, /bindings/);
  assert.match(calcVerifyTeacherTool.description, /trivial/i);
});

test('syntaxRetries: 1 retries malformed emit_result JSON without consuming attempts or retrying schema/credential failures', async () => {
  const { gateway, setResponses, state } = createFauxModelGateway();
  gateway.setByok(byok);
  const rawSecret = 'raw-syntax-retry-secret';
  const malformed = fauxAssistantMessage(
    {
      ...fauxToolCall('emit_result', {}),
      argumentsError: `Unexpected end of JSON input\n\nReceived arguments:\n{"value":{"count":1,"note":"${rawSecret}`,
    },
    { stopReason: 'toolUse' },
  );

  // 1. syntaxRetries: 1 with attempts: 1 recovers from malformed_json on next call with safe toolResult
  let retryMessages = '';
  setResponses([
    malformed,
    (context) => {
      retryMessages = JSON.stringify(context.messages);
      return result({ count: 4 });
    },
  ]);
  const recovered = await gateway.generate({ ...request, attempts: 1, syntaxRetries: 1 });
  assert.deepEqual(recovered.value, { count: 4 });
  assert.equal(state.callCount, 2);
  assert.match(retryMessages, /emit_result arguments were malformed JSON/);
  assert.match(retryMessages, /「」/);
  assert.equal(retryMessages.includes(rawSecret), false);
  assert.equal(retryMessages.includes('argumentsError'), false);

  // 2. syntaxRetries: 1 stops after 1 inner syntax retry + 1 failed attempt (2 calls total) when both are malformed
  const beforeDouble = state.callCount;
  setResponses([malformed, malformed, result({ count: 9 })]);
  await assert.rejects(
    gateway.generate({ ...request, attempts: 1, syntaxRetries: 1 }),
    (error: unknown) => {
      assert.ok(error instanceof ModelGenerationError);
      assert.equal(error.code, 'model_invalid_output');
      assert.match(error.reasons[0] ?? '', /emit_result arguments were malformed JSON/);
      return true;
    },
  );
  assert.equal(state.callCount - beforeDouble, 2);

  // 3. syntaxRetries: 1 does NOT retry normal schema validation errors when attempts: 1
  const beforeSchema = state.callCount;
  setResponses([result({ count: 'bad' }), result({ count: 5 })]);
  await assert.rejects(
    gateway.generate({ ...request, attempts: 1, syntaxRetries: 1 }),
    failure('model_invalid_output'),
  );
  assert.equal(state.callCount - beforeSchema, 1);

  // 4. syntaxRetries: 1 does NOT retry or leak credentials when malformed JSON echoes the BYOK key
  const beforeCred = state.callCount;
  setResponses([
    fauxAssistantMessage(
      {
        ...fauxToolCall('emit_result', {}),
        argumentsError: `Unexpected end of JSON input\n\nReceived arguments:\n{"value":{"note":"${key}`,
      },
      { stopReason: 'toolUse' },
    ),
    result({ count: 6 }),
  ]);
  await assert.rejects(
    gateway.generate({ ...request, attempts: 1, syntaxRetries: 1 }),
    (error: unknown) => {
      assert.ok(error instanceof ModelGenerationError);
      assert.deepEqual(error.reasons, ['structured output contains a [sensitive-field]']);
      assert.equal(JSON.stringify(error.reasons).includes(key), false);
      return true;
    },
  );
  assert.equal(state.callCount - beforeCred, 1);

  // 5. syntaxRetries: 0 (default) preserves exact 1-call failure behavior on malformed_json
  const beforeDefault = state.callCount;
  setResponses([malformed, result({ count: 7 })]);
  await assert.rejects(
    gateway.generate({ ...request, attempts: 1 }),
    failure('model_invalid_output'),
  );
  assert.equal(state.callCount - beforeDefault, 1);

  // 6. Out-of-range syntaxRetries is rejected as model_invalid_options
  await assert.rejects(
    gateway.generate({
      ...request,
      attempts: 1,
      syntaxRetries: 2 as unknown as 0 | 1,
    }),
    failure('model_invalid_options'),
  );
});
