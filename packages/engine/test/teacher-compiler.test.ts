import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stateAfterScriptBeat } from '../src/lesson-playback.js';
import type { Action } from '../src/protocol.js';
import { reduceTeachingStage, truncateOnInterrupt } from '../src/state.js';
import { compileTeacherTurn, type TeacherTurnContext } from '../src/teacher.js';
import {
  answeredContext,
  masteredScene,
  openingContext,
  scene,
  verifiedContext,
} from './teacher-scene-fixture.js';

function reject(context: TeacherTurnContext, input: unknown, reason?: RegExp) {
  const result = compileTeacherTurn(context, input);
  assert.equal(result.ok, false);
  if (!result.ok && reason) assert.match(result.reasons.join('\n'), reason);
}

test('compiler expands atomic turn with optional board, say[], stage tags, and silent highlight drop count', () => {
  const context = {
    ...openingContext,
    progress: {
      ...openingContext.progress,
      highWater: 19,
      truncatedCardIds: ['s20-panel', 's25-page'],
    },
  };
  const input = {
    ...scene('i_do'),
    say: ['先看五块积木。', '我们两两配对试试。'],
  };
  const result = compileTeacherTurn(context, input);
  assert.ok(result.ok);
  assert.deepEqual(result, compileTeacherTurn(context, input));
  assert.deepEqual(
    result.actions.map(({ type }) => type),
    ['board', 'highlight', 'speak', 'speak', 'ask'],
  );
  const board = result.actions[0];
  assert.ok(board.type === 'board');
  assert.equal(board.column, 1);
  assert.equal(board.stage, 'i_do');
  assert.match(board.card_id, /^s20-panel-/);
  assert.deepEqual(
    result.actions.map(({ step_id }) => step_id),
    [20, 21, 22, 23, 24],
  );
  assert.equal(result.progress.highWater, 24);
  assert.equal(result.trace.stage, 'i_do');
  assert.equal(result.trace.silentDrops, undefined);

  // When highlight target phrase is not found in board.content, silently drop and count it.
  const missedHighlight = compileTeacherTurn(context, {
    ...input,
    board: { title: '积木', content: '五块积木分成两对。', highlight: '不存在的短语' },
  });
  assert.ok(missedHighlight.ok);
  assert.equal(
    missedHighlight.actions.some(({ type }) => type === 'highlight'),
    false,
  );
  assert.deepEqual(missedHighlight.trace.silentDrops, { highlight: 1 });
});

test('dialogue-only turns without board compile cleanly with say[] and open ask', () => {
  const result = compileTeacherTurn(answeredContext, {
    stage: 'we_do',
    say: ['你刚才的想法挺接近了，不过再看一眼剩下的那一块。'],
    ask: '如果总数是 6 块，还会剩吗？',
  });
  assert.ok(result.ok);
  assert.deepEqual(
    result.actions.map(({ type }) => type),
    ['speak', 'ask'],
  );
  assert.equal(result.actions[0].type === 'speak' && result.actions[0].stage, 'we_do');
  assert.equal(result.actions[1].type === 'ask' && result.actions[1].mode, 'open');
});

test('continuing after the right column uses a new page and never reuses retired identifiers', () => {
  const context: TeacherTurnContext = {
    ...answeredContext,
    played: [
      {
        type: 'board',
        title: '旧板书',
        content: '已经展示',
        step_id: 9,
        card_id: 'legacy',
        column: 2,
      },
      ...answeredContext.played,
    ],
    progress: {
      ...answeredContext.progress,
      highWater: 19,
      truncatedCardIds: ['s20-page', 's21-panel', 's23-ask'],
    },
  };
  const result = compileTeacherTurn(context, {
    stage: 'we_do',
    say: ['我们换一页接着看。'],
    board: { title: '接下来', content: '再比较' },
    ask: '哪边多？',
  });
  assert.ok(result.ok);
  assert.deepEqual(
    result.actions.map((beat) =>
      beat.type === 'new_page' ? beat.page_id : 'card_id' in beat ? beat.card_id : beat.type,
    ),
    ['s20-page-2', 's21-panel-2', 'speak', 's23-ask-2'],
  );
  assert.equal(result.actions[1].type === 'board' && result.actions[1].column, 1);
});

