import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Action,
  JudgeProjectionError,
  type LessonRecord,
  projectEvidenceMessages,
  projectPlayedDialogue,
} from '../src/index.js';

const fraction = String.raw`\frac{1}{3}`;
const frames: Action[] = [
  { type: 'board', step_id: 1, column: 1, card_id: 'b', content: '等分', formula: fraction },
  {
    type: 'graph',
    step_id: 2,
    column: 2,
    card_id: 'g',
    title: '线段图',
    svg_markup: '<svg>RAW_MARKUP_NOT_EVIDENCE</svg>',
    formula: fraction,
  },
  {
    type: 'ask',
    step_id: 3,
    card_id: 'a',
    prompt: '哪份更长？',
    mode: 'choice',
    options: [
      { id: 'first', label: '第一份' },
      { id: 'second', label: '第二份' },
    ],
  },
  { type: 'keypoint_unverified', step_id: 7, keypoint_id: 'recognition' },
  { type: 'keypoint_complete', step_id: 8, keypoint_id: 'comparison', summary: '同样长才可比较' },
  { type: 'speak', step_id: 9, text: 'UNPLAYED_TAIL_CANARY' },
];
const answer = { kind: 'answer', generation: 1, ask_step_id: 3, text: '第一份' } as const;
const interrupt: LessonRecord = {
  kind: 'interrupt',
  generation: 2,
  previous_generation: 1,
  last_played_step_id: 3,
  truncated_step_ids: [4, 5, 6],
  intent: 'explain',
  text: '请换种方式讲。',
};
const input: Parameters<typeof projectEvidenceMessages>[0] = {
  topic: '分数',
  lesson: { title: '比较分数大小', summary: '解释等长条件。' },
  basisObjective: '用等分建立直觉。',
  played: frames,
  lastPlayedStepId: 8,
  records: [answer, interrupt],
};

test('judge intro is deterministic and every later message comes from the X-Ray public turns', () => {
  const transcript = projectEvidenceMessages(input);
  assert.equal(JSON.stringify(transcript), JSON.stringify(projectEvidenceMessages(input)));
  assert.deepEqual(transcript[0], {
    id: 'm1',
    role: 'learner',
    turn: 0,
    text: '课程主题：分数\n课节：比较分数大小\n入课目标：解释等长条件。\n轻调研目标：用等分建立直觉。',
  });
  assert.deepEqual(
    transcript.map(({ id, role, turn }) => [id, role, turn]),
    [
      ['m1', 'learner', 0],
      ['m2', 'teacher', 1],
      ['m3', 'learner', 1],
    ],
  );
  assert.deepEqual(
    transcript.slice(1).map(({ role, text }) => ({ role, text })),
    projectPlayedDialogue(frames.slice(0, -1), input.records).turns.map(
      ({ role, text, interrupted }) => ({
        role,
        text: interrupted ? `[含插话]\n${text}` : text,
      }),
    ),
  );
  assert.ok(transcript[1].text.includes(`${fraction}\n[图示: 线段图] 公式: ${fraction}`));
  assert.match(transcript[1].text, /\[提问\] 哪份更长？\n选项: 第一份 \/ 第二份/);
  assert.equal(transcript[2].text, '[含插话]\n第一份\n请换种方式讲。');
  assert.doesNotMatch(
    JSON.stringify(transcript),
    /UNPLAYED_TAIL_CANARY|RAW_MARKUP_NOT_EVIDENCE|\[过关\]|\[要点过关\]|\[要点未验证\]/,
  );
});

test('keeps a real cursor-0 interruption with the opening goal, not a fake teacher reply', () => {
  const initial = { ...interrupt, last_played_step_id: 0 };
  const transcript = projectEvidenceMessages({ ...input, records: [initial, answer] });
  assert.equal(transcript[0].text.split('\n\n')[1], '[含插话]\n请换种方式讲。');
  assert.equal(transcript[1].role, 'teacher');
  assert.equal(transcript[2].text, answer.text);
});

test('three messages are accepted when the real answer has no played reply yet', () => {
  const transcript = projectEvidenceMessages({ ...input, records: [answer], lastPlayedStepId: 3 });
  assert.equal(transcript.length, 3);
  assert.deepEqual(transcript.at(-1), { id: 'm3', role: 'learner', turn: 1, text: answer.text });
});

test('public turns strip keypoint machine noise while preserving speech and alternating turns', () => {
  const played: Action[] = [
    ...frames.slice(0, 3),
    { type: 'speak', step_id: 4, text: '核对解释。' },
    { type: 'keypoint_complete', step_id: 5, keypoint_id: 'recognition', summary: '内部结论' },
    { type: 'keypoint_unverified', step_id: 6, keypoint_id: 'comparison' },
  ];
  const records = [answer];
  const transcript = projectEvidenceMessages({ ...input, played, records, lastPlayedStepId: 6 });
  assert.equal(transcript.at(-1)?.text, '核对解释。');
  assert.equal(projectPlayedDialogue(played, records).turns.at(-1)?.text, '核对解释。');
  assert.equal(
    projectPlayedDialogue(played, records, 'teacher-context').turns.at(-1)?.text,
    '核对解释。',
  );
  assert.doesNotMatch(JSON.stringify(transcript), /\[过关\]|\[要点过关\]|\[要点未验证\]/);
});

