import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COPPERPLATE_PALETTE, sanitizeSvg, validateActions } from '../src/index.js';
import { compileTeacherTurn, type TeacherTurnOutput } from '../src/teacher.js';
import { materializeTeacherGraph } from '../src/teacher-graph.js';
import { answeredContext, openingContext, scene } from './teacher-scene-fixture.js';

const paletteSet = new Set<string>(Object.values(COPPERPLATE_PALETTE));

test('Bayes population IR derives identical prose, LaTeX formula, Markdown table, voiceover, and distribution SVG from one source', async () => {
  const turn: TeacherTurnOutput = {
    ...scene('clarifying'),
    panels: [
      {
        title: '一万人拆分对照',
        bindings: [
          { key: 'total', expression: '10000' },
          { key: 'sick', expression: '{{total}} * 1 / 100' },
        ],
        derivation: {
          steps: [
            { label: '健康人数', expression: '{{total}} - {{sick}}', result_key: 'healthy' },
            { label: '假阳性', expression: '{{healthy}} * 9 / 100', result_key: 'false_pos' },
          ],
        },
        table: {
          columns: ['类别', '人数'],
          rows: [
            ['患病', '{{sick}}'],
            ['健康', '{{healthy}}'],
          ],
          summary: { label: '合计', column: 1, op: 'sum', result_key: 'checked_total' },
        },
        content:
          '总共 {{checked_total}} 人：患病 {{sick}} 人，健康 {{healthy}} 人，假阳性 {{false_pos}} 人。',
        voiceover: '健康人是 {{healthy}} 人，不是 9000 人；假阳性有 {{false_pos}} 人。',
        diagram: {
          diagram_kind: 'distribution',
          description: '患病 {{sick}} 人与健康 {{healthy}} 人分布',
          spec: {
            kind: 'distribution',
            unit: ' 人',
            items: [
              { label: '患病', value_binding: 'sick', highlight: true },
              { label: '假阳性', value_binding: 'false_pos' },
              { label: '健康', value_binding: 'healthy' },
            ],
            caption: '总计 {{checked_total}} 人拆分',
          },
        },
      },
    ],
  };

  const compiled = compileTeacherTurn(answeredContext, turn);
  assert.ok(compiled.ok, compiled.ok ? undefined : compiled.reasons.join('\n'));
  const board = compiled.actions.find((a) => a.type === 'board');
  assert.ok(board && board.type === 'board');

  // Prose, table, and derived LaTeX formula all come from the exact same calcVerify results.
  assert.ok(board.content.includes('总共 10000 人：患病 100 人，健康 9900 人，假阳性 891 人。'));
  assert.ok(board.content.includes('| 患病 | 100 |'));
  assert.ok(board.content.includes('| 健康 | 9900 |'));
  assert.ok(board.content.includes('| **合计** | **10000** |'));
  assert.equal(
    board.formula,
    String.raw`\text{健康人数} = 10000 - 100 = 9900, \quad \text{假阳性} = 9900 \times 9 / 100 = 891`,
  );
  const speak = compiled.actions.find((a) => a.type === 'speak');
  assert.equal(
    speak?.type === 'speak' && speak.text,
    '健康人是 9900 人，不是 9000 人；假阳性有 891 人。',
  );

  // No IR internal fields or unresolved placeholders leak into Action[].
  const rawActions = JSON.stringify(compiled.actions);
  assert.doesNotMatch(rawActions, /\{\{[^}]*\}\}|"bindings"|"derivation"|"table"|"value_binding"/);

  // Materialize copperplate diagram directly from the same bound spec (zero extra model calls).
  const materialized = await materializeTeacherGraph(compiled, {}, false);
  const graph = materialized.actions.find((a) => a.type === 'graph');
  assert.ok(graph && graph.type === 'graph');
  assert.ok(sanitizeSvg(graph.svg_markup, paletteSet));
  assert.ok(graph.svg_markup.includes('100 人'));
  assert.ok(graph.svg_markup.includes('891 人'));
  assert.ok(graph.svg_markup.includes('9900 人'));
  assert.ok(graph.svg_markup.includes('总计 10000 人拆分'));
  assert.equal(validateActions(materialized.actions).ok, true);
});

