import assert from 'node:assert/strict';
import test from 'node:test';
import {
  COPPERPLATE_PALETTE,
  type CopperplateDiagramSpec,
  compileCopperplateDiagram,
  sanitizeSvg,
  validateActions,
} from '../src/index.js';
import { createTeacherPlanner, type TeacherTurnOutput } from '../src/teacher.js';
import { modelGraphOptions } from '../src/teacher-graph.js';
import { openingContext as context, fauxResult, localFaux } from './teacher-scene-fixture.js';

const paletteSet = new Set<string>(Object.values(COPPERPLATE_PALETTE));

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