test('graph actions project concise graph-ir, legacy diagram, and compiled SVG text summaries', () => {
  const structureSpec = {
    kind: 'structure' as const,
    layout: 'flow' as const,
    nodes: [
      { id: 's', label: '起点 S' },
      { id: 'c', label: '中转 C', sublabel: '权重 5' },
      { id: 'b', label: '终点 B' },
    ],
    edges: [
      { from: 's', to: 'c', label: '+5' },
      { from: 'c', to: 'b', label: '-7' },
    ],
    caption: '负权边改写最短路',
  };
  const distributionSpec = {
    kind: 'distribution' as const,
    items: [
      { label: '甲组重症', value: 90 },
      { label: '乙组重症', display: '25%' },
    ],
    unit: '%',
    caption: '病例构成差异',
  };
  const geometrySpec = {
    kind: 'geometry' as const,
    points: [
      { id: 'A', x: 10, y: 80, label: 'A' },
      { id: 'H', x: 50, y: 80, label: '垂足 H' },
      { id: 'C', x: 50, y: 20, label: 'C' },
    ],
    segments: [
      { from: 'A', to: 'H', label: '底边' },
      { from: 'C', to: 'H', label: '高 h' },
    ],
    right_angle: { vertex: 'H', a: 'A', b: 'C' },
  };
  const played: Action[] = [
    {
      type: 'graph',
      step_id: 1,
      column: 1,
      card_id: 'g1',
      title: '路径结构',
      svg_markup: '<svg/>',
      ...({ spec: structureSpec } as Record<string, unknown>),
    },
    {
      type: 'graph',
      step_id: 2,
      column: 2,
      card_id: 'g2',
      title: '构成分布',
      svg_markup: '<svg/>',
      ...({ spec: distributionSpec } as Record<string, unknown>),
    },
    {
      type: 'graph',
      step_id: 3,
      column: 3,
      card_id: 'g3',
      title: '垂线几何',
      svg_markup: '<svg/>',
      ...({ spec: geometrySpec } as Record<string, unknown>),
    },
    {
      type: 'graph',
      step_id: 4,
      column: 1,
      card_id: 'g4',
      title: '旧结构图',
      svg_markup: '<svg/>',
      diagram: {
        nodes: [
          { id: 'x', label: '左表' },
          { id: 'y', label: '右表' },
        ],
        edges: [{ from: 'x', to: 'y', label: 'LEFT JOIN' }],
      },
    },
    {
      type: 'graph',
      step_id: 5,
      column: 2,
      card_id: 'g5',
      title: '历史编译图',
      svg_markup:
        '<svg><rect/><text x="10" y="10">A 重症占比</text><text x="20" y="10">90%</text></svg>',
    },
    { type: 'ask', step_id: 6, card_id: 'a1', mode: 'open', prompt: '哪组占比更高？' },
  ];
  const transcript = projectEvidenceMessages({
    ...input,
    played,
    records: [{ kind: 'answer', generation: 1, ask_step_id: 6, text: '甲组更高。' }],
    lastPlayedStepId: 6,
  });
  const teacherText = transcript[1].text;
  assert.match(
    teacherText,
    /图谱\(结构\): 起点 S -\[\+5\]-> 中转 C\(权重 5\)；中转 C\(权重 5\) -\[-7\]-> 终点 B；说明: 负权边改写最短路/,
  );
  assert.match(teacherText, /图谱\(分布\): 甲组重症 90%；乙组重症 25%；说明: 病例构成差异/);
  assert.match(
    teacherText,
    /图谱\(几何\): 点: A、H\(垂足 H\)、C；线段: A-垂足 H\(底边\)、C-垂足 H\(高 h\)；直角: ∠AHC/,
  );
  assert.match(teacherText, /图谱\(结构\): 左表 -\[LEFT JOIN\]-> 右表/);
  assert.match(teacherText, /图谱: A 重症占比 · 90%/);
});

test('bookkeeping-only teacher turns between learner inputs merge cleanly without breaking alternation', () => {
  const played: Action[] = [
    ...frames.slice(0, 3),
    { type: 'keypoint_unverified', step_id: 4, keypoint_id: 'recognition' },
    { type: 'speak', step_id: 5, text: '我们换个角度看。' },
  ];
  const secondInterrupt: LessonRecord = {
    kind: 'interrupt',
    generation: 3,
    previous_generation: 2,
    last_played_step_id: 4,
    truncated_step_ids: [],
    intent: 'explain',
    text: '再举个例子。',
  };
  const dialogue = projectPlayedDialogue(played, [answer, secondInterrupt]);
  assert.deepEqual(
    dialogue.turns.map(({ role }) => role),
    ['teacher', 'learner', 'teacher'],
  );
  assert.equal(dialogue.turns[1].text, '第一份\n再举个例子。');
  assert.deepEqual(dialogue.recordTurnNumbers, [2, 2]);
  const transcript = projectEvidenceMessages({
    ...input,
    played,
    records: [answer, secondInterrupt],
    lastPlayedStepId: 5,
  });
  assert.deepEqual(
    transcript.map(({ role, turn }) => [role, turn]),
    [
      ['learner', 0],
      ['teacher', 1],
      ['learner', 1],
      ['teacher', 2],
    ],
  );
});

