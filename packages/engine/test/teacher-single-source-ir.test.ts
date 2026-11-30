import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compileTeacherTurn,
  createTeacherPlanner,
  type TeacherTurnOutput,
} from '../src/teacher.js';
import { normalizeTeacherTurn } from '../src/teacher-semantics.js';
import { answeredContext, fauxResult, localFaux, openingContext } from './teacher-scene-fixture.js';

test('non-math boards without bindings allow literal double-brace template syntax like {{user_input}}', () => {
  const turn: TeacherTurnOutput = {
    stage: 'i_do',
    say: ['这里的 {{user_input}} 只是普通占位符，不是数学绑定。'],
    board: {
      title: 'Prompt 模板对比',
      content: '把用户输入填进 `{{user_input}}`，系统再按规则判断是否需要调用外部工具。',
    },
    ask: '只靠填模板，能查到今天的实时航班吗？',
  };
  const compiled = compileTeacherTurn(openingContext, turn);
  assert.equal(compiled.ok, true);
  if (!compiled.ok) return;
  const board = compiled.actions.find((a) => a.type === 'board');
  assert.ok(board && board.type === 'board');
  assert.ok(board.content.includes('{{user_input}}'));
});

test('bindings synchronize board prose, formula, say[], and diagram.spec value_binding from one source', async () => {
  const faux = localFaux();
  const turn: TeacherTurnOutput = {
    stage: 'i_do',
    say: ['健康人群有 {{healthy}} 人。'],
    board: {
      title: '筛查结果分布',
      bindings: [
        { key: 'total', expression: '10000' },
        { key: 'infected', expression: '100' },
        { key: 'healthy', expression: '{{total}} - {{infected}}' },
        { key: 'tp', expression: '99' },
      ],
      content: '总样本 {{total}} 人中，健康 {{healthy}} 人，真阳性 {{tp}} 人。',
      formula: '{{total}} - {{infected}} = {{healthy}}',
    },
    diagram: {
      title: '筛查人数柱图',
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
    ask: '假警报大概会有多少人？',
  };
  faux.setResponses([fauxResult(turn)]);
  const result = await createTeacherPlanner(faux.gateway, [])(openingContext, []);
  assert.ok(result.ok, result.ok ? undefined : JSON.stringify(result));
  const board = result.actions.find((a) => a.type === 'board');
  const graph = result.actions.find((a) => a.type === 'graph');
  const speak = result.actions.find((a) => a.type === 'speak');
  assert.ok(board && board.type === 'board');
  assert.equal(board.formula, '10000 - 100 = 9900');
  assert.ok(graph && graph.type === 'graph');
  assert.ok(graph.svg_markup.includes('9900人'));
  assert.ok(graph.svg_markup.includes('99人'));
  assert.equal(speak && speak.type === 'speak' ? speak.text : '', '健康人群有 9900 人。');
});

test('unguarded mark_unverified backdoor is still rejected while verified_keypoint in we_do is silently ignored', () => {
  const smuggledUnverified = {
    stage: 'we_do',
    say: ['我们先换到下一个要点。'],
    mark_unverified: true,
    ask: '循环里动作执行完后下一步做什么？',
  };
  const normalized = normalizeTeacherTurn(smuggledUnverified);
  assert.equal((normalized as Record<string, unknown>).mark_unverified, true);
  const blockedUnverified = compileTeacherTurn(answeredContext, normalized);
  assert.equal(blockedUnverified.ok, false);
  assert.ok(
    blockedUnverified.reasons.some((reason) => reason.includes('unexpected field')),
    blockedUnverified.reasons.join('\n'),
  );
});
