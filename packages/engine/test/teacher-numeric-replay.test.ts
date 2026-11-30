import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileTeacherTurn, type TeacherBoardDraft } from '../src/teacher.js';
import captures from './fixtures/teacher-numeric-live.json' with { type: 'json' };
import { answeredContext, scene } from './teacher-scene-fixture.js';

const population = { key: 'healthy', expression: '10000-100' };
const repairs: Record<string, { board: Partial<TeacherBoardDraft>; say?: string[] }> = {
  'm25:4': {
    board: {
      bindings: [population],
      content: '患病 100 人；健康人数 = {{healthy}}。',
      formula: String.raw`\text{健康人数}=10000-100={{healthy}}`,
    },
    say: ['没有患病的是 {{healthy}} 人。'],
  },
  'm25:26': {
    board: {
      bindings: [population],
      content: '一万人只分两类：患病 100 人，健康 {{healthy}} 人。',
      formula: String.raw`\text{健康人数}=10000-10000\times 1\%={{healthy}}`,
    },
    say: ['两组加起来正好是一万人。'],
  },
  'm25:30': {
    board: {
      bindings: [population],
      content: '患病 100 + 健康 {{healthy}} = 10000。',
    },
    say: ['两组合在一起，才是题目的一万人。'],
  },
  'm25:41': {
    board: {
      bindings: [population, { key: 'positive', expression: '90+891' }],
      content:
        '人数检查：100 + {{healthy}} = 10000。\n阳性中的概率之和：90/{{positive}} + 891/{{positive}} = 1。',
      formula: String.raw`P(\text{病}\mid+)=\frac{90}{ {{positive}} }\approx 9.17\%`,
    },
  },
  'c2:31': {
    board: {
      bindings: [
        { key: 'one', expression: '1' },
        { key: 'negative', expression: '-3' },
      ],
      content: 's→t 的直边权为 1。\ns→b→a→t 的边权依次是 {{one}}、{{negative}}、{{one}}。',
      formula: String.raw`\text{绕路总长}={{one}}+{{negative}}+{{one}}=?`,
    },
    say: ['我们把绕路的三条边权相加。'],
  },
};

for (const { capture, boardSteps, panels, fault } of captures.failures) {
  test(`historical ${capture} boards ${boardSteps.join('/')} fail unchanged and accept a bound rewrite`, () => {
    const first = panels[0] as {
      title: string;
      content: string;
      formula?: string;
      voiceover?: string;
    };
    const turn = {
      ...scene('we_do'),
      say: [first.voiceover ?? '核对这一步的数值。'],
      board: {
        title: first.title,
        content: first.content.slice(0, 150),
        ...(first.formula ? { formula: first.formula } : {}),
      },
    };
    const rejected = compileTeacherTurn(answeredContext, turn);
    assert.ok(!rejected.ok);
    const mappedFault = fault.map((part) => part.replace('panels[0]', 'board'));
    assert.ok(
      rejected.reasons.some((reason) => mappedFault.every((part) => reason.includes(part))),
      rejected.reasons.join('\n'),
    );
    assert.ok(!('actions' in rejected));
    const repair = repairs[`${capture}:${boardSteps[0]}`];
    assert.ok(repair);
    const fixed = compileTeacherTurn(answeredContext, {
      ...turn,
      board: { ...turn.board, ...repair.board },
      ...(repair.say ? { say: repair.say } : {}),
    });
    assert.ok(fixed.ok, fixed.ok ? undefined : fixed.reasons.join('\n'));
    const actions = JSON.stringify(fixed.actions);
    assert.doesNotMatch(actions, /\{\{\w+\}\}|"bindings"/);
  });
}

for (const { capture, boardSteps, panels } of captures.cleanHistory) {
  test(`clean historical ${capture} boards ${boardSteps.join('/')} compile unchanged`, () => {
    for (const panel of panels as { title: string; content: string; formula?: string }[]) {
      if (panel.content.length > 150) continue;
      const result = compileTeacherTurn(answeredContext, {
        ...scene('we_do'),
        board: {
          title: panel.title,
          content: panel.content,
          ...(panel.formula ? { formula: panel.formula } : {}),
        },
      });
      assert.ok(result.ok, result.ok ? undefined : result.reasons.join('\n'));
      const board = result.actions.find((action) => action.type === 'board');
      assert.equal(board?.content, panel.content);
      assert.equal(board?.formula, panel.formula);
    }
  });
}

