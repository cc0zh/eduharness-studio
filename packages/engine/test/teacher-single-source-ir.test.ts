import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compileTeacherTurn,
  createTeacherPlanner,
  type TeacherTurnOutput,
} from '../src/teacher.js';
import { answeredContext, fauxResult, localFaux, openingContext } from './teacher-scene-fixture.js';

test('non-math panels without bindings allow literal double-brace template syntax like {{user_input}}', () => {
  const turn: TeacherTurnOutput = {
    diagnosis: {
      status: 'opening',
      summary: '切入 Agent 模板',
      strategy: '用真实 Prompt 模板对比',
    },
    panels: [
      {
        title: 'Prompt 模板对比',
        content: '把用户输入填进 `{{user_input}}`，系统再按规则判断是否需要调用外部工具。',
        voiceover: '这里的 {{user_input}} 只是普通占位符，不是数学绑定。',
      },
    ],
    next_ask: { prompt: '只靠填模板，能查到今天的实时航班吗？' },
  };
  const compiled = compileTeacherTurn(openingContext, turn);
  assert.equal(compiled.ok, true);
  if (!compiled.ok) return;
  const board = compiled.actions.find((a) => a.type === 'board');
  assert.ok(board && board.type === 'board');
  assert.ok(board.content.includes('{{user_input}}'));
});

test('bindings synchronize prose, formula, voiceover, and diagram.spec value_binding from one source', async () => {
  const faux = localFaux();
  const turn: TeacherTurnOutput = {
    diagnosis: {
      status: 'opening',
      summary: '贝叶斯筛查样本分布',
      strategy: '同源绑定样本数与柱图',
    },
    panels: [
      {
        title: '筛查结果分布',
        bindings: [
          { key: 'total', expression: '10000' },
          { key: 'infected', expression: '100' },
          { key: 'healthy', expression: '{{total}} - {{infected}}' },
          { key: 'tp', expression: '99' },
        ],
        content: '总样本 {{total}} 人中，健康 {{healthy}} 人，真阳性 {{tp}} 人。',
        formula: '{{total}} - {{infected}} = {{healthy}}',
        voiceover: '健康人群有 {{healthy}} 人。',
        diagram: {
          diagram_kind: 'distribution',
          description: '对比健康与真阳性人数',
          spec: {
            kind: 'distribution',
            items: [
              { label: '健康', value_binding: 'healthy' },
              { label: '真阳性', value_binding: 'tp', highlight: true },
            ],
            unit: '人',
          },
        },
      },
    ],
    next_ask: { prompt: '假警报大概会有多少人？' },
  };
  faux.setResponses([fauxResult(turn)]);
  const result = await createTeacherPlanner(faux.gateway, [])(openingContext, []);
  assert.ok(result.ok);
  const graph = result.actions.find((a) => a.type === 'graph');
  assert.ok(graph && graph.type === 'graph');
  assert.ok(graph.svg_markup.includes('9900人'));
  assert.ok(graph.svg_markup.includes('99人'));
  assert.equal(graph.formula, '10000 - 100 = 9900');
});

test('a substantive answer can resolve a keypoint or mark it unverified without waiting for a verify tag', () => {
  const masteredTurn: TeacherTurnOutput = {
    diagnosis: {
      status: 'mastered',
      summary: '学生已准确说明核心判据',
      strategy: '过关进入下一要点',
    },
    resolution: {
      text: '你已经准确说出了两处硬缺口。',
      conclusion: '单轮问答缺少实时数据通道与外部动作能力。',
    },
    panels: [
      {
        title: '进入下一要点',
        content: '接下来看 Agent 如何把感知、思考、行动串成循环。',
      },
    ],
    next_ask: { prompt: '这个循环里哪一步负责读取工具返回？' },
  };
  const passed = compileTeacherTurn(answeredContext, masteredTurn);
  assert.equal(passed.ok, true);
  if (passed.ok) {
    assert.ok(passed.actions.some((a) => a.type === 'keypoint_complete'));
  }

  const unverifiedTurn: TeacherTurnOutput = {
    diagnosis: {
      status: 'misconception',
      summary: '同一要点连续卡壳',
      strategy: '记未验证并推进下一要点',
    },
    mark_unverified: true,
    panels: [
      {
        title: '先换到下一个要点',
        content: '这个要点暂记未验证，我们从循环结构继续看。',
      },
    ],
    next_ask: { prompt: '循环里动作执行完后下一步做什么？' },
  };
  const advanced = compileTeacherTurn(answeredContext, unverifiedTurn);
  assert.equal(advanced.ok, true);
  if (advanced.ok) {
    assert.ok(advanced.actions.some((a) => a.type === 'keypoint_unverified'));
  }
});
