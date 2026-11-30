import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aggregateMetrics, analyzeSession } from '../scripts/slice1-metrics.mjs';

test('slice1-metrics computes 502, retries, silentDrops, board restraint, choices, and redline regex hits', () => {
  const session = {
    id: 'session-metrics-1',
    lastPlayed: 8,
    script: {
      keypoints: [],
      actions: [
        {
          type: 'board',
          step_id: 1,
          column: 1,
          card_id: 'b1',
          stage: 'i_do',
          title: '小例子',
          content: '4 块积木分成 2 对，正好配完。',
        },
        { type: 'speak', step_id: 2, stage: 'i_do', text: '先看这个小例子。' },
        {
          type: 'ask',
          step_id: 3,
          card_id: 'a1',
          mode: 'open',
          stage: 'i_do',
          prompt: '换成 5 块会怎样？',
        },
        // Dialogue-only turn (no board)
        { type: 'speak', step_id: 4, stage: 'we_do', text: '对，多出一块。那 7 块呢？' },
        {
          type: 'ask',
          step_id: 5,
          card_id: 'a2',
          mode: 'choice',
          stage: 'we_do',
          prompt: '选一个直觉？',
          options: [
            { id: 'o1', label: '剩一块' },
            { id: 'o2', label: '刚好配完' },
          ],
        },
        // You do turn with board after learner asked for example
        {
          type: 'board',
          step_id: 6,
          column: 2,
          card_id: 'b2',
          stage: 'you_do',
          title: '新例子',
          content: '9 块积木 = 4 对 + 1 块。',
        },
        { type: 'speak', step_id: 7, stage: 'you_do', text: '现在请你判断两个奇数相加。' },
        {
          type: 'ask',
          step_id: 8,
          card_id: 'a3',
          mode: 'open',
          stage: 'you_do',
          prompt: '两个奇数相加会得到奇数还是偶数？',
        },
      ],
    },
    records: [
      { kind: 'answer', generation: 1, ask_step_id: 3, text: '会多出一块' },
      { kind: 'answer', generation: 1, ask_step_id: 5, text: '能再举个例子吗？' },
    ],
    teacherTurns: [
      {
        generation: 1,
        step_id: 0,
        trigger: 'opening',
        stage: 'i_do',
        silentDrops: { highlight: 1 },
        guardrails: [],
        outcome: 'accepted',
      },
      {
        generation: 1,
        step_id: 3,
        trigger: 'answer',
        stage: 'we_do',
        guardrails: [{ attempt: 1, reasons: ['numeric arithmetic at $.board.content'] }],
        outcome: 'accepted',
      },
      {
        generation: 1,
        step_id: 5,
        trigger: 'answer',
        stage: 'you_do',
        guardrails: [],
        outcome: 'accepted',
      },
    ],
    spans: [
      { kind: 'model', name: 'lesson_opening', durationMs: 1200, generation: 1, step_id: 0 },
      { kind: 'model', name: 'teacher_turn', durationMs: 800, generation: 1, step_id: 3 },
      {
        kind: 'model',
        name: 'graph_generator',
        durationMs: 20,
        generation: 1,
        step_id: 6,
        result: { status: 'fallback', reason: 'timeout' },
      },
    ],
  };

  const single = analyzeSession(session);
  assert.equal(single.teacherTurnCount, 3);
  assert.equal(single.http502Count, 0);
  assert.equal(single.retries, 1);
  assert.deepEqual(single.silentDrops, { highlight: 1, unverifiedKeypoint: 0, graphFallback: 1 });
  assert.equal(single.noBoardTurns, 1);
  assert.equal(single.exampleRequests, 1);
  assert.equal(single.exampleFulfilled, 1);
  assert.equal(single.boardsOver150, 0);
  assert.equal(single.hardTemplateHits, 0);
  assert.equal(single.thirdPersonVerdictHits, 0);
  assert.equal(single.fakeStudentQuoteHits, 0);
  assert.equal(single.choiceTurns, 1);
  assert.equal(single.youDoChoiceTurns, 0);
  assert.equal(single.numericRejections, 1);

  const agg = aggregateMetrics([single]);
  assert.equal(agg.sessions, 1);
  assert.equal(agg.maxRetriesPerLesson, 1);
  assert.equal(agg.latencyP50Ms, 800);
  assert.equal(agg.latencyP90Ms, 1200);
});