test('SQL LEFT JOIN one-to-many row count and COUNT(*) vs COUNT(right.col) errors are audited', () => {
  const wrongTableTotal = compileTeacherTurn(answeredContext, {
    ...scene('we_do'),
    board: {
      title: '一对多 LEFT JOIN 行数核对',
      content: [
        '| 客户 | 订单 | 输出行 |',
        '| --- | --- | --- |',
        '| 小王 | 2 | 2 |',
        '| 小李 | 1 | 1 |',
        '| 小林 | 0 | 1 |',
        '| 合计 | 3 | 3 |',
      ].join('\n'),
    },
  });
  assert.equal(wrongTableTotal.ok, false);
  assert.ok(
    wrongTableTotal.reasons.some((r) => r.includes('4') && r.includes('3')),
    wrongTableTotal.reasons.join('\n'),
  );

  const wrongCountRightCol = compileTeacherTurn(answeredContext, {
    ...scene('we_do'),
    board: {
      title: 'COUNT(*) 与 COUNT(o.order_id)',
      content:
        '一对多连接后共 4 行，其中小林的 o.order_id 为 NULL，所以 COUNT(o.order_id) = 2 + 1 + 0 = 4。',
    },
  });
  assert.equal(wrongCountRightCol.ok, false);
  assert.ok(
    wrongCountRightCol.reasons.some((r) => r.includes('3') && r.includes('4')),
    wrongCountRightCol.reasons.join('\n'),
  );

  const countTableVsSayConflict = compileTeacherTurn(answeredContext, {
    ...scene('we_do'),
    say: ['这里 COUNT(o.order_id) = 4，因为把 NULL 行也算进去了。'],
    board: {
      title: '空值计数对比',
      content: [
        '| 表达式 | 结果 |',
        '| --- | --- |',
        '| COUNT(*) | 4 |',
        '| COUNT(o.order_id) | 3 |',
      ].join('\n'),
    },
  });
  assert.equal(countTableVsSayConflict.ok, false);
  assert.ok(
    countTableVsSayConflict.reasons.some((r) => r.includes('conflicts')),
    countTableVsSayConflict.reasons.join('\n'),
  );

  const fixed = compileTeacherTurn(answeredContext, {
    ...scene('we_do'),
    say: [
      'COUNT(*) = {{total_rows}}（含 NULL 补齐行），而 COUNT(o.order_id) = {{non_null_orders}}（跳过 NULL）。',
    ],
    board: {
      title: '一对多 LEFT JOIN 与空值计数',
      bindings: [
        { key: 'total_rows', expression: '2 + 1 + 1' },
        { key: 'non_null_orders', expression: '2 + 1 + 0' },
      ],
      content: [
        '| 客户 | 订单 | 输出行 |',
        '| --- | --- | --- |',
        '| 小王 | 2 | 2 |',
        '| 小李 | 1 | 1 |',
        '| 小林 | 0 | 1 |',
        '| 合计 | {{non_null_orders}} | {{total_rows}} |',
      ].join('\n'),
    },
  });
  assert.equal(fixed.ok, true, fixed.ok ? undefined : fixed.reasons.join('\n'));
});

test('C1-transfer adjacent equations separated by full-width comma, pause mark, or arrow are delimited separately', () => {
  for (const sep of ['，', '、', '→', '->']) {
    const okTurn = compileTeacherTurn(answeredContext, {
      ...scene('we_do'),
      say: [`60×80% + 90×60% = 102${sep}102/150 = 68%（17/25）。`],
      board: {
        title: '调整人数后的合并治愈率',
        content: `A 新合计：60×80%+90×60%=102${sep}102/150=68%（17/25）`,
      },
    });
    assert.equal(okTurn.ok, true, okTurn.ok ? undefined : okTurn.reasons.join('\n'));
  }

  const wrongPctTurn = compileTeacherTurn(answeredContext, {
    ...scene('we_do'),
    say: ['60×80% + 90×60% = 102，102/150 = 67%。'],
  });
  assert.equal(wrongPctTurn.ok, false);
  assert.ok(
    wrongPctTurn.reasons.some((r) => r.includes('17/25') && r.includes('67/100')),
    wrongPctTurn.reasons.join('\n'),
  );
});
