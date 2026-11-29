import assert from 'node:assert/strict';
import test from 'node:test';
import {
  COPPERPLATE_PALETTE,
  type CopperplateDiagramSpec,
  compileCopperplateDiagram,
  sanitizeSvg,
  validateActions,
} from '../src/index.js';
import {
  compileTeacherTurn,
  createTeacherPlanner,
  type TeacherTurnOutput,
} from '../src/teacher.js';
import { modelGraphOptions } from '../src/teacher-graph.js';
import { normalizeTeacherTurn } from '../src/teacher-semantics.js';
import { openingContext as context, fauxResult, localFaux } from './teacher-scene-fixture.js';

const paletteSet = new Set<string>(Object.values(COPPERPLATE_PALETTE));

function findTextPosition(svg: string, label: string): { x: number; y: number; index: number } {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(
    `<text[^>]*\\bx="([^"]+)"[^>]*\\by="([^"]+)"[^>]*>${escaped}</text>`,
  ).exec(svg);
  assert.ok(match, `expected label "${label}" in SVG:\n${svg}`);
  return { x: Number(match[1]), y: Number(match[2]), index: match.index };
}

test('declarative copperplate IR compiles structure, distribution, and geometry into guaranteed-safe SVG', () => {
  const specs: CopperplateDiagramSpec[] = [
    {
      kind: 'structure',
      layout: 'flow',
      nodes: [
        { id: 'all', label: '全体包裹', sublabel: '10,000 件' },
        { id: 'alarm', label: '触发报警', sublabel: '198 件', highlight: true },
        { id: 'true_pos', label: '真阳性', sublabel: '99 件' },
      ],
      edges: [
        { from: 'all', to: 'alarm', label: '筛选' },
        { from: 'alarm', to: 'true_pos', label: '99/198', highlight: true },
      ],
      caption: '先缩小分母再算命中',
    },
    {
      kind: 'distribution',
      items: [
        { label: '假警报', value: 99, display: '99 件' },
        { label: '真阳性', value: 99, display: '99 件', highlight: true },
      ],
      caption: '报警样本构成对比',
    },
    {
      kind: 'geometry',
      points: [
        { id: 'A', x: 15, y: 80, label: 'A' },
        { id: 'B', x: 85, y: 80, label: 'B' },
        { id: 'C', x: 60, y: 18, label: 'C', highlight: true },
        { id: 'H', x: 60, y: 80, label: 'H' },
      ],
      polygons: [{ points: ['A', 'B', 'C'], fill: 'amber' }],
      segments: [
        { from: 'A', to: 'B', label: '底边 b' },
        { from: 'C', to: 'H', label: '垂高 h', dashed: true, highlight: true },
      ],
      right_angle: { vertex: 'H', a: 'C', b: 'B' },
      caption: '底边与对应垂高（< & > 转义测试）',
    },
  ];

  for (const spec of specs) {
    const svg = compileCopperplateDiagram(spec);
    assert.ok(sanitizeSvg(svg, paletteSet), `compiled ${spec.kind} SVG failed sanitizer`);
    assert.equal(
      validateActions([
        {
          type: 'graph',
          step_id: 1,
          column: 1,
          card_id: `ir-${spec.kind}`,
          title: spec.caption ?? spec.kind,
          svg_markup: svg,
        },
      ]).ok,
      true,
    );
  }
});