test('when paused between verification and completion, only the played outcome can move the active point', () => {
  const passing = compileTeacherTurn(verifiedContext, masteredScene);
  assert.ok(passing.ok);
  for (const [last, expectedPoint] of [
    [11, 'pairs'],
    [12, 'sum'],
  ] as const) {
    const { played } = truncateOnInterrupt([...verifiedContext.played, ...passing.actions], last);
    const context: TeacherTurnContext = {
      ...verifiedContext,
      played,
      progress: passing.progress,
      input: { kind: 'interrupt', text: '先解释刚才说的。' },
    };
    const result = compileTeacherTurn(context, scene('we_do'));
    assert.ok(result.ok);
    assert.equal(result.keypoints.find(({ status }) => status === 'active')?.id, expectedPoint);
    assert.ok(result.actions[0].step_id > passing.progress.highWater);
    assert.equal(
      result.actions.some(({ type }) => type === 'keypoint_complete'),
      false,
    );
  }
});

test('closing turns transition cleanly to completed without broadcasting unverified jargon', () => {
  const earlierPass: Action = {
    type: 'keypoint_complete',
    step_id: 8,
    keypoint_id: 'pairs',
    summary: '先前结论。',
  };
  const context = { ...verifiedContext, played: [earlierPass, ...verifiedContext.played] };
  const { ask: _omit, ...finalScene } = masteredScene;
  const result = compileTeacherTurn(context, { ...finalScene, done: true });
  assert.ok(result.ok);
  assert.deepEqual(
    result.actions.map(({ type }) => type),
    ['speak', 'keypoint_complete'],
  );
  assert.equal(
    result.actions[1].type === 'keypoint_complete' && result.actions[1].keypoint_id,
    'sum',
  );

  // Closing early with open keypoints silently marks keypoint_unverified with zero broadcast noise.
  const earlyClose = compileTeacherTurn(answeredContext, {
    stage: 'we_do',
    say: ['今天我们先聊到这里，下次接着看奇偶和。'],
    done: true,
  });
  assert.ok(earlyClose.ok);
  assert.deepEqual(
    earlyClose.actions.map(({ type }) => type),
    ['speak', 'keypoint_unverified', 'keypoint_unverified'],
  );
  assert.doesNotMatch(JSON.stringify(earlyClose.actions), /未验证|不算过关/);
  const script = {
    keypoints: earlyClose.keypoints,
    actions: [...answeredContext.played, ...earlyClose.actions],
  };
  let st = earlyClose.initialState;
  for (const beat of earlyClose.actions) {
    const next = stateAfterScriptBeat(st, beat, false, script);
    assert.ok(next);
    st = next;
  }
  assert.equal(st, 'completed');

  reject(context, { ...finalScene, done: true, ask: '还要再问吗？' }, /close the lesson/);
  reject(context, { stage: 'we_do', say: ['继续。'] }, /hand off/);
});

test('reduceTeachingStage reduces stage and turnsInStage purely from acknowledged actions', () => {
  assert.deepEqual(reduceTeachingStage([]), {
    stage: 'i_do',
    turnsInStage: 0,
    totalTurns: 0,
    stageHistory: [],
  });
  const played: Action[] = [
    { type: 'speak', step_id: 1, stage: 'i_do', text: '先看例子。' },
    { type: 'ask', step_id: 2, card_id: 'a1', mode: 'open', stage: 'i_do', prompt: '看到什么？' },
    { type: 'speak', step_id: 3, stage: 'i_do', text: '再看一个。' },
    { type: 'ask', step_id: 4, card_id: 'a2', mode: 'open', stage: 'i_do', prompt: '这次呢？' },
    { type: 'speak', step_id: 5, stage: 'we_do', text: '顺着你的思路来。' },
    { type: 'ask', step_id: 6, card_id: 'a3', mode: 'open', stage: 'we_do', prompt: '下一步？' },
  ];
  assert.deepEqual(reduceTeachingStage(played), {
    stage: 'we_do',
    turnsInStage: 1,
    totalTurns: 3,
    stageHistory: ['i_do', 'i_do', 'we_do'],
  });
  assert.deepEqual(reduceTeachingStage(played.slice(0, 4)), {
    stage: 'i_do',
    turnsInStage: 2,
    totalTurns: 2,
    stageHistory: ['i_do', 'i_do'],
  });
});

