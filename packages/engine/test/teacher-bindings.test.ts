import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileTeacherTurn, type TeacherTurnOutput } from '../src/teacher.js';
import {
  answeredContext,
  masteredScene,
  openingContext,
  scene,
  verifiedContext,
} from './teacher-scene-fixture.js';

type Panel = TeacherTurnOutput['panels'][number];
const compile = (fields: Partial<Panel>) =>
  compileTeacherTurn(answeredContext, {
    ...scene('clarifying'),
    panels: [{ title: '核算', content: '核对等式。', ...fields }],
  });

test('one precise binding writes the same value into content, formula and voiceover only', () => {
  const result = compile({
    bindings: [{ key: 'people', expression: '25000-600' }],
    content: '余下 {{people}} 人。',
    formula: String.raw`\text{余下人数}=25000-600={{people}}`,
    voiceover: '这一步留下 {{people}} 人。',
    quoted_error: '误算：25000-600=24401。{{people}} 在这里不解释。',
  });
  assert.ok(result.ok);
  const board = result.actions.find((action) => action.type === 'board');
  assert.match(board?.content ?? '', /^余下 24400 人。\n\n\*\*学生错算/);
  assert.match(board?.content ?? '', /24401。\{\{people\}\}/);
  assert.equal(board?.formula, String.raw`\text{余下人数}=25000-600=24400`);
  assert.ok(
    result.actions.some(
      (action) => action.type === 'speak' && action.text === '这一步留下 24400 人。',
    ),
  );
  assert.ok(
    result.actions.every((action) => !('bindings' in action) && !('quoted_error' in action)),
  );
});

test('fraction and negative bindings are atomic in a TeX expression', () => {
  const result = compile({
    bindings: [
      { key: 'ratio', expression: '2/3' },
      { key: 'decimal_fallback', expression: '1/3', format: 'decimal' },
      { key: 'negative', expression: '-2' },
    ],
    content: '比率为 {{ratio}}，三分之一为 {{decimal_fallback}}，负数为 {{negative}}。',
    formula: '{{ratio}}^2+{{decimal_fallback}}+{{negative}}^2=43/9',
  });
  assert.ok(result.ok, result.ok ? undefined : result.reasons.join('\n'));
  const board = result.actions.find((action) => action.type === 'board');
  assert.equal(board?.content, '比率为 2/3，三分之一为 1/3，负数为 -2。');
  assert.equal(board?.formula, String.raw`\frac{2}{3}^2+\frac{1}{3}+(-2)^2=43/9`);
});

test('bad, ambiguous, or unbound templates fail with field diagnostics before playback', () => {
  const duplicate = { key: 'same', expression: '2+2' };
  for (const [fields, pattern] of [
    [{ bindings: [duplicate], content: '结果 {{missing}}' }, /content: undeclared key/],
    [{ bindings: [duplicate, duplicate] }, /bindings\[1\]\.key: duplicate/],
    [
      { bindings: [{ key: 'bad', expression: '1/0' }] },
      /bindings\[0\]\.expression: Cannot divide by zero/,
    ],
    [
      { bindings: [{ key: 'bad', expression: 'sqrt(2)' }] },
      /bindings\[0\]\.expression: no exact result/,
    ],
    [
      { bindings: [{ key: 'bad', expression: 'sqrt(2)', format: 'decimal' }] },
      /bindings\[0\]\.expression: no exact result/,
    ],
    [
      { bindings: [duplicate], content: '结果是 {{same}}。', formula: '2+2=5' },
      /formula.*4, not 5/,
    ],
  ] satisfies [Partial<Panel>, RegExp][]) {
    const result = compile(fields);
    assert.ok(!result.ok);
    assert.match(result.reasons.join('\n'), pattern);
    assert.ok(!('actions' in result));
  }
});

