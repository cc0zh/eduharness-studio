import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Value } from '@sinclair/typebox/value';
import { createLiveStudent } from './m3/live-student.mjs';

const key = 'SyntheticJudgeKeyShouldNeverAppear';
const played = [
  { type: 'board', step_id: 1, title: '价格', content: '乙店折后 7 元', formula: '10-3' },
  { type: 'ask', step_id: 2, prompt: '以前的提问', options: [{ label: '旧选项' }] },
  { type: 'highlight', step_id: 3, target_text: '折后 7 元' },
  {
    type: 'ask',
    step_id: 4,
    prompt: '乙店会员的价格是多少？',
    options: [
      { id: 'usual', label: '十元' },
      { id: 'member', label: '七元' },
    ],
    checkpoint: 'verify',
  },
];
const snapshot = {
  state: 'handoff',
  askStep: 4,
  last_played_step_id: 4,
  playedActions: [...played, { type: 'board', step_id: 5, content: '未确认的答案' }],
  records: [{ text: '早先的输入' }],
  teacherTurns: [{ diagnosis: '隐藏诊断' }],
  queued: [{ content: '待播队列' }],
  keypoints: [{ title: '私有规划' }],
};

test('M3 student gets only acknowledged whiteboard material, speech and the current question', async () => {
  const signal = new AbortController().signal;
  const student = createLiveStudent(
    {
      async generate(input) {
        assert.match(input.prompt, /行为阶段：near_transfer/);
        assert.deepEqual(JSON.parse(input.prompt.split('\n').at(-1)), {
          board: [{ type: 'board', title: '价格', content: '乙店折后 7 元', formula: '10-3' }],
          speech: [],
          ask: { prompt: played[3].prompt, options: ['十元', '七元'] },
        });
        assert.doesNotMatch(
          input.prompt,
          /隐藏诊断|未确认的答案|待播队列|早先的输入|以前的提问|私有规划/,
        );
        assert.equal(input.signal, signal);
        assert.equal(input.attempts, 2);
        assert.equal(input.maxTokens, 256);
        assert.equal(Value.Check(input.schema, { text: '  ' }), false);
        assert.equal(Value.Check(input.schema, { text: '字'.repeat(501) }), false);
        assert.equal(Value.Check(input.schema, { text: '七元', diagnosis: 'hidden' }), false);
        return { value: { text: '  七元，因为 10 减 3。  ' } };
      },
    },
    [key],
  );
  assert.equal(await student('near_transfer', snapshot, signal), '七元，因为 10 减 3。');
});

test('M3 student refuses unconfirmed questions and never forwards or returns credentials', async () => {
  const signal = new AbortController().signal;
  let calls = 0;
  const student = createLiveStudent(
    {
      async generate() {
        calls++;
        return { value: { text: `供应商回显 ${key}` } };
      },
    },
    [key],
  );
  await assert.rejects(
    student('follow', { ...snapshot, askStep: 2 }, signal),
    /on-screen interaction/,
  );
  const leakingSnapshot = {
    ...snapshot,
    playedActions: [...played.slice(0, 3), { ...played[3], prompt: key }],
  };
  const refusal = { status: 'student_failed', message: 'unsafe_student_text' };
  await assert.rejects(student('follow', leakingSnapshot, signal), refusal);
  assert.equal(calls, 0);
  await assert.rejects(student('follow', snapshot, signal), refusal);
  assert.equal(calls, 1);
});

test('M3 student scans each raw public text field rather than its JSON encoding', async () => {
  const credential = 'Synthetic"key\\suffix\r\nlast';
  const card = played[0];
  const question = played[3];
  const signal = new AbortController().signal;
  const student = createLiveStudent(
    { generate: () => assert.fail('Unsafe public text must not reach the gateway') },
    [credential],
  );
  for (const [field, board, ask] of [
    ['title', { ...card, title: credential }, question],
    ['content', { ...card, content: credential }, question],
    ['formula', { ...card, formula: credential }, question],
    ['svg', { type: 'graph', step_id: 1, svg_markup: `<svg><!--${credential}--></svg>` }, question],
    ['prompt', card, { ...question, prompt: credential }],
    ['option', card, { ...question, options: [{ label: credential }] }],
    ['credential pattern', { ...card, content: 'api_key": "example-token-value' }, question],
  ]) {
    await assert.rejects(
      student('follow', { ...snapshot, playedActions: [board, ask] }, signal),
      { status: 'student_failed', message: 'unsafe_student_text' },
      field,
    );
  }
});