test('a prerequisite may fill the fourth slot without harsh transfer mutex', () => {
  const extra = { ...answeredContext.keypoints[1], id: 'extra' };
  const context = { ...answeredContext, keypoints: [...answeredContext.keypoints, extra] };
  const inserted = {
    id: 'prereq',
    title: '怎样分成一对',
    objective: '能摆出成对物件。',
    depth: 'intuition' as const,
  };
  const fourth = compileTeacherTurn(context, { ...scene('we_do'), insert_keypoint: inserted });
  assert.ok(fourth.ok);
  assert.equal(fourth.keypoints.length, 4);
  const full = { ...context, keypoints: fourth.keypoints };
  reject(
    full,
    { ...scene('we_do'), insert_keypoint: { ...inserted, id: 'fifth' } },
    /insert_keypoint/,
  );
});

test('closing turn state-machine matrix covers say.length 1..4, verified/already-closed keypoints, and optional board', () => {
  const basePlayed = verifiedContext.played.slice(0, -1);
  const pendingAsk = verifiedContext.played.at(-1)!;
  const oneOpenContext: TeacherTurnContext = {
    ...verifiedContext,
    played: [
      ...basePlayed,
      { type: 'keypoint_complete', step_id: 11, keypoint_id: 'sum', summary: '和已掌握。' },
      { ...pendingAsk, step_id: 12 },
    ],
    input: {
      kind: 'answer',
      ask_step_id: 12,
      text: '因为 7 可以分成 3 对再多出 1 块，所以是奇数。',
    },
    progress: { ...verifiedContext.progress, highWater: 12 },
  };
  const allClosedContext: TeacherTurnContext = {
    ...oneOpenContext,
    played: [
      ...basePlayed,
      { type: 'keypoint_complete', step_id: 11, keypoint_id: 'sum', summary: '和已掌握。' },
      { type: 'keypoint_complete', step_id: 12, keypoint_id: 'pairs', summary: '配对已掌握。' },
      { ...pendingAsk, step_id: 13 },
    ],
    input: { kind: 'answer', ask_step_id: 13, text: '明白了，谢谢老师。' },
    progress: { ...oneOpenContext.progress, highWater: 13 },
  };

  for (const count of [1, 2, 3, 4] as const) {
    const say = Array.from({ length: count }, (_, i) => `结课口语第 ${i + 1} 句。`);
    for (const withBoard of [false, true]) {
      const board = withBoard ? { title: '课堂总结', content: '核心规律已全部确认。' } : undefined;
      // Case A: final keypoint verified on this closing turn (canVerify=true, remainingOpen=0)
      const verifiedClose = compileTeacherTurn(oneOpenContext, {
        stage: 'you_do',
        say,
        ...(board ? { board } : {}),
        verified_keypoint: { conclusion: '两两配对后有剩余即奇数。' },
        done: true,
      });
      assert.ok(verifiedClose.ok, `verifiedClose count=${count} board=${withBoard}`);
      const vScript = {
        keypoints: verifiedClose.keypoints,
        actions: [...oneOpenContext.played, ...verifiedClose.actions],
      };
      let vState = verifiedClose.initialState;
      for (const beat of verifiedClose.actions) {
        const next = stateAfterScriptBeat(vState, beat, false, vScript);
        assert.ok(next, `verifiedClose replay count=${count} board=${withBoard} beat=${beat.type}`);
        vState = next;
      }
      assert.equal(vState, 'completed');

      // Case B: all keypoints already closed before this turn (canVerify=false, remainingOpen=0)
      const alreadyClosed = compileTeacherTurn(allClosedContext, {
        stage: 'you_do',
        say,
        ...(board ? { board } : {}),
        done: true,
      });
      assert.ok(alreadyClosed.ok, `alreadyClosed count=${count} board=${withBoard}`);
      const cScript = {
        keypoints: alreadyClosed.keypoints,
        actions: [...allClosedContext.played, ...alreadyClosed.actions],
      };
      let cState = alreadyClosed.initialState;
      for (const beat of alreadyClosed.actions) {
        const next = stateAfterScriptBeat(cState, beat, false, cScript);
        assert.ok(next, `alreadyClosed replay count=${count} board=${withBoard} beat=${beat.type}`);
        cState = next;
      }
      assert.equal(cState, 'completed');
    }
  }
});
