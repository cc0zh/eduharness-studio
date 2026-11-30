import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Value } from '@sinclair/typebox/value';
import { createFauxModelGateway } from '../src/models.js';
import { createTeacherPlanner, teacherTurnPolicy } from '../src/teacher.js';
import { LessonBasisSchema } from '../src/teacher-protocol.js';
import { normalizeLessonOpening, normalizeTeacherTurn } from '../src/teacher-semantics.js';
import {
  answeredContext,
  fauxResult,
  localFaux,
  openingContext,
  scene,
} from './teacher-scene-fixture.js';

function noisyScene() {
  const valid = scene('we_do');
  return {
    ...valid,
    ordinary_note: 'not part of the scene',
    insert_keypoint: null,
    verified_keypoint: '   ',
    board: { ...valid.board, formula: '', weight: 0.7 },
    diagram: {},
    hint: null,
    choices: ['第一种', '第二种', '第三种', '第四种', '不保留第五种'],
    done: false,
  };
}

test('syntax cleanup drops empty optional values and harmless extras, preserving the first four choices', async () => {
  const stuckContext = {
    ...answeredContext,
    input: { kind: 'answer' as const, ask_step_id: 10, text: '我没懂' },
  };
  const noisy = noisyScene();
  const { schema } = teacherTurnPolicy(stuckContext);
  assert.equal(Value.Check(schema, noisy), false);
  const normalized = normalizeTeacherTurn(noisy);
  assert.ok(Value.Check(schema, normalized));
  assert.deepEqual(normalized, {
    stage: 'we_do',
    say: noisy.say,
    board: { title: '积木', content: '让积木两两站在一起。', highlight: '两两' },
    ask: noisy.ask,
    choices: noisy.choices.slice(0, 4),
  });
  const faux = localFaux();
  faux.setResponses([fauxResult(noisyScene())]);
  const plan = await createTeacherPlanner(faux.gateway, [])(stuckContext, []);
  assert.ok(plan.ok);
  assert.deepEqual(plan.trace.guardrails, []);
  const ask = plan.actions.at(-1);
  assert.ok(ask?.type === 'ask' && ask.mode === 'choice');
  assert.deepEqual(ask.options?.map(({ label }) => label).sort(), noisy.choices.slice(0, 4).sort());
  assert.equal(faux.state.callCount, 1);
});

test('cleanup does not drop reserved legacy fields, embedded SVG, or missing required say', () => {
  const { schema } = teacherTurnPolicy(openingContext);
  const valid = scene('i_do');
  for (const invalid of [
    { ...valid, panels: [] },
    { ...valid, resolution: { text: 'x', conclusion: 'y' } },
    { ...valid, actions: [] },
    { ...valid, say: [] },
    { ...valid, board: { title: 'x', content: '  ' } },
    {
      ...valid,
      diagram: { diagram_kind: 'geometry', description: '画坐标线', svg_markup: '<svg/>' },
    },
  ])
    assert.equal(Value.Check(schema, normalizeTeacherTurn(invalid)), false);
});

test('before discarding keys or clipping choices, raw credentials are rejected without echo', async () => {
  const credential = 'unit-only-faux-reflected-key';
  const fieldSecret = 'hidden-faux-secret';
  const faux = localFaux(credential);
  const value = scene('i_do');
  const noisy = { ...value, ordinary_note: 'drop' };
  faux.setResponses([
    fauxResult({ ...noisy, ignored: { fake_api_key: fieldSecret } }),
    fauxResult({ ...value, say: [`反射的值 ${credential}`] }),
    fauxResult({ ...value, board: { title: 'x', content: `反射的值 ${credential}` } }),
  ]);
  const plan = await createTeacherPlanner(faux.gateway, [])(openingContext, []);
  assert.equal(plan.ok, false);
  assert.equal(faux.state.callCount, 3);
  assert.deepEqual(
    plan.trace.guardrails.map(({ attempt }) => attempt),
    [1, 2, 3],
  );
  const serialized = JSON.stringify(plan);
  assert.match(serialized, /sensitive-field/);
  assert.doesNotMatch(serialized, /unit-only-faux-reflected-key|hidden-faux-secret|fake_api_key/);
});

