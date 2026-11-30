import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createCourseBlueprintPlanner,
  createCourseLessonPlanner,
  validateLessonMaterial,
} from '../src/course.js';
import type { CourseBlueprint, LessonRef } from '../src/protocol.js';
import {
  fauxNativeCall,
  fauxResult,
  localFaux,
  offeredToolNames,
  scene,
} from './teacher-scene-fixture.js';

const course: CourseBlueprint = {
  id: 'course-test',
  title: '贝叶斯检测',
  topic: '贝叶斯检测',
  units: [
    {
      id: 'unit-1',
      title: '条件概率',
      lessons: [
        {
          id: 'lesson-2',
          title: '阳性预测值',
          summary: '比较阳性预测值和基数率。',
          depth: 'application',
          status: 'ready',
        },
      ],
    },
  ],
};

const lesson: LessonRef = course.units[0].lessons[0];

function draft() {
  return {
    keypoints: [
      { id: 'base-rate', title: '基数率', objective: '辨认患病率。', depth: 'intuition' },
      {
        id: 'positive-value',
        title: '阳性预测值',
        objective: '计算阳性后的概率。',
        depth: 'application',
      },
    ],
    opening: {
      ...scene('i_do'),
      say: ['假阳性也会进入阳性组，我们先用一个小例子看清它们的关系。'],
      board: { title: '筛查结果', content: '先分清患病与阳性。' },
      ask: '阳性者中有多少真正患病？',
    },
  };
}

test('lazy lesson retries a fabricated student quote in opening before materializing or unlocking it', async () => {
  const faux = localFaux();
  const valid = draft();
  faux.setResponses([
    fauxResult({
      ...valid,
      opening: {
        ...valid.opening,
        say: ['学生：「我觉得肯定是 99%」，我们来算一下。'],
      },
    }),
    (request) => {
      assert.deepEqual(offeredToolNames(request.messages), ['emit_result']);
      const prompt = String(request.messages.find(({ role }) => role === 'user')?.content);
      assert.match(prompt, /fabricated student quote is forbidden/);
      assert.doesNotMatch(prompt, /我觉得肯定是 99%/);
      return fauxResult(valid);
    },
  ]);
  const result = await createCourseLessonPlanner(
    faux.gateway,
    {},
  )({ course, lesson, previousKeypoints: [] });
  assert.equal(faux.state.callCount, 2);
  assert.match(
    result.material.openingEvidence?.guardrails[0]?.reasons.join(' ') ?? '',
    /fabricated student quote/,
  );
  assert.equal(result.material.openingEvidence?.stage, 'i_do');
  assert.equal(result.material.script.actions.at(-1)?.type, 'ask');
  assert.equal(result.material.script.actions[0].type, 'board');
});

test('lazy opening uses the pruned opening contract on the first request and correction', async () => {
  const faux = localFaux();
  const invalid = draft();
  const secretValue = 'faux-course-output-secret';
  const prompts: string[] = [];
  faux.setResponses([
    (request) => {
      prompts.push(String(request.messages.find(({ role }) => role === 'user')?.content));
      return fauxResult({
        ...invalid,
        authorization: secretValue,
        opening: {
          ...invalid.opening,
          choices: ['高', '低'],
          insert_keypoint: {
            id: 'prerequisite',
            title: '认出阳性',
            objective: '识别阳性的样本。',
            depth: 'intuition',
          },
        },
      });
    },
    (request) => {
      prompts.push(String(request.messages.find(({ role }) => role === 'user')?.content));
      const good = draft();
      return fauxResult({
        ...good,
        opening: {
          ...good.opening,
          unused: 'discard me',
          board: { ...good.opening.board, formula: '  ' },
        },
      });
    },
  ]);
  const { material } = await createCourseLessonPlanner(
    faux.gateway,
    {},
  )({ course, lesson, previousKeypoints: [] });
  for (const prompt of prompts) {
    assert.match(prompt, /ONLY top-level keys keypoints/);
    assert.match(prompt, /say：1–4 项列表/);
    const contract = prompt.split('\n上次提交')[0];
    assert.doesNotMatch(contract, /insert_keypoint|verified_keypoint|keypoint_complete|checkpoint/);
    assert.equal(prompt.includes(secretValue), false);
    assert.doesNotMatch(prompt, /authorization/);
  }
  assert.doesNotMatch(prompts[0], /违约原因/);
  assert.match(prompts[1], /\$\.opening\.choices: unexpected field/);
  assert.match(prompts[1], /\$\.opening\.insert_keypoint: unexpected field/);
  assert.match(prompts[1], /\[sensitive-field\]/);
  assert.ok(validateLessonMaterial(material));
  assert.equal(faux.state.callCount, 2);
});