test('negative-edge route IR keeps prose, hidden-answer derivation, table, and structure diagram edges strictly identical', async () => {
  const turn: TeacherTurnOutput = {
    ...scene('clarifying'),
    panels: [
      {
        title: '负权绕路核对',
        bindings: [
          { key: 'direct', expression: '1' },
          { key: 'w1', expression: '1' },
          { key: 'w2', expression: '-3' },
          { key: 'w3', expression: '1' },
        ],
        derivation: {
          steps: [
            {
              label: '绕路总长',
              expression: '{{w1}} + {{w2}} + {{w3}}',
              result_key: 'detour_sum',
              reveal: false,
            },
          ],
        },
        table: {
          columns: ['路径', '边权明细', '总长'],
          rows: [
            ['s→t', '{{direct}}', '{{direct}}'],
            ['s→b→a→t', '{{w1}}, {{w2}}, {{w3}}', '待填'],
          ],
        },
        content: '直边权 {{direct}}；绕路 s→b→a→t 的边权依次是 {{w1}}、{{w2}}、{{w3}}。',
        diagram: {
          diagram_kind: 'structure',
          description: 's→b→a→t 边权 {{w1}}, {{w2}}, {{w3}}',
          spec: {
            kind: 'structure',
            layout: 'flow',
            nodes: [
              { id: 's', label: 's' },
              { id: 'b', label: 'b' },
              { id: 'a', label: 'a', highlight: true },
              { id: 't', label: 't' },
            ],
            edges: [
              { from: 's', to: 'b', label: '{{w1}}' },
              { from: 'b', to: 'a', label: '{{w2}}', highlight: true },
              { from: 'a', to: 't', label: '{{w3}}' },
            ],
            caption: '负权绕路（直边={{direct}}）',
          },
        },
      },
    ],
  };

  const compiled = compileTeacherTurn(answeredContext, turn);
  assert.ok(compiled.ok, compiled.ok ? undefined : compiled.reasons.join('\n'));
  const board = compiled.actions.find((a) => a.type === 'board');
  assert.ok(board && board.type === 'board');
  assert.ok(board.content.includes('绕路 s→b→a→t 的边权依次是 1、-3、1。'));
  assert.ok(board.content.includes('| s→b→a→t | 1, -3, 1 | 待填 |'));
  assert.equal(board.formula, String.raw`\text{绕路总长} = 1 + (-3) + 1 = ?`);

  const materialized = await materializeTeacherGraph(compiled, {}, false);
  const graph = materialized.actions.find((a) => a.type === 'graph');
  assert.ok(graph && graph.type === 'graph');
  assert.ok(sanitizeSvg(graph.svg_markup, paletteSet));
  assert.ok(graph.svg_markup.includes('>-3</text>'));
  assert.ok(graph.svg_markup.includes('负权绕路（直边=1）'));
});

test('SQL LEFT JOIN declarative table summary.op="count" eliminates row-count drift across 1..8 rows', () => {
  for (let rowCount = 1; rowCount <= 8; rowCount++) {
    const rows = Array.from({ length: rowCount }, (_, i) => [
      `U${i + 1}`,
      i % 2 === 0 ? `ORD-${i + 1}` : 'NULL',
    ]);
    const turn: TeacherTurnOutput = {
      ...scene('clarifying'),
      panels: [
        {
          title: 'LEFT JOIN 结果行数',
          table: {
            columns: ['用户', '订单'],
            rows,
            summary: { label: '结果行数', column: 1, op: 'count', result_key: 'join_rows' },
          },
          content: '保留左表全部记录后，本次 LEFT JOIN 一共输出 {{join_rows}} 行。',
          voiceover: '数一数表里正好是 {{join_rows}} 行。',
        },
      ],
    };
    const compiled = compileTeacherTurn(answeredContext, turn);
    assert.ok(compiled.ok, compiled.ok ? undefined : compiled.reasons.join('\n'));
    const board = compiled.actions.find((a) => a.type === 'board');
    assert.ok(board && board.type === 'board');
    assert.ok(board.content.includes(`一共输出 ${rowCount} 行。`));
    assert.ok(board.content.includes(`| **结果行数** | **${rowCount}** |`));
    const speak = compiled.actions.find((a) => a.type === 'speak');
    assert.equal(speak?.type === 'speak' && speak.text, `数一数表里正好是 ${rowCount} 行。`);
  }
});

