import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  projectKeypointProgress,
  stateAfterScriptBeat,
  validateLessonScript,
} from '../src/lesson-playback.js';
import { canTransition, truncateOnInterrupt } from '../src/state.js';
import {
  compileTeacherTurn,
  maxLessonTurns,
  type TeacherTurnContext,
  type TeacherTurnOutput,
  teacherTurnPolicy,
} from '../src/teacher.js';
import type { TurnPolicy } from '../src/teacher-semantics.js';
import { openingContext } from './teacher-scene-fixture.js';

const styles = ['mastery', 'stuck', 'interrupt', 'prerequisite', 'low-effort'] as const;
type Style = (typeof styles)[number];

function seeded(seed: number) {
  let state = seed;
  return (max: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state >>> 8) % max;
  };
}

function learner(style: Style, turn: number): string {
  if (style === 'stuck') return '我不会做';
  if (style === 'low-effort') return turn === 1 ? ' １！ ' : ' 继续吧。 ';
  return `我试着解释第 ${turn} 个例子的关系。`;
}

function proposal(
  context: TeacherTurnContext,
  policy: TurnPolicy,
  style: Style,
  turn: number,
  random: ReturnType<typeof seeded>,
): TeacherTurnOutput {
  const { keypoints } = projectKeypointProgress(context.keypoints, context.played);
  const openPoints = keypoints.filter(
    (p) => p.status === 'active' || p.status === 'pending',
  ).length;
  const stage =
    policy.mode === 'opening'
      ? 'i_do'
      : style === 'stuck' || style === 'low-effort'
        ? 'we_do'
        : turn >= 1
          ? 'you_do'
          : 'we_do';
  const insert =
    style === 'prerequisite' &&
    policy.mode === 'turn' &&
    policy.allowInsertKeypoint &&
    context.progress.insertedCount === 0;
  const passed =
    policy.mode === 'turn' &&
    stage === 'you_do' &&
    !insert &&
    context.input.kind === 'answer' &&
    (style === 'mastery' || style === 'prerequisite');
  const includeBoard = random(2) === 0;
  const done = passed && openPoints <= 1;

  const output: TeacherTurnOutput = {
    stage,
    say: [`第 ${turn + 1} 轮，我们顺着这个思路继续看。`],
    ...(includeBoard
      ? {
          board: {
            title: `笔记 ${turn + 1}`,
            content: '把两两配对的规律记下来。',
            ...(random(2) === 0 ? { highlight: '两两' } : {}),
          },
        }
      : {}),
  };
  if (passed) output.verified_keypoint = { conclusion: `结论 ${turn}。` };
  if (insert) {
    output.insert_keypoint = {
      id: `prereq-${turn}`,
      title: `前置 ${turn}`,
      objective: '能分组。',
      depth: 'intuition',
    };
  }
  if (done) {
    output.done = true;
  } else {
    output.ask = `比较第 ${turn + 1} 个例子，你看到了什么？`;
    if (policy.allowChoices && stage === 'we_do') {
      output.choices = ['甲', '乙'];
    }
  }
  return output;
}

function trajectory(seed: number, style: Style, fixedCount?: number) {
  const random = seeded(seed);
  const count = fixedCount ?? (style === 'prerequisite' ? 2 : 2 + random(3));
  let context: TeacherTurnContext = {
    ...openingContext,
    seed: `${style}:${seed}`,
    keypoints: Array.from({ length: count }, (_, index) => ({
      ...openingContext.keypoints[index % 2],
      id: `point-${index}`,
      title: `要点 ${index}`,
      status: index ? 'pending' : 'active',
    })),
  };
  let inserts = 0;
  let interrupts = 0;
  let limitCloses = 0;
  let choiceTurns = 0;
  for (let turn = 0; turn < maxLessonTurns + 4; turn++) {
    const policy = teacherTurnPolicy(context);
    const closing = policy.mode === 'turn-limit-close';
    limitCloses += Number(closing);
    const input = closing ? undefined : proposal(context, policy, style, turn, random);
    const result = compileTeacherTurn(context, input);
    assert.ok(result.ok, `${seed}/${style}/${turn}: ${JSON.stringify(result)}`);
    if (result.actions.some((a) => a.type === 'ask' && a.mode === 'choice')) choiceTurns++;

    const script = { keypoints: result.keypoints, actions: [...context.played, ...result.actions] };
    assert.ok(validateLessonScript(script));
    let state = result.initialState;
    assert.ok(canTransition(context.state, state));

    const interrupt =
      style === 'interrupt' &&
      !closing &&
      result.actions.length > 1 &&
      (turn === 0 || random(3) === 0);
    const length = interrupt ? 1 + random(result.actions.length - 1) : result.actions.length;
    for (const [index, beat] of result.actions.entries()) {
      if (index < length) {
        const next = stateAfterScriptBeat(state, beat, false, script);
        assert.ok(next, `invalid playback for ${seed}/${style}/${turn} at ${beat.type}`);
        assert.ok(canTransition(state, next));
        state = next;
      }
    }

    const last = result.actions[length - 1];
    const { played, truncated } = truncateOnInterrupt(script.actions, last.step_id);
    const progress = {
      ...result.progress,
      truncatedCardIds: [
        ...result.progress.truncatedCardIds,
        ...truncated.flatMap((action) => {
          if (action.type === 'new_page') return [action.page_id];
          return 'card_id' in action ? [action.card_id] : [];
        }),
      ],
    };
    inserts += Number(Boolean(result.trace.inserted));
    interrupts += Number(interrupt);
    context = { ...context, keypoints: script.keypoints, played, progress, state };
    if (state === 'completed') {
      assert.ok(!interrupt);
      const { keypoints } = projectKeypointProgress(context.keypoints, played);
      assert.ok(keypoints.every(({ status }) => status === 'completed' || status === 'unverified'));
      assert.ok(validateLessonScript({ keypoints, actions: [...played] }));
      return {
        mastered: keypoints.filter(({ status }) => status === 'completed').length,
        unverified: keypoints.filter(({ status }) => status === 'unverified').length,
        inserts,
        interrupts,
        limitCloses,
        choiceTurns,
        turns: turn + 1,
      };
    }
    if (interrupt) {
      context.generation++;
      context.input = { kind: 'interrupt', text: '先换一种说法。' };
    } else {
      assert.equal(state, 'handoff');
      assert.equal(last.type, 'ask');
      context.input = {
        kind: 'answer',
        ask_step_id: last.step_id,
        text: learner(style, turn + 1),
      };
    }
  }
  assert.fail(`${seed}/${style} did not finish`);
}

for (const style of styles) {
  test(`24 seeded multi-turn trajectories: ${style}`, (t) => {
    const results = Array.from({ length: 24 }, (_, i) => trajectory(5000 + i * 7919, style));
    for (const result of results) {
      assert.ok(result.turns <= maxLessonTurns + 1);
      if (style === 'mastery') {
        assert.ok(result.mastered >= 2 && result.unverified === 0 && result.choiceTurns === 0);
      }
      if (style === 'stuck') assert.ok(result.limitCloses === 1 && result.mastered === 0);
      if (style === 'interrupt') assert.ok(result.interrupts > 0 && result.mastered === 0);
      if (style === 'prerequisite') assert.ok(result.inserts > 0 && result.mastered >= 2);
      if (style === 'low-effort') {
        assert.ok(result.choiceTurns > 0 && result.mastered === 0 && result.limitCloses === 1);
      }
    }
    t.diagnostic(`24 cases passed cleanly within ${maxLessonTurns} turns`);
  });
}