test('lazy opening grants exactly one calculator call per numeric correction and stores the bounded evidence', async () => {
  const { gateway, setResponses, state } = localFaux();
  const input = draft();
  const opening = (
    content: string,
    formula: string,
    bindings?: { key: string; expression: string }[],
  ) =>
    fauxResult({
      ...input,
      opening: {
        ...input.opening,
        board: { title: '筛查结果', content, formula, ...(bindings ? { bindings } : {}) },
      },
    });
  const initialCalc = fauxNativeCall('calc_verify', { expression: '1 + 2' });
  const first = 'numeric arithmetic at $.opening.board.content: calc_verify gives 3, not 4';
  const second = 'numeric arithmetic at $.opening.board.formula: calc_verify gives 125, not 126';
  setResponses([
    initialCalc,
    initialCalc,
    opening('观察 1+2=4。', '1+2=3'),
    (request) => {
      assert.deepEqual(offeredToolNames(request.messages), ['emit_result', 'calc_verify']);
      assert.ok(JSON.stringify(request.messages).includes(first));
      return fauxNativeCall('calc_verify', { expression: '  1e3 / 8 ', format: 'fraction' });
    },
    (request) => {
      assert.deepEqual(offeredToolNames(request.messages), ['emit_result']);
      return opening('约分。', '1e3 / 8 = 126');
    },
    (request) => {
      assert.deepEqual(offeredToolNames(request.messages), ['emit_result', 'calc_verify']);
      const prompt = JSON.stringify(request.messages);
      assert.ok(prompt.includes(second));
      assert.ok(!prompt.includes(first));
      return fauxNativeCall('calc_verify', { expression: 'C(5, 2)' });
    },
    (request) => {
      assert.deepEqual(offeredToolNames(request.messages), ['emit_result']);
      return opening('这一组有 {{count}} 个组合。', 'C(5,2)={{count}}', [
        { key: 'count', expression: 'C(5,2)' },
      ]);
    },
  ]);
  const { material } = await createCourseLessonPlanner(
    gateway,
    {},
  )({ course, lesson, previousKeypoints: [] });
  assert.ok(validateLessonMaterial(material));
  assert.equal(
    material.script.actions.find((action) => action.type === 'board')?.content,
    '这一组有 10 个组合。',
  );
  assert.equal(state.callCount, 7);
  assert.deepEqual(
    material.openingEvidence?.tools?.map(({ result }) => (result as { value: number }).value),
    [3, 3, 125, 10],
  );
});

test('stored opening failures remain valid bounded X-Ray evidence', async () => {
  const faux = localFaux();
  const output = draft();
  faux.setResponses([
    fauxResult({
      ...output,
      opening: {
        ...output.opening,
        board: { title: '筛查结果', content: '板书'.repeat(100) },
      },
    }),
    fauxResult(output),
  ]);
  const { material } = await createCourseLessonPlanner(
    faux.gateway,
    {},
  )({ course, lesson, previousKeypoints: [] });
  const reasons = material.openingEvidence?.guardrails[0]?.reasons ?? [];
  assert.ok(reasons.length > 0 && reasons.length <= 20);
  assert.match(reasons.join(' '), /board\.content: string is too long/);
  assert.ok(validateLessonMaterial(material));
  assert.equal(faux.state.callCount, 2);
});

test('live planning rejects five points and accepts four genuine, distinct points after correction', async () => {
  const faux = localFaux();
  const output = draft();
  const four = [
    ...output.keypoints,
    {
      id: 'false-positive',
      title: '估算假阳性',
      objective: '比较阳性人数与假阳性人数。',
      depth: 'application',
    },
    {
      id: 'new-population',
      title: '对比另一人群',
      objective: '解释基数率改变后的筛查结果。',
      depth: 'theory',
    },
  ];
  const duplicate = [...four.slice(0, 3), { ...four[3], title: ` ${four[0].title}。` }];
  faux.setResponses([
    fauxResult({
      ...output,
      keypoints: [
        ...four,
        { id: 'fifth', title: '复查', objective: '复查结果。', depth: 'application' },
      ],
    }),
    fauxResult({ ...output, keypoints: duplicate }),
    fauxResult({ ...output, keypoints: four }),
  ]);
  const { material } = await createCourseLessonPlanner(
    faux.gateway,
    {},
  )({ course, lesson, previousKeypoints: [] });
  assert.equal(faux.state.callCount, 3);
  assert.deepEqual(
    material.script.keypoints.map(({ id }) => id),
    four.map(({ id }) => id),
  );
  const [overLimit, repeated] = material.openingEvidence?.guardrails ?? [];
  assert.match(overLimit?.reasons.join(' ') ?? '', /keypoints: too many items/);
  assert.match(repeated?.reasons.join(' ') ?? '', /distinct/);
  assert.equal(material.basis, undefined);
});

test('course blueprint planner strips harmless extra properties while keeping sensitive and reserved checks', async () => {
  const faux = localFaux();
  const unit1 = {
    id: 'u1',
    title: '直观理解',
    lessons: [
      {
        id: 'l1',
        title: '一步步下山',
        summary: '用一维曲线理解步长与斜率。',
        depth: 'intuition',
        estimatedMinutes: 8,
      },
    ],
  };
  const unit2 = {
    title: '步长与震荡',
    objective: 'extra unit field from model',
    lessons: [
      {
        title: '学习率过大为何震荡',
        summary: '比较不同学习率下的更新轨迹。',
        depth: 'application',
      },
    ],
  };
  const outline: Parameters<typeof fauxResult>[0] = {
    title: '梯度下降入门',
    topic: 'extra top-level note',
    units: [unit1, unit2],
  };
  const answers = {
    topic: '梯度下降',
    foundation: 'familiar' as const,
    goal: 'apply' as const,
  };
  faux.setResponses([
    fauxResult({
      title: '梯度下降入门',
      units: [{ ...unit1, api_key: 'sk-fake-secret' }],
    }),
    fauxResult(outline),
  ]);
  const { blueprint } = await createCourseBlueprintPlanner(faux.gateway)('course-gd', answers);
  assert.equal(faux.state.callCount, 2);
  assert.equal(blueprint.title, '梯度下降入门');
  assert.equal(blueprint.units.length, 2);
  assert.equal(blueprint.units[1]?.title, '步长与震荡');

  faux.setResponses([
    fauxResult({
      title: '梯度下降入门',
      units: [{ ...unit1, svg_markup: '<svg/>' }],
    }),
    fauxResult(outline),
  ]);
  const second = await createCourseBlueprintPlanner(faux.gateway)('course-gd-2', answers);
  assert.equal(second.blueprint.units.length, 2);
  assert.equal(faux.state.callCount, 4);
});
