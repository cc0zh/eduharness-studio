import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stateAfterScriptBeat, validateLessonScript } from '../src/lesson-playback.js';
import type { Action } from '../src/protocol.js';
import { reduceTeachingStage, truncateOnInterrupt } from '../src/state.js';
import {
  compileTeacherTurn,
  createTeacherPlanner,
  maxLessonTurns,
  type TeacherTurnContext,
  teacherTurnPolicy,
} from '../src/teacher.js';
import { teacherSceneInstructions } from '../src/teacher-prompt.js';
import {
  answeredContext,
  localFaux,
  masteredScene,
  verifiedContext,
} from './teacher-scene-fixture.js';

function afterTurns(turnCount: number, base = answeredContext): TeacherTurnContext {
  const played: Action[] = [];
  for (let i = 0; i < turnCount; i++) {
    const stage = i < 2 ? 'i_do' : 'we_do';
    played.push({
      type: 'speak',
      step_id: i * 2 + 1,
      stage,
      text: `第 ${i + 1} 轮口语讲解。`,
    });
    played.push({
      type: 'ask',
      step_id: i * 2 + 2,
      card_id: `ask-${i + 1}`,
      mode: 'open',
      stage,
      prompt: `第 ${i + 1} 轮问题？`,
    });
  }
  const lastStep = played.at(-1)?.step_id ?? 0;
  return {
    ...base,
    played,
    input: { kind: 'answer', ask_step_id: lastStep, text: '我试着推导一下。' },
    progress: { ...base.progress, highWater: lastStep },
  };
}

test('soft stage reminders track turnsInStage and near-cap turns without rejecting stages', () => {
  const ctx = afterTurns(maxLessonTurns - 1);
  const policy = teacherTurnPolicy(ctx);
  assert.equal(policy.mode, 'turn');
  assert.equal(policy.stageProgress.totalTurns, maxLessonTurns - 1);
  assert.equal(policy.stageProgress.stage, 'we_do');
  const prompt = teacherSceneInstructions(policy);
  assert.match(prompt, /软提醒：本课还剩 1 轮即达上限/);
  assert.match(prompt, /已在 we_do 互动 3 轮以上/);
});

test('maxLessonTurns close is honest, does not call a model, does not broadcast unverified jargon, and survives cuts', async () => {
  const context = afterTurns(maxLessonTurns, verifiedContext);
  assert.equal(teacherTurnPolicy(context).mode, 'turn-limit-close');
  const { gateway, state } = localFaux();
  const closed = await createTeacherPlanner(gateway)(context, []);
  assert.ok(closed.ok, JSON.stringify(closed));
  assert.equal(state.callCount, 0);
  const direct = compileTeacherTurn(context, masteredScene);
  assert.ok(direct.ok);
  assert.deepEqual(direct.actions, closed.actions);
  assert.deepEqual(
    closed.actions.map(({ type }) => type),
    ['speak', 'keypoint_unverified', 'keypoint_unverified'],
  );
  assert.doesNotMatch(JSON.stringify(closed.actions), /未验证|不算过关/);
  assert.equal(closed.trace.unverifiedStepId, closed.actions[1].step_id);

  const script = { keypoints: closed.keypoints, actions: [...context.played, ...closed.actions] };
  assert.ok(validateLessonScript(script));
  let stateAtCut = closed.initialState;
  for (const [index, next] of closed.actions.entries()) {
    const last = index === 0 ? context.played.at(-1) : closed.actions[index - 1];
    assert.ok(last);
    const cut = truncateOnInterrupt(script.actions, last.step_id);
    const resumed = compileTeacherTurn({
      ...context,
      played: cut.played,
      state: stateAtCut,
      input: { kind: 'interrupt', text: '等一下。' },
      progress: closed.progress,
    });
    assert.ok(resumed.ok, JSON.stringify(resumed));
    assert.ok(resumed.actions[0].step_id > closed.progress.highWater);
    const updated = stateAfterScriptBeat(stateAtCut, next, false, script);
    assert.ok(updated, `closure beat ${index} cannot play`);
    stateAtCut = updated;
  }
  assert.equal(stateAtCut, 'completed');
});

test('forced close preserves an acknowledged keypoint_complete and only marks remaining open points', () => {
  const base = afterTurns(maxLessonTurns);
  const played: Action[] = [
    ...base.played.slice(0, 2),
    { type: 'keypoint_complete', step_id: 200, keypoint_id: 'pairs', summary: '已确认。' },
    ...base.played.slice(2).map((a) => ({ ...a, step_id: a.step_id + 200 })),
  ];
  const lastStep = played.at(-1)?.step_id ?? 0;
  const closed = compileTeacherTurn({
    ...base,
    played,
    input: { kind: 'answer', ask_step_id: lastStep, text: '明白。' },
    progress: { ...base.progress, highWater: lastStep },
  });
  assert.ok(closed.ok);
  assert.deepEqual(
    closed.actions.flatMap((beat) =>
      beat.type === 'keypoint_unverified' ? [beat.keypoint_id] : [],
    ),
    ['sum'],
  );
  assert.equal(closed.keypoints[0].status, 'completed');
  assert.equal(reduceTeachingStage(played).totalTurns, maxLessonTurns);
});