test('configured environment and transient BYOK credentials are both blocked even inside valid board text', async () => {
  const envKey = 'offline-faux-env-reflection-sentinel';
  const byokKey = 'offline-faux-byok-reflection-sentinel';
  const faux = createFauxModelGateway({
    provider: 'faux',
    modelId: 'faux-1',
    readEnv: (name) => (name === 'STUDIO_FAUX_API_KEY' ? envKey : undefined),
  });
  assert.equal((await faux.gateway.getStatus()).source, 'env');
  assert.ok(faux.gateway.setByok({ provider: 'faux', modelId: 'faux-1', apiKey: byokKey }));
  assert.equal((await faux.gateway.getStatus()).source, 'byok');
  const valid = scene('i_do');
  const reflected = (key: string) =>
    fauxResult({ ...valid, board: { title: '积木', content: `反射 ${key}` } });
  faux.setResponses([reflected(envKey), reflected(byokKey), fauxResult(valid)]);
  const accepted = await createTeacherPlanner(faux.gateway, [])(openingContext, []);
  assert.ok(accepted.ok);
  assert.equal(faux.state.callCount, 3);
  assert.ok(
    accepted.trace.guardrails.every(({ reasons }) =>
      reasons.join(' ').includes('[sensitive-field]'),
    ),
  );
  const serialized = JSON.stringify(accepted);
  assert.equal(serialized.includes(envKey), false);
  assert.equal(serialized.includes(byokKey), false);
});

test('normalizeLessonOpening omits blank basis objects after stripping empty optional fields', () => {
  const valid = scene('i_do');
  for (const basis of [
    { objective: '', examples: [] },
    { objective: '   ', examples: null, misconceptions: [], sources: [] },
    { examples: '', misconceptions: null },
  ]) {
    const normalized = normalizeLessonOpening({
      keypoints: [],
      basis,
      opening: valid,
    }) as Record<string, unknown>;
    assert.equal('basis' in normalized, false, JSON.stringify(normalized));
  }
  const kept = normalizeLessonOpening({
    keypoints: [],
    basis: {
      objective: '理解辛普森悖论',
      examples: [],
      misconceptions: null,
      sources: [{ id: 's1', title: '例题', url: '', snippet: '摘要' }],
    },
    opening: valid,
  }) as { basis?: unknown };
  assert.ok(Value.Check(LessonBasisSchema, kept.basis));
  assert.deepEqual(kept.basis, {
    objective: '理解辛普森悖论',
    sources: [{ id: 's1', title: '例题', snippet: '摘要' }],
  });
  const partial = normalizeLessonOpening({
    keypoints: [],
    basis: { objective: '', examples: ['真实案例'] },
    opening: valid,
  }) as { basis?: unknown };
  assert.equal(Value.Check(LessonBasisSchema, partial.basis), false);
});

test('normalizeLessonOpening hoists top-level ask only when opening.ask is missing', () => {
  const valid = scene('i_do');
  const { ask, ...withoutAsk } = valid;
  const hoisted = normalizeLessonOpening({
    keypoints: [],
    opening: withoutAsk,
    ask,
  }) as { opening: unknown; ask?: unknown };
  assert.equal('ask' in hoisted, false);
  const { schema } = teacherTurnPolicy(openingContext);
  assert.ok(Value.Check(schema, hoisted.opening));
  assert.equal((hoisted.opening as { ask?: unknown }).ask, ask);

  const untouched = normalizeLessonOpening({
    keypoints: [],
    opening: valid,
    ask: '顶层重复问题',
  }) as { opening: { ask?: unknown }; ask?: unknown };
  assert.equal(untouched.opening.ask, valid.ask);
  assert.equal(untouched.ask, '顶层重复问题');
});