test('later panels resolve unambiguous earlier bindings while own bindings override and undeclared/forward refs fail', () => {
  const input = scene('clarifying');
  const inherited = compileTeacherTurn(answeredContext, {
    ...input,
    panels: [
      {
        title: '一',
        content: '{{quantity}} 人。',
        bindings: [{ key: 'quantity', expression: '1' }],
      },
      { title: '二', content: '仍是 {{quantity}} 人。' },
    ],
  });
  assert.ok(inherited.ok, inherited.ok ? undefined : inherited.reasons.join('\n'));
  const boards = inherited.actions.filter((action) => action.type === 'board');
  assert.equal(boards[0]?.content, '1 人。');
  assert.equal(boards[1]?.content, '仍是 1 人。');
  assert.doesNotMatch(JSON.stringify(inherited.actions), /\{\{\w+\}\}|"bindings"|"quoted_error"/);

  const overridden = compileTeacherTurn(answeredContext, {
    ...input,
    panels: [
      {
        title: '一',
        content: '{{quantity}} 人。',
        bindings: [{ key: 'quantity', expression: '1' }],
      },
      {
        title: '二',
        content: '{{quantity}} 人。',
        bindings: [{ key: 'quantity', expression: '2' }],
      },
    ],
  });
  assert.ok(overridden.ok);
  const overriddenBoards = overridden.actions.filter((action) => action.type === 'board');
  assert.equal(overriddenBoards[0]?.content, '1 人。');
  assert.equal(overriddenBoards[1]?.content, '2 人。');

  const forwardRef = compileTeacherTurn(answeredContext, {
    ...input,
    panels: [
      {
        title: '一',
        content: '{{quantity}} 人。',
        bindings: [{ key: 'other', expression: '1' }],
      },
      {
        title: '二',
        content: '{{quantity}} 人。',
        bindings: [{ key: 'quantity', expression: '1' }],
      },
    ],
  });
  assert.ok(!forwardRef.ok);
  assert.match(forwardRef.reasons.join('\n'), /panels\[0\]\.content: undeclared key/);
});

test('valid LaTeX nested braces in formula pass while undeclared placeholders still fail', () => {
  for (const formula of [
    String.raw`\boxed{{2}}`,
    'w_{{new}} = 2',
    'x^{{2}} = 4',
    String.raw`\text{{总长}} = 1+2 = 3`,
    String.raw`\frac{{1}}{{2}} = 0.5`,
    '{{2}+{3}} = 5',
  ]) {
    const ok = compile({ formula });
    assert.ok(ok.ok, `${formula}: ${ok.ok ? '' : ok.reasons.join('\n')}`);
  }
  for (const badFormula of [
    '8+4={{missing}}',
    String.raw`\boxed{{{missing}}}`,
    '{{a}+{{missing}}}',
  ]) {
    const bad = compile({
      bindings: [{ key: 'known', expression: '12' }],
      formula: badFormula,
    });
    assert.ok(!bad.ok, `expected rejection for ${badFormula}`);
    assert.match(bad.reasons.join('\n'), /panels\[0\]\.formula: undeclared key/);
  }
});

test('all malformed binding placeholders are rejected in the three interpolated fields', () => {
  const bindings = [{ key: 'total', expression: '8+4' }];
  for (const field of ['content', 'formula', 'voiceover'] as const) {
    for (const token of [
      '{{total.count}}',
      '{{总计}}',
      '{{!}}',
      '{{}}',
      '{{ total count }}',
      '{{obj.{total}}}',
      '{{total',
    ]) {
      const result = compile({ bindings, [field]: `核对 ${token}。` });
      assert.ok(!result.ok, `${field} unexpectedly published ${token}`);
      assert.match(result.reasons.join('\n'), new RegExp(`panels\\[0\\]\\.${field}: .*key`));
      assert.ok(!('actions' in result));
    }
  }
  const valid = compile({
    bindings,
    content: '结果为 {{ total }} 人。',
    formula: String.raw`8+4=\boxed{{{total}}}`,
    quoted_error: '学生的原始记号：{{total.count}}',
  });
  assert.ok(valid.ok);
  const board = valid.actions.find((action) => action.type === 'board');
  assert.equal(board?.formula, String.raw`8+4=\boxed{12}`);
  assert.match(board?.content ?? '', /结果为 12 人.*\{\{total\.count\}\}/s);
});

