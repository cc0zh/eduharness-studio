import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { GraphGenerator } from '../src/graph-generator.js';
import type { TeacherTurnOutput } from '../src/teacher.js';
import { createTeacherPlanner } from '../src/teacher.js';
import { openingContext as context, fauxResult, localFaux } from './teacher-scene-fixture.js';

const copperplate =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60" fill="#1A1917"><rect width="100" height="60" fill="#F6F3EC"/><path d="M10 50L50 10L90 50Z" fill="none" stroke="#A84428" stroke-width="2"/></svg>';
const expectedDescription = '只标出底边与对应垂高，不填边长和面积结果。';
const graphTurn: TeacherTurnOutput = {
  stage: 'i_do',
  say: ['先找出底边，再看对面的顶点。'],
  diagram: {
    title: '底边与垂高',
    diagram_kind: 'geometry',
    description: expectedDescription,
  },
  ask: '顶点移动时，哪段长度不变？',
};

test('materializes a validated graph alongside optional board as one playable, sanitized copperplate action', async () => {
  const faux = localFaux();
  faux.setResponses([fauxResult({ ...graphTurn, board: { title: '情境', content: '看图。' } })]);
  let generatorRequest = '';
  const generator: GraphGenerator = {
    generate(request) {
      generatorRequest = `${request.title}: ${request.description}`;
      return copperplate;
    },
  };
  const result = await createTeacherPlanner(faux.gateway, [], { generator })(context, []);
  assert.ok(result.ok);
  const [, diagram] = result.actions;
  assert.ok(diagram.type === 'graph');
  assert.equal(diagram.step_id, 2);
  assert.equal(diagram.column, 2);
  assert.equal(diagram.stage, 'i_do');
  assert.equal(diagram.svg_markup, copperplate);
  assert.deepEqual(
    result.actions.map(({ type }) => type),
    ['board', 'graph', 'speak', 'ask'],
  );
  assert.ok(generatorRequest.includes('geometry'));
  const span = result.spans.find(({ name }) => name === 'graph_generator');
  assert.deepEqual(span?.result, { status: 'generated' });
  assert.equal(span?.step_id, diagram.step_id);
});

test('unsafe SVG and timed-out drawing keep fallback boardwork and trace the fallback', async () => {
  for (const [generator, reason] of [
    [{ generate: () => copperplate.replace('#A84428', 'royalblue') }, 'unsafe_svg'],
    [{ generate: () => new Promise<string>(() => {}) }, 'timeout'],
  ] as const) {
    const faux = localFaux();
    faux.setResponses([fauxResult(graphTurn)]);
    const result = await createTeacherPlanner(faux.gateway, [], {
      generator: generator as GraphGenerator,
      timeoutMs: 10,
    })(context, []);
    assert.ok(result.ok);
    const [board] = result.actions;
    assert.ok(board.type === 'board');
    assert.equal(board.content, expectedDescription);
    assert.deepEqual(
      result.actions.map(({ type }) => type),
      ['board', 'speak', 'ask'],
    );
    const span = result.spans.find(({ name }) => name === 'graph_generator');
    assert.deepEqual(span?.result, { status: 'fallback', reason });
  }
});

test('a rejected whole turn is retried before any drawing request can run', async () => {
  const faux = localFaux();
  const rejected = {
    ...graphTurn,
    say: ['学生：「我觉得底边会变短」'],
  };
  const { diagram: _omit, ...textOnly } = graphTurn;
  faux.setResponses([
    fauxResult(rejected),
    fauxResult({ ...textOnly, board: { title: '底边与垂高', content: '看底边与高。' } }),
  ]);
  let drawingCalls = 0;
  const plan = createTeacherPlanner(faux.gateway, [], {
    generator: {
      generate: () => {
        drawingCalls += 1;
        return copperplate;
      },
    },
  });
  const result = await plan(context, []);
  assert.ok(result.ok);
  assert.equal(result.trace.guardrails.length, 1);
  assert.equal(drawingCalls, 0);
  assert.equal(faux.state.callCount, 2);
});