test('property check: 25 parameterized IR scenes produce strictly synchronized prose, formula, table, and diagram SVG', async () => {
  for (let seed = 1; seed <= 25; seed++) {
    const pop = seed * 1000;
    const rate = (seed % 9) + 1;
    const sick = (pop * rate) / 100;
    const healthy = pop - sick;
    const w1 = seed;
    const w2 = -(seed + 2);
    const detour = w1 + w2;

    const turn: TeacherTurnOutput = {
      ...scene('clarifying'),
      panels: [
        {
          title: `样本批次 ${seed}`,
          bindings: [
            { key: 'pop', expression: String(pop) },
            { key: 'sick', expression: `{{pop}} * ${rate} / 100` },
            { key: 'w1', expression: String(w1) },
            { key: 'w2', expression: String(w2) },
          ],
          derivation: {
            steps: [
              { label: '健康', expression: '{{pop}} - {{sick}}', result_key: 'healthy' },
              { label: '净变化', expression: '{{w1}} + {{w2}}', result_key: 'net' },
            ],
          },
          table: {
            columns: ['分组', '数量'],
            rows: [
              ['患病', '{{sick}}'],
              ['健康', '{{healthy}}'],
            ],
            summary: { label: '合计', column: 1, op: 'sum', result_key: 'sum_all' },
          },
          content: '总数 {{sum_all}}，患病 {{sick}}，健康 {{healthy}}，净变化 {{net}}。',
          voiceover: '核对：健康 {{healthy}}，合计 {{sum_all}}。',
          diagram: {
            diagram_kind: 'distribution',
            description: '分布 {{sick}} 与 {{healthy}}',
            spec: {
              kind: 'distribution',
              items: [
                { label: '患病', value_binding: 'sick', highlight: true },
                { label: '健康', value_binding: 'healthy' },
              ],
              caption: '总数 {{sum_all}}',
            },
          },
        },
      ],
    };

    const compiled = compileTeacherTurn(answeredContext, turn);
    assert.ok(compiled.ok, `seed=${seed}: ${compiled.ok ? '' : compiled.reasons.join('\n')}`);
    const board = compiled.actions.find((a) => a.type === 'board');
    assert.ok(board && board.type === 'board');
    assert.ok(
      board.content.includes(`总数 ${pop}，患病 ${sick}，健康 ${healthy}，净变化 ${detour}。`),
    );
    assert.ok(board.content.includes(`| **合计** | **${pop}** |`));
    assert.ok(board.formula?.includes(`= ${healthy}`));
    assert.ok(board.formula?.includes(`= (${detour})`));

    const materialized = await materializeTeacherGraph(compiled, {}, false);
    const graph = materialized.actions.find((a) => a.type === 'graph');
    assert.ok(graph && graph.type === 'graph');
    assert.ok(sanitizeSvg(graph.svg_markup, paletteSet));
    assert.ok(graph.svg_markup.includes(`>${sick}</text>`));
    assert.ok(graph.svg_markup.includes(`>${healthy}</text>`));
    assert.ok(graph.svg_markup.includes(`总数 ${pop}`));
    assert.equal(validateActions(materialized.actions).ok, true);
  }
});

