import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileTeacherTurn, type TeacherTurnOutput } from '../src/teacher.js';
import captures from './fixtures/teacher-numeric-live.json' with { type: 'json' };
import { answeredContext, scene } from './teacher-scene-fixture.js';

type Panel = TeacherTurnOutput['panels'][number];
const population = { key: 'healthy', expression: '10000-100' };
const repairs: Record<string, Partial<Panel>> = {
  'm25:4': {
    bindings: [population],
    content: '患病 100 人；健康人数 = {{healthy}}。',
    formula: String.raw`\text{健康人数}=10000-100={{healthy}}`,
    voiceover: '没有患病的是 {{healthy}} 人。',
  },
  'm25:26': {
    bindings: [population],
    content: '一万人只分两类：患病 100 人，健康 {{healthy}} 人。',
    formula: String.raw`\text{健康人数}=10000-10000\times 1\%={{healthy}}`,
    voiceover: '两组加起来正好是一万人。',
  },
  'm25:30': {
    bindings: [population],
    content: '患病 100 + 健康 {{healthy}} = 10000。',
    quoted_error: '患病 100 + 健康 9000 = 10000 ✘',
    voiceover: '两组合在一起，才是题目的一万人。',
  },
  'm25:41': {
    bindings: [population, { key: 'positive', expression: '90+891' }],
    content:
      '人数检查：100 + {{healthy}} = 10000。\n阳性中的概率之和：90/{{positive}} + 891/{{positive}} = 1。',
    formula: String.raw`P(\text{病}\mid+)=\frac{90}{ {{positive}} }\approx 9.17\%`,
  },
  'c2:31': {
    bindings: [
      { key: 'one', expression: '1' },
      { key: 'negative', expression: '-3' },
    ],
    content: 's→t 的直边权为 1。\ns→b→a→t 的边权依次是 {{one}}、{{negative}}、{{one}}。',
    formula: String.raw`\text{绕路总长}={{one}}+{{negative}}+{{one}}=?`,
  },
};

for (const { capture, boardSteps, panels, fault } of captures.failures) {
  test(`historical ${capture} boards ${boardSteps.join('/')} fail unchanged and accept a bound rewrite`, () => {
    const turn = { ...scene('clarifying'), panels };
    const rejected = compileTeacherTurn(answeredContext, turn);
    assert.ok(!rejected.ok);
    assert.ok(
      rejected.reasons.some((reason) => fault.every((part) => reason.includes(part))),
      rejected.reasons.join('\n'),
    );
    assert.ok(!('actions' in rejected));
    const repair = repairs[`${capture}:${boardSteps[0]}`];
    assert.ok(repair);
    const fixed = compileTeacherTurn(answeredContext, {
      ...turn,
      panels: [{ ...panels[0], ...repair }, ...panels.slice(1)],
    });
    assert.ok(fixed.ok, fixed.ok ? undefined : fixed.reasons.join('\n'));
    const actions = JSON.stringify(fixed.actions);
    assert.doesNotMatch(actions, /\{\{\w+\}\}|"bindings"|"quoted_error"/);
    if (repair.quoted_error) assert.ok(actions.includes(repair.quoted_error));
  });
}

for (const { capture, boardSteps, panels } of captures.cleanHistory) {
  test(`clean historical ${capture} boards ${boardSteps.join('/')} compile unchanged`, () => {
    const result = compileTeacherTurn(answeredContext, { ...scene('clarifying'), panels });
    assert.ok(result.ok, result.ok ? undefined : result.reasons.join('\n'));
    assert.deepEqual(
      result.actions
        .filter((action) => action.type === 'board')
        .map(({ content, formula }) => ({ content, formula })),
      panels.map(({ content, formula }: Panel) => ({ content, formula })),
    );
  });
}

test('SQL LEFT JOIN one-to-many row count and COUNT(*) vs COUNT(right.col) errors are audited', () => {
  // 1. One-to-many LEFT JOIN row amplification: 2 + 1 + 1 = 4, table total misstates 3 without '='.
  const wrongTableTotal = compileTeacherTurn(answeredContext, {
    ...scene('clarifying'),
    panels: [
      {
        title: '一对多 LEFT JOIN 行数核对',
        content: [
          '| 客户 | 匹配订单数 | LEFT JOIN 输出行数 |',
          '| --- | --- | --- |',
          '| 小王 | 2 | 2 |',
          '| 小李 | 1 | 1 |',
          '| 小林 | 0 | 1 |',
          '| 合计 | 3 | 3 |',
        ].join('\n'),
      },
    ],
  });
  assert.equal(wrongTableTotal.ok, false);
  assert.ok(
    wrongTableTotal.reasons.some((r) => r.includes('4') && r.includes('3')),
    wrongTableTotal.reasons.join('\n'),
  );

  // 2. COUNT(*) vs COUNT(o.order_id): prose arithmetic mistake (2 + 1 + 0 = 4) and cross-field table conflict.
  const wrongCountRightCol = compileTeacherTurn(answeredContext, {
    ...scene('clarifying'),
    panels: [
      {
        title: 'COUNT(*) 与 COUNT(o.order_id)',
        content:
          '一对多连接后共 4 行，其中小林的 o.order_id 为 NULL，所以 COUNT(o.order_id) = 2 + 1 + 0 = 4。',
      },
    ],
  });
  assert.equal(wrongCountRightCol.ok, false);
  assert.ok(
    wrongCountRightCol.reasons.some((r) => r.includes('3') && r.includes('4')),
    wrongCountRightCol.reasons.join('\n'),
  );

  const countTableVsVoiceoverConflict = compileTeacherTurn(answeredContext, {
    ...scene('clarifying'),
    panels: [
      {
        title: '空值计数对比',
        content: [
          '| 表达式 | 结果 |',
          '| --- | --- |',
          '| COUNT(*) | 4 |',
          '| COUNT(o.order_id) | 3 |',
        ].join('\n'),
        voiceover: '这里 COUNT(o.order_id) = 4，因为把 NULL 行也算进去了。',
      },
    ],
  });
  assert.equal(countTableVsVoiceoverConflict.ok, false);
  assert.ok(
    countTableVsVoiceoverConflict.reasons.some((r) => r.includes('conflicts')),
    countTableVsVoiceoverConflict.reasons.join('\n'),
  );

  // 3. Corrected LEFT JOIN table + COUNT(*) = 4 / COUNT(o.order_id) = 3 passes cleanly.
  const fixed = compileTeacherTurn(answeredContext, {
    ...scene('clarifying'),
    panels: [
      {
        title: '一对多 LEFT JOIN 与空值计数',
        bindings: [
          { key: 'total_rows', expression: '2 + 1 + 1' },
          { key: 'non_null_orders', expression: '2 + 1 + 0' },
        ],
        content: [
          '| 客户 | 匹配订单数 | LEFT JOIN 输出行数 |',
          '| --- | --- | --- |',
          '| 小王 | 2 | 2 |',
          '| 小李 | 1 | 1 |',
          '| 小林 | 0 | 1 |',
          '| 合计 | {{non_null_orders}} | {{total_rows}} |',
        ].join('\n'),
        voiceover:
          'COUNT(*) = {{total_rows}}（含 NULL 补齐行），而 COUNT(o.order_id) = {{non_null_orders}}（跳过 NULL）。',
      },
    ],
  });
  assert.equal(fixed.ok, true, fixed.ok ? undefined : fixed.reasons.join('\n'));
});