test('quotation remains visible without altering the board or opening redline', () => {
  const result = compile({
    quoted_error: '8+4=13',
    diagram: { diagram_kind: 'structure', description: '一张小图。' },
  });
  assert.ok(result.ok);
  assert.equal(result.illustration, undefined);
  const opening = compileTeacherTurn(openingContext, {
    ...scene(),
    panels: [{ title: '引用', content: '留给你判断。', quoted_error: '正确答案是 12。' }],
  });
  assert.ok(!opening.ok);
  assert.match(opening.reasons.join('\n'), /reveals the answer/);
});

test('bare arithmetic is audited in resolution, qualitative claims are left to the external judge', () => {
  for (const field of ['text', 'conclusion'] as const) {
    const result = compileTeacherTurn(verifiedContext, {
      ...masteredScene,
      resolution: { ...masteredScene.resolution, [field]: '7-6=2' },
    });
    assert.ok(!result.ok);
    assert.ok(result.reasons.some((reason) => reason.includes(`$.resolution.${field}`)));
  }
  // Numeric integrity does not infer meanings such as “tenfold” from prose.
  assert.ok(compile({ content: '从 90% 到 99%，灵敏度翻十倍。' }).ok);

  // Content up to 500 chars with binding expansion up to 640 chars succeeds; >640 still rejects.
  const longBinding = { key: 'big', expression: '10^60' };
  const withinExpansion = compile({
    bindings: [longBinding],
    content: `${'表'.repeat(480)}{{big}}`,
  });
  assert.ok(
    withinExpansion.ok,
    withinExpansion.ok ? undefined : withinExpansion.reasons.join('\n'),
  );
  const overExpansion = compile({
    bindings: [longBinding],
    content: `${'表'.repeat(400)}${'{{big}}'.repeat(5)}`,
  });
  assert.ok(!overExpansion.ok);
  assert.match(overExpansion.reasons.join('\n'), /expansion is too long/);
});

test('panels support 8 bindings (e.g. Bayes breakdown) and structure nodes with distinct id=N labels do not conflict', () => {
  const bayes = compile({
    bindings: [
      { key: 'total', expression: '10000' },
      { key: 'sick', expression: '10000 * 0.01' },
      { key: 'healthy', expression: '{{total}} - {{sick}}' },
      { key: 'tp', expression: '{{sick}} * 0.99' },
      { key: 'fn', expression: '{{sick}} - {{tp}}' },
      { key: 'fp', expression: '{{healthy}} * 0.05' },
      { key: 'pos', expression: '{{tp}} + {{fp}}' },
      { key: 'ppv', expression: '{{tp}} / {{pos}}', format: 'fraction' },
    ],
    content: '总计 {{total}} 人，阳性 {{pos}} 人（真阳 {{tp}}，假阳 {{fp}}），后验 {{ppv}}。',
  });
  assert.ok(bayes.ok, bayes.ok ? undefined : bayes.reasons.join('\n'));

  const sqlJoin = compile({
    content: '左表三条记录按客户号匹配右表订单。',
    diagram: {
      diagram_kind: 'structure',
      description: 'LEFT JOIN 客户与订单匹配',
      spec: {
        kind: 'structure',
        layout: 'flow',
        nodes: [
          { id: 'c1', label: '客户号=1', sublabel: '张三' },
          { id: 'c2', label: '客户号=2', sublabel: '李四' },
          { id: 'c3', label: '客户号=3', sublabel: '王五' },
        ],
        edges: [
          { from: 'c1', to: 'c2', label: 'id=1' },
          { from: 'c2', to: 'c3', label: 'id=2' },
        ],
      },
    },
  });
  assert.ok(sqlJoin.ok, sqlJoin.ok ? undefined : sqlJoin.reasons.join('\n'));

  // Arithmetic errors inside an individual structure node label are still caught.
  const badNode = compile({
    content: '检查节点算式。',
    diagram: {
      diagram_kind: 'structure',
      description: '错误节点算式',
      spec: {
        kind: 'structure',
        nodes: [
          { id: 'a', label: '2 + 3 = 6' },
          { id: 'b', label: '终点' },
        ],
        edges: [{ from: 'a', to: 'b' }],
      },
    },
  });
  assert.ok(!badNode.ok);
  assert.match(badNode.reasons.join('\n'), /5, not 6/);
});