test('invalid declarative IR specs (undeclared value_binding, mismatched row width, bad summary, opening reveal in table) reject cleanly', () => {
  const base = scene('clarifying');
  const cases: [TeacherTurnOutput['panels'][number], RegExp][] = [
    [
      {
        title: '坏图谱绑定',
        content: '核对。',
        diagram: {
          diagram_kind: 'distribution',
          description: '分布',
          spec: {
            kind: 'distribution',
            items: [
              { label: '甲', value_binding: 'missing_key' },
              { label: '乙', value: 10 },
            ],
          },
        },
      },
      /value_binding: undeclared key/,
    ],
    [
      {
        title: '列数不齐',
        content: '核对。',
        table: {
          columns: ['甲', '乙', '丙'],
          rows: [['1', '2']],
        },
      },
      /expected 3 cells, got 2/,
    ],
    [
      {
        title: '汇总列非数值',
        content: '核对。',
        table: {
          columns: ['项', '值'],
          rows: [
            ['A', '待填'],
            ['B', '10'],
          ],
          summary: { label: '合计', column: 1, op: 'sum' },
        },
      },
      /not exact summable numbers/,
    ],
  ];

  for (const [panel, pattern] of cases) {
    const res = compileTeacherTurn(answeredContext, { ...base, panels: [panel] });
    assert.ok(!res.ok, `expected rejection for ${panel.title}`);
    assert.match(res.reasons.join('\n'), pattern);
  }

  // Opening reveal guardrail must also catch answers placed inside a declarative table.
  const openingReveal = compileTeacherTurn(openingContext, {
    ...scene(),
    panels: [
      {
        title: '开场表',
        content: '先看这张表。',
        table: {
          columns: ['项', '说明'],
          rows: [['结论', '正确答案是 12']],
        },
      },
    ],
  });
  assert.ok(!openingReveal.ok);
  assert.match(openingReveal.reasons.join('\n'), /reveals the answer/);
});

test('distribution chart rejects dual value+value_binding and rejects display text conflicting with bar value', () => {
  const base = scene('clarifying');

  // 1. Both value and value_binding specified at once.
  const dual = compileTeacherTurn(answeredContext, {
    ...base,
    panels: [
      {
        title: '柱图互斥',
        bindings: [{ key: 'healthy', expression: '10000 - 100' }],
        content: '健康人数 {{healthy}}。',
        diagram: {
          diagram_kind: 'distribution',
          description: '人群分布',
          spec: {
            kind: 'distribution',
            items: [
              { label: '患病', value: 100 },
              { label: '健康', value: 9000, value_binding: 'healthy' },
            ],
          },
        },
      },
    ],
  });
  assert.ok(!dual.ok);
  assert.match(dual.reasons.join('\n'), /specify either value_binding or value, not both/);

  // 2. value_binding = 9900 but hand-written display says "9000 人".
  const boundConflict = compileTeacherTurn(answeredContext, {
    ...base,
    panels: [
      {
        title: '绑定值与显示标签冲突',
        bindings: [{ key: 'healthy', expression: '10000 - 100' }],
        content: '健康人数 {{healthy}}。',
        diagram: {
          diagram_kind: 'distribution',
          description: '人群分布',
          spec: {
            kind: 'distribution',
            items: [
              { label: '患病', value: 100, display: '100 人' },
              { label: '健康', value_binding: 'healthy', display: '9000 人' },
            ],
          },
        },
      },
    ],
  });
  assert.ok(!boundConflict.ok);
  assert.match(
    boundConflict.reasons.join('\n'),
    /items\[1\]\.display.*conflicts with bound value 9900/,
  );

  // 3. Explicit numeric value = 9900 but hand-written display says "9000 人".
  const rawConflict = compileTeacherTurn(answeredContext, {
    ...base,
    panels: [
      {
        title: '裸值与显示标签冲突',
        content: '人数对比。',
        diagram: {
          diagram_kind: 'distribution',
          description: '人群分布',
          spec: {
            kind: 'distribution',
            items: [
              { label: '患病', value: 100, display: '100 人' },
              { label: '健康', value: 9900, display: '9000 人' },
            ],
          },
        },
      },
    ],
  });
  assert.ok(!rawConflict.ok);
  assert.match(rawConflict.reasons.join('\n'), /items\[1\]\.display.*conflicts with value 9900/);
});