function rejects(change: Partial<typeof input>, code: JudgeProjectionError['code']) {
  assert.throws(
    () => projectEvidenceMessages({ ...input, ...change }),
    (error) =>
      error instanceof JudgeProjectionError && error.code === code && error.message === code,
  );
}

test('refuses an empty lesson, no real input, and fewer than three messages with distinct codes', () => {
  rejects({ played: [], lastPlayedStepId: 0, records: [] }, 'empty_lesson');
  rejects({ records: [{ ...answer, text: ' ' }] }, 'no_student_interaction');
  rejects({ records: [{ ...interrupt, last_played_step_id: 0 }] }, 'insufficient_dialogue');
});

test('refuses a missing cursor, missing or not-yet-played input anchor, or out-of-order records', () => {
  rejects({ lastPlayedStepId: 10 }, 'cursor_mismatch');
  rejects({ lastPlayedStepId: 2 }, 'cursor_mismatch');
  rejects({ records: [{ ...answer, ask_step_id: 2 }] }, 'cursor_mismatch');
  rejects({ records: [{ ...interrupt, last_played_step_id: 4 }] }, 'cursor_mismatch');
  rejects({ records: [{ ...interrupt, last_played_step_id: 7 }, answer] }, 'cursor_mismatch');
  rejects({ records: [{ ...interrupt, truncated_step_ids: [7] }] }, 'cursor_mismatch');
  rejects({ played: [frames[1], ...frames] }, 'cursor_mismatch');
});

test('fails closed on recognizable credential text and unreportable code units, without echoing either', () => {
  rejects(
    { records: [{ ...answer, text: 'OPENAI_API_KEY="synthetic-value-123"' }] },
    'credential_detected',
  );
  rejects({ records: [{ ...answer, text: 'contains\0nul' }] }, 'invalid_evidence_text');
  rejects({ topic: 'contains\uD800unpaired' }, 'invalid_evidence_text');
  assert.ok(projectEvidenceMessages({ ...input, topic: '积木 🧱' })[0].text.includes('🧱'));
});

test('passes macro stage (i_do / we_do / you_do) through to EvidenceMessage for e2-dual-track-v1 while keeping legacy sessions stageless', () => {
  const stagedActions: Action[] = [
    {
      type: 'board',
      step_id: 1,
      column: 1,
      card_id: 'b1',
      stage: 'i_do',
      content: '示例：4 块积木分成 2 对。',
    },
    { type: 'speak', step_id: 2, stage: 'i_do', text: '先看这个小例子，4 块正好两两配对。' },
    {
      type: 'ask',
      step_id: 3,
      card_id: 'a1',
      mode: 'open',
      stage: 'i_do',
      prompt: '换成 5 块会怎样？',
    },
    { type: 'speak', step_id: 4, stage: 'we_do', text: '对，多出一块。那 7 块呢？' },
    {
      type: 'ask',
      step_id: 5,
      card_id: 'a2',
      mode: 'open',
      stage: 'we_do',
      prompt: '7 块能分成几对？',
    },
    { type: 'speak', step_id: 6, stage: 'you_do', text: '现在换个条件考考你。' },
    {
      type: 'ask',
      step_id: 7,
      card_id: 'a3',
      mode: 'open',
      stage: 'you_do',
      prompt: '两个奇数相加会是奇数还是偶数？',
    },
  ];
  const stagedRecords: LessonRecord[] = [
    { kind: 'answer', generation: 1, ask_step_id: 3, text: '会多出一块。' },
    { kind: 'answer', generation: 1, ask_step_id: 5, text: '三对剩一块。' },
    { kind: 'answer', generation: 1, ask_step_id: 7, text: '偶数，因为多出来的两块凑成一对。' },
  ];
  const transcript = projectEvidenceMessages({
    topic: '奇偶性',
    lesson: { title: '两两配对', summary: '理解奇数与偶数。' },
    played: stagedActions,
    records: stagedRecords,
    lastPlayedStepId: 7,
  });
  assert.deepEqual(
    transcript.map(({ id, role, stage }) => [id, role, stage]),
    [
      ['m1', 'learner', 'i_do'],
      ['m2', 'teacher', 'i_do'],
      ['m3', 'learner', 'we_do'],
      ['m4', 'teacher', 'we_do'],
      ['m5', 'learner', 'you_do'],
      ['m6', 'teacher', 'you_do'],
      ['m7', 'learner', 'you_do'],
    ],
  );
  // Legacy stageless sessions omit stage completely.
  const legacy = projectEvidenceMessages(input);
  assert.ok(legacy.every((msg) => !('stage' in msg)));
});