test('structure mode lifts edge labels above arrows, renders them after node boxes, and leaves clear box gaps', () => {
  const svg = compileCopperplateDiagram({
    kind: 'structure',
    layout: 'flow',
    nodes: [
      { id: 'all', label: '全体包裹', sublabel: '10,000 件' },
      { id: 'alarm', label: '触发报警', sublabel: '198 件', highlight: true },
      { id: 'true_pos', label: '真阳性', sublabel: '99 件' },
    ],
    edges: [
      { from: 'all', to: 'alarm', label: '筛选' },
      { from: 'alarm', to: 'true_pos', label: '99/198', highlight: true },
    ],
    caption: '先缩小分母再算命中',
  });
  assert.ok(sanitizeSvg(svg, paletteSet));

  const lineMatches = [
    ...svg.matchAll(/<line x1="([^"]+)" y1="([^"]+)" x2="([^"]+)" y2="([^"]+)"/g),
  ];
  assert.equal(lineMatches.length, 2);
  const arrowY = Number(lineMatches[0][2]);
  const lastRectIndex = svg.lastIndexOf('<rect ');

  for (const label of ['筛选', '99/198']) {
    const pos = findTextPosition(svg, label);
    assert.ok(
      pos.y < arrowY - 6,
      `edge label "${label}" (y=${pos.y}) should be lifted above arrow (y=${arrowY})`,
    );
    assert.ok(
      pos.index > lastRectIndex,
      `edge label "${label}" should be emitted after node rectangles to prevent occlusion`,
    );
  }

  // Node boxes in 3-node flow must have >= 40px horizontal clearance between adjacent boxes.
  const nodeRects = [
    ...svg.matchAll(/<rect x="([^"]+)" y="([^"]+)" width="([^"]+)" height="44" rx="3"/g),
  ].map((m) => ({ x: Number(m[1]), w: Number(m[3]) }));
  assert.equal(nodeRects.length, 3);
  const gap1 = nodeRects[1].x - (nodeRects[0].x + nodeRects[0].w);
  const gap2 = nodeRects[2].x - (nodeRects[1].x + nodeRects[1].w);
  assert.ok(gap1 >= 40 && gap2 >= 40, `expected >= 40px box gaps, got ${gap1} and ${gap2}`);
});

test('geometry mode avoids overlapping base label "底边 b" and altitude foot label "H (垂足)"', () => {
  for (const hx of [50, 60]) {
    const svg = compileCopperplateDiagram({
      kind: 'geometry',
      points: [
        { id: 'A', x: 15, y: 80, label: 'A' },
        { id: 'B', x: 85, y: 80, label: 'B' },
        { id: 'C', x: hx, y: 18, label: 'C', highlight: true },
        { id: 'H', x: hx, y: 80, label: 'H (垂足)' },
      ],
      polygons: [{ points: ['A', 'B', 'C'], fill: 'amber' }],
      segments: [
        { from: 'A', to: 'B', label: '底边 b' },
        { from: 'C', to: 'H', label: '垂高 h', dashed: true, highlight: true },
      ],
      right_angle: { vertex: 'H', a: 'C', b: 'B' },
      caption: '底边与对应垂高',
    });
    assert.ok(sanitizeSvg(svg, paletteSet));

    const basePos = findTextPosition(svg, '底边 b');
    const footPos = findTextPosition(svg, 'H (垂足)');
    const dx = Math.abs(basePos.x - footPos.x);
    const dy = Math.abs(basePos.y - footPos.y);
    const separated = dx >= 46 || dy >= 14;
    assert.ok(
      separated,
      `expected "底边 b" (${basePos.x},${basePos.y}) and "H (垂足)" (${footPos.x},${footPos.y}) not to overlap for hx=${hx}`,
    );
  }
});

test('inline diagram.spec compiles synchronously with zero extra model calls and enforces opening_reveal', async () => {
  const faux = localFaux();
  const turn: TeacherTurnOutput = {
    diagnosis: { status: 'opening', summary: '建立结构图', strategy: '直观展示节点关系' },
    panels: [
      {
        title: '底边与垂高',
        content: '三角形面积由底边和对应垂高决定。',
        voiceover: '看图中的底边和虚线垂高。',
        diagram: {
          diagram_kind: 'geometry',
          description: '三角形底边与垂高示意',
          spec: {
            kind: 'geometry',
            points: [
              { id: 'A', x: 15, y: 80, label: 'A' },
              { id: 'B', x: 85, y: 80, label: 'B' },
              { id: 'C', x: 50, y: 20, label: 'C', highlight: true },
              { id: 'H', x: 50, y: 80, label: 'H' },
            ],
            segments: [
              { from: 'A', to: 'B', label: '底边' },
              { from: 'C', to: 'H', label: '垂高', dashed: true, highlight: true },
            ],
            right_angle: { vertex: 'H', a: 'C', b: 'B' },
          },
        },
      },
    ],
    next_ask: { prompt: '顶点平行移动时，哪段长度不变？' },
  };
  faux.setResponses([fauxResult(turn)]);

  let externalGeneratorCalls = 0;
  const result = await createTeacherPlanner(faux.gateway, [], {
    generator: {
      generate() {
        externalGeneratorCalls += 1;
        return '';
      },
    },
  })(context, []);

  assert.ok(result.ok);
  assert.equal(externalGeneratorCalls, 0);
  assert.equal(faux.state.callCount, 1);
  assert.equal(result.actions[0].type, 'graph');
  const span = result.spans.find(({ name }) => name === 'graph_generator');
  assert.deepEqual(span?.result, { status: 'generated' });
});

