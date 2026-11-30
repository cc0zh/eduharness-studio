import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  compileTeacherTurn,
  hasFabricatedStudentQuote,
  isStuckOrLowEffort,
  maxLessonTurns,
  type TeacherTurnContext,
  teacherTurnPolicy,
} from '../src/teacher.js';
import { effortSignal } from '../src/teacher-protocol.js';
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

test('honest internal metadata: verified_keypoint only emits keypoint_complete in you_do with substantive answer', () => {
  const passed = compileTeacherTurn(verifiedContext, masteredScene);
  assert.ok(passed.ok);
  assert.deepEqual(
    passed.actions.map(({ type }) => type),
    ['speak', 'keypoint_complete', 'speak', 'ask'],
  );
  assert.equal(
    passed.actions[1].type === 'keypoint_complete' && passed.actions[1].summary,
    '两两配对后 仍有剩余的数是奇数。',
  );

  // In we_do, verified_keypoint is silently ignored (no 502 stage_rejected, no dishonest metadata).
  const inWeDo = compileTeacherTurn(verifiedContext, { ...masteredScene, stage: 'we_do' });
  assert.ok(inWeDo.ok);
  assert.equal(
    inWeDo.actions.some(({ type }) => type === 'keypoint_complete'),
    false,
  );
  assert.deepEqual(inWeDo.trace.silentDrops, { unverifiedKeypoint: 1 });

  // After non-substantive / perfunctory answers, verified_keypoint never writes keypoint_complete.
  for (const text of [
    '我不知道。',
    '我拿不准，给点提示。',
    "I don't know.",
    '请直接告诉我答案。',
    '不知道，能不能给我一个提示？',
    '好的。',
    '…',
    '嗯',
    '嗯，不知道。',
    "OK. I don't know.",
    '继续',
    '随便吧。',
  ]) {
    const res = compileTeacherTurn(
      { ...verifiedContext, input: { kind: 'answer', ask_step_id: 10, text } },
      masteredScene,
    );
    assert.ok(res.ok, text);
    assert.equal(
      res.actions.some(({ type }) => type === 'keypoint_complete'),
      false,
      text,
    );
    assert.deepEqual(res.trace.silentDrops, { unverifiedKeypoint: 1 }, text);
    assert.doesNotMatch(JSON.stringify(res.actions), /未验证|不算过关/, text);
  }
});

test('choices are disabled on regular turns and always forbidden in you_do, allowed only in we_do when stuck/low-effort', () => {
  // Regular opening turn: choices forbidden by schema
  reject(
    openingContext,
    { ...scene('i_do'), choices: ['恰好成对', '剩下一个'] },
    /choices: unexpected field/,
  );

  // Regular substantive answer turn: choices forbidden by schema
  reject(
    answeredContext,
    { ...scene('we_do'), choices: ['恰好成对', '剩下一个'] },
    /choices: unexpected field/,
  );

  // Stuck or perfunctory reply in we_do: choices allowed
  const stuckContext: TeacherTurnContext = {
    ...answeredContext,
    input: { kind: 'answer', ask_step_id: 10, text: '我没懂，随便吧' },
  };
  assert.equal(isStuckOrLowEffort(stuckContext.input), true);
  assert.equal(teacherTurnPolicy(stuckContext).allowChoices, true);
  const okWeDo = compileTeacherTurn(stuckContext, {
    ...scene('we_do'),
    choices: ['正好分完', '多出一块'],
  });
  assert.ok(okWeDo.ok);
  const ask = okWeDo.actions.at(-1);
  assert.ok(ask?.type === 'ask' && ask.mode === 'choice' && ask.options?.length === 2);

  // Stuck reply in you_do: choices STILL forbidden!
  reject(
    stuckContext,
    { ...scene('you_do'), choices: ['正好分完', '多出一块'] },
    /choices are only allowed in we_do/,
  );
  // Stuck reply in i_do: choices STILL forbidden!
  reject(
    stuckContext,
    { ...scene('i_do'), choices: ['正好分完', '多出一块'] },
    /choices are only allowed in we_do/,
  );
});

test('hard redline #4: fabricated student quotes are rejected across say, board, and ask', () => {
  assert.equal(hasFabricatedStudentQuote('学生：「我觉得应该选 A」'), true);
  assert.equal(hasFabricatedStudentQuote('同学：我算出来是 5'), true);
  assert.equal(hasFabricatedStudentQuote('你刚才说得很有意思，我们顺着往下看。'), false);

  reject(
    answeredContext,
    { ...scene('we_do'), say: ['学生：「我觉得结果是 5」，那我们来核对一下。'] },
    /fabricated student quote/,
  );
  reject(
    answeredContext,
    { ...scene('we_do'), board: { title: '回顾', content: '同学：「这里是 10」' } },
    /fabricated student quote/,
  );
  reject(
    answeredContext,
    { ...scene('we_do'), ask: '学生：「我选 B」，你同意吗？' },
    /fabricated student quote/,
  );
});

test('hard redline #2: maxLessonTurns triggers deterministic close without broadcasting unverified jargon', () => {
  const played = Array.from({ length: maxLessonTurns }, (_, i) => ({
    type: 'ask' as const,
    step_id: i + 1,
    card_id: `ask-${i + 1}`,
    mode: 'open' as const,
    stage: 'we_do' as const,
    prompt: `第 ${i + 1} 轮问题`,
  }));
  const atLimit: TeacherTurnContext = {
    ...answeredContext,
    played,
    input: { kind: 'answer', ask_step_id: maxLessonTurns, text: '我再想想。' },
    progress: { ...answeredContext.progress, highWater: maxLessonTurns },
  };
  assert.equal(teacherTurnPolicy(atLimit).mode, 'turn-limit-close');
  const closed = compileTeacherTurn(atLimit);
  assert.ok(closed.ok);
  assert.doesNotMatch(JSON.stringify(closed.actions), /未验证|不算过关/);
  assert.ok(closed.actions.some(({ type }) => type === 'keypoint_unverified'));
});

test('no stage_rejected or revealsOpeningAnswer blocking on direct worked examples in i_do', () => {
  const workedExample = compileTeacherTurn(openingContext, {
    stage: 'i_do',
    say: ['我们先用 4 块积木做个完整示范：4 块正好分成 2 对，最终结果是偶数。'],
    board: { title: '完整示范', content: '4 块 = 2 对 + 0 块（偶数）' },
    ask: '换成 5 块积木，你觉得会多出几块？',
  });
  assert.ok(workedExample.ok);
});

test('compound perfunctory/lazy replies trigger low-effort signal while substantive answers do not', () => {
  for (const text of ['直接告诉我答案吧，我懒得算', '随便，继续吧', '懒得想了']) {
    const input = { kind: 'answer' as const, ask_step_id: 10, text };
    assert.equal(effortSignal(input), 'low', text);
    assert.equal(isStuckOrLowEffort(input), true, text);
  }
  assert.equal(
    effortSignal({ kind: 'answer', ask_step_id: 2, text: '我觉得是3，随便猜的' }),
    undefined,
  );
  assert.equal(
    isStuckOrLowEffort({ kind: 'answer', ask_step_id: 2, text: '我觉得是3，因为两两配对剩一块' }),
    false,
  );
});