test('M3 student drops provider error details and does not dispatch on an aborted signal', async () => {
  let calls = 0;
  const student = createLiveStudent(
    {
      async generate() {
        calls++;
        throw new Error(key);
      },
    },
    [key],
  );
  await assert.rejects(student('follow', snapshot, new AbortController().signal), (error) => {
    assert.equal(error.status, 'student_failed');
    assert.equal(error.message, 'student_generation_failed');
    assert.equal(error.cause, undefined);
    return true;
  });
  await assert.rejects(student('follow', snapshot, AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(calls, 1);
});

test('M3 student low-effort prompts guide short perfunctory replies aligned with effortSignal', async () => {
  const prompts = [];
  const student = createLiveStudent(
    {
      async generate(input) {
        prompts.push(input.prompt);
        return { value: { text: '继续吧' } };
      },
    },
    [key],
  );
  await student('low_effort', snapshot, new AbortController().signal);
  await student('low_effort_again', snapshot, new AbortController().signal);
  assert.match(prompts[0], /仅限原样使用.*(?:继续|直接讲吧)/);
  assert.match(prompts[1], /仅限原样使用.*(?:随便|继续)/);
});

test('M3 student reads acknowledged speak beats, scans them for credentials, and supports open terminal handoff beats', async () => {
  const signal = new AbortController().signal;
  const speakOnlySnapshot = {
    state: 'handoff',
    askStep: null,
    last_played_step_id: 2,
    playedActions: [
      { type: 'speak', step_id: 1, text: '先别急着算公式，我们只看方向和步长。' },
      { type: 'speak', step_id: 2, text: '你觉得如果步长太大，下一步会落到哪里？' },
      { type: 'speak', step_id: 3, text: '未确认的后续口语' },
    ],
  };
  let seenView;
  const student = createLiveStudent(
    {
      async generate(input) {
        seenView = JSON.parse(input.prompt.split('\n').at(-1));
        assert.doesNotMatch(input.prompt, /未确认的后续口语/);
        return { value: { text: '可能会直接跨过谷底落到另一边。' } };
      },
    },
    [key],
  );
  const reply = await student('follow', speakOnlySnapshot, signal);
  assert.equal(reply, '可能会直接跨过谷底落到另一边。');
  assert.deepEqual(seenView, {
    board: [],
    speech: ['先别急着算公式，我们只看方向和步长。', '你觉得如果步长太大，下一步会落到哪里？'],
    ask: { prompt: '你觉得如果步长太大，下一步会落到哪里？' },
  });

  // Open-ended ask beat (no options) with speak context.
  const openAskSnapshot = {
    state: 'handoff',
    askStep: 2,
    last_played_step_id: 2,
    playedActions: [
      { type: 'speak', step_id: 1, text: '先把两家店的总样本数摆在一起看。' },
      { type: 'ask', step_id: 2, mode: 'open', prompt: '你会先比较哪两个数？' },
    ],
  };
  await student('follow', openAskSnapshot, signal);
  assert.deepEqual(seenView, {
    board: [],
    speech: ['先把两家店的总样本数摆在一起看。'],
    ask: { prompt: '你会先比较哪两个数？' },
  });

  // Stale askStep on a terminal speak handoff is still refused.
  await assert.rejects(
    student('follow', { ...speakOnlySnapshot, askStep: 1 }, signal),
    /on-screen interaction/,
  );

  // Credential inside speak text is refused before reaching the gateway.
  const leakingSpeak = {
    ...speakOnlySnapshot,
    playedActions: [
      { type: 'speak', step_id: 1, text: `泄露 ${key}` },
      { type: 'speak', step_id: 2, text: '你怎么看？' },
    ],
  };
  const guardStudent = createLiveStudent(
    { generate: () => assert.fail('Unsafe speak text must not reach the gateway') },
    [key],
  );
  await assert.rejects(guardStudent('follow', leakingSpeak, signal), {
    status: 'student_failed',
    message: 'unsafe_student_text',
  });
});