test('modelGraphOptions compiles spec IR returned by the graph model with realistic timeout', async () => {
  const faux = localFaux();
  faux.setResponses([
    fauxResult({
      spec: {
        kind: 'distribution',
        items: [
          { label: '对照组', value: 40 },
          { label: '实验组', value: 80, highlight: true },
        ],
      },
    }),
  ]);
  const options = modelGraphOptions(faux.gateway);
  assert.ok((options.timeoutMs ?? 0) >= 10_000);
  const svg = await options.generator?.generate(
    { title: '两组对比', description: '柱状对比' },
    { stylePrompt: '', signal: new AbortController().signal },
  );
  assert.equal(typeof svg, 'string');
  assert.ok(svg && sanitizeSvg(svg, paletteSet));
});

test('structure diagram supports up to 8 nodes in 2-row flow layout without horizontal overlap', () => {
  const svg = compileCopperplateDiagram({
    kind: 'structure',
    layout: 'flow',
    nodes: [
      { id: 'n1', label: 'main()' },
      { id: 'n2', label: 'f(5)' },
      { id: 'n3', label: 'f(4)' },
      { id: 'n4', label: 'f(3)' },
      { id: 'n5', label: 'f(2)' },
      { id: 'n6', label: 'f(1)' },
      { id: 'n7', label: 'base' },
      { id: 'n8', label: 'return', highlight: true },
    ],
    edges: [
      { from: 'n1', to: 'n2' },
      { from: 'n2', to: 'n3' },
      { from: 'n3', to: 'n4' },
      { from: 'n4', to: 'n5' },
      { from: 'n5', to: 'n6' },
      { from: 'n6', to: 'n7' },
      { from: 'n7', to: 'n8', highlight: true },
    ],
    caption: '递归调用栈展开',
  });
  assert.ok(sanitizeSvg(svg, paletteSet));
  const rectWidths = [...svg.matchAll(/<rect[^>]*\bwidth="([0-9.]+)"[^>]*\brx="3"/g)].map((m) =>
    Number(m[1]),
  );
  assert.equal(rectWidths.length, 8);
  const boxW = rectWidths[0];
  const row1 = ['main()', 'f(5)', 'f(4)', 'f(3)'].map((label) => findTextPosition(svg, label));
  const row2 = ['f(2)', 'f(1)', 'base', 'return'].map((label) => findTextPosition(svg, label));
  assert.ok(
    row2[0].y > row1[0].y + 40,
    `expected 2-row flow layout (row1 y=${row1[0].y}, row2 y=${row2[0].y})`,
  );
  for (const [rowIdx, row] of [row1, row2].entries()) {
    for (let i = 0; i < row.length - 1; i++) {
      const gap = row[i + 1].x - row[i].x;
      assert.ok(
        gap > boxW,
        `expected row ${rowIdx + 1} adjacent cx gap (${gap}) > boxW (${boxW}) between index ${i} and ${i + 1}`,
      );
    }
  }
});

test('normalizeTeacherTurn strips blank optional fields inside diagram.spec union members', () => {
  const raw = {
    diagnosis: { status: 'opening', summary: '展示最短路反例', strategy: '先看三条边' },
    panels: [
      {
        title: '三条带权边',
        content: '从 S 到 B 花 2，从 S 到 C 花 5，从 C 到 B 花 -7。',
        diagram: {
          diagram_kind: 'structure',
          description: '负权边示意',
          spec: {
            kind: 'structure',
            layout: 'flow',
            caption: '',
            nodes: [
              { id: 'S', label: 'S', sublabel: '' },
              { id: 'B', label: 'B', sublabel: '   ' },
              { id: 'C', label: 'C' },
            ],
            edges: [
              { from: 'S', to: 'B', label: '2' },
              { from: 'S', to: 'C', label: '' },
              { from: 'C', to: 'B', label: '-7', highlight: true },
            ],
          },
        },
      },
    ],
    next_ask: { prompt: '如果先锁住 B=2，会漏掉什么？' },
  };
  const normalized = normalizeTeacherTurn(raw);
  const compiled = compileTeacherTurn(context, normalized);
  assert.equal(compiled.ok, true, compiled.ok ? undefined : compiled.reasons.join('\n'));
});