test('numeric audit extends to table cells, diagram labels/nodes, panel title, and next_ask prompt while allowing choice distractors', () => {
  const base = scene('clarifying');

  // 1. Wrong arithmetic inside a declarative table cell.
  const badTableCell = compileTeacherTurn(answeredContext, {
    ...base,
    panels: [
      {
        title: '表内错算',
        content: '核对下表。',
        table: {
          columns: ['项', '计算'],
          rows: [
            ['患病', '10000 * 1% = 100'],
            ['健康', '10000 - 100 = 9000'],
          ],
        },
      },
    ],
  });
  assert.ok(!badTableCell.ok);
  assert.match(badTableCell.reasons.join('\n'), /panels\[0\]\.table\.rows\[1\]\[1\].*9900.*9000/);

  // 2. Unbound table row disagrees with bound formula on the same named claim.
  const tableFormulaDrift = compileTeacherTurn(answeredContext, {
    ...base,
    panels: [
      {
        title: '表格与公式漂移',
        bindings: [{ key: 'healthy', expression: '10000 - 100' }],
        content: '看下面的对照。',
        formula: String.raw`\text{健康人数} = 10000 - 100 = {{healthy}}`,
        table: {
          columns: ['项', '人数'],
          rows: [
            ['患病人数', '100'],
            ['健康人数', '9000'],
          ],
        },
      },
    ],
  });
  assert.ok(!tableFormulaDrift.ok);
  assert.match(tableFormulaDrift.reasons.join('\n'), /panels\[0\]\.table\.rows\[1\].*9000.*9900/);

  // 3. Diagram structure node sublabel disagrees with bound formula on the same named claim.
  const diagramFormulaDrift = compileTeacherTurn(answeredContext, {
    ...base,
    panels: [
      {
        title: '图谱与公式漂移',
        bindings: [{ key: 'healthy', expression: '10000 - 100' }],
        content: '看下面的结构图。',
        formula: String.raw`\text{健康人数} = 10000 - 100 = {{healthy}}`,
        diagram: {
          diagram_kind: 'structure',
          description: '人群拆分结构',
          spec: {
            kind: 'structure',
            layout: 'flow',
            nodes: [
              { id: 'all', label: '总人数', sublabel: '10000 人' },
              { id: 'healthy', label: '健康人数', sublabel: '9000 人' },
            ],
            edges: [{ from: 'all', to: 'healthy', label: '扣除患病' }],
          },
        },
      },
    ],
  });
  assert.ok(!diagramFormulaDrift.ok);
  assert.match(
    diagramFormulaDrift.reasons.join('\n'),
    /panels\[0\]\.diagram\.spec\.nodes\[1\].*9000.*9900/,
  );

  // 4. Wrong arithmetic inside panel title or next_ask prompt is caught.
  const badTitle = compileTeacherTurn(answeredContext, {
    ...base,
    panels: [{ title: '核对 8+4=13', content: '看一看。' }],
  });
  assert.ok(!badTitle.ok);
  assert.match(badTitle.reasons.join('\n'), /panels\[0\]\.title.*12.*13/);

  const badAskPrompt = compileTeacherTurn(answeredContext, {
    ...base,
    panels: [{ title: '核对', content: '看一看。' }],
    next_ask: { prompt: '既然 8+4=13，下一步怎么算？' },
  });
  assert.ok(!badAskPrompt.ok);
  assert.match(badAskPrompt.reasons.join('\n'), /next_ask\.prompt.*12.*13/);

  // 5. Multiple-choice distractors with intentionally wrong arithmetic remain allowed.
  const distractorOk = compileTeacherTurn(answeredContext, {
    ...base,
    panels: [{ title: '核对', content: '请选出正确算式。' }],
    next_ask: {
      prompt: '哪一个算式正确？',
      options: ['8+4=12', '8+4=13'],
    },
  });
  assert.ok(distractorOk.ok, distractorOk.ok ? undefined : distractorOk.reasons.join('\n'));
});
