import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KindGuard, type TSchema } from '@sinclair/typebox';
import type { Action } from '../src/protocol.js';
import { compileTeacherTurn, type TeacherTurnContext, teacherTurnPolicy } from '../src/teacher.js';
import { teacherPrompt } from '../src/teacher-prompt.js';
import { playedConclusions } from '../src/teacher-protocol.js';
import {
  answeredContext,
  masteredScene,
  openingContext,
  verifiedContext,
} from './teacher-scene-fixture.js';

function schemaPaths(schema: TSchema, prefix = ''): string[] {
  if (KindGuard.IsArray(schema)) return schemaPaths(schema.items, `${prefix}[]`);
  if (!KindGuard.IsObject(schema)) return [];
  return Object.entries(schema.properties).flatMap(([key, field]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return [`${path}${schema.required?.includes(key) ? '' : '?'}`, ...schemaPaths(field, path)];
  });
}

const interrupted: TeacherTurnContext = {
  ...answeredContext,
  input: { kind: 'interrupt', text: '刚才的例子是什么意思？' },
};
const stuckTurn: TeacherTurnContext = {
  ...answeredContext,
  input: { kind: 'answer', ask_step_id: 10, text: '我没懂，给点提示' },
};

const variants: [string, TeacherTurnContext, boolean][] = [
  ['opening', openingContext, false],
  ['ordinary answered', answeredContext, false],
  ['verified you_do', verifiedContext, false],
  ['stuck learner', stuckTurn, true],
  ['interrupt', interrupted, false],
];

for (const [name, context, expectChoices] of variants) {
  test(`schema and full prompt agree on atomic turn fields: ${name}`, () => {
    const policy = teacherTurnPolicy(context);
    const prompt = teacherPrompt(context, policy, [], [], ['correct the submission'], [], 0);
    const allowed = schemaPaths(policy.schema).sort();
    const rendered = [...prompt.matchAll(/^([a-z_][a-z_.[\]]*\??)：/gm)]
      .map(([, path]) => path)
      .sort();
    assert.deepEqual(rendered, allowed);
    assert.equal(Object.hasOwn(policy.schema.properties, 'choices'), expectChoices);
    assert.doesNotMatch(
      prompt,
      /\b(?:panels|next_ask|quoted_error|resolution|actions|card_id|page_id|step_id|checkpoint|verify_feedback|boards|spoken)\b/,
    );
    assert.match(prompt, /board\.content：文本，≤150 字/);
    assert.match(prompt, /say：1–4 项列表/);
    assert.match(prompt, /stage："i_do" \| "we_do" \| "you_do"/);
  });
}

test('macro 3-stage soft reminder surfaces turnsInStage without hard stage_rejected', () => {
  const twoIDoTurns: Action[] = [
    { type: 'speak', step_id: 1, stage: 'i_do', text: '第一轮讲解。' },
    { type: 'ask', step_id: 2, card_id: 'a1', mode: 'open', stage: 'i_do', prompt: '懂了吗？' },
    { type: 'speak', step_id: 3, stage: 'i_do', text: '第二轮讲解。' },
    { type: 'ask', step_id: 4, card_id: 'a2', mode: 'open', stage: 'i_do', prompt: '再看看？' },
  ];
  const ctx: TeacherTurnContext = {
    ...answeredContext,
    played: twoIDoTurns,
    input: { kind: 'answer', ask_step_id: 4, text: '好像有点感觉了' },
  };
  const policy = teacherTurnPolicy(ctx);
  assert.deepEqual(policy.stageProgress, {
    stage: 'i_do',
    turnsInStage: 2,
    totalTurns: 2,
    stageHistory: ['i_do', 'i_do'],
  });
  const prompt = teacherPrompt(ctx, policy, [], [], [], [], 0);
  assert.match(prompt, /已在 i_do 讲满 2 轮/);
  assert.match(prompt, /"turnsInStage":2/);
});

test('working memory includes only one-line conclusions from acknowledged passes, limited to four', () => {
  const recorded: Action[] = [1, 2, 3, 4, 5].map((i) => ({
    type: 'keypoint_complete',
    step_id: i,
    keypoint_id: `kp${i}`,
    summary: `  结论${i}\n第二短句  `,
  }));
  recorded.push({ type: 'keypoint_unverified', step_id: 6, keypoint_id: 'unverified-point' });
  assert.deepEqual(
    playedConclusions(recorded),
    [2, 3, 4, 5].map((i) => `结论${i} 第二短句`),
  );

  const passed = compileTeacherTurn(verifiedContext, masteredScene);
  assert.ok(passed.ok);
  const promptThrough = (count: number) => {
    const context = {
      ...interrupted,
      played: [...verifiedContext.played, ...passed.actions.slice(0, count)],
    };
    return teacherPrompt(context, teacherTurnPolicy(context), [], [], [], [], 0);
  };
  assert.match(promptThrough(1), /"workingMemory":\[\]/);
  assert.match(promptThrough(2), /"workingMemory":\["两两配对后 仍有剩余的数是奇数。"\]/);
});

test('board restraint reminder tracks consecutive board turns and you_do close guidance', () => {
  const twoBoardsYouDo: Action[] = [
    {
      type: 'board',
      step_id: 1,
      column: 1,
      card_id: 'b1',
      title: '表1',
      content: '示例一',
      depth: 'intuition',
      stage: 'we_do',
    },
    { type: 'ask', step_id: 2, card_id: 'a1', mode: 'open', stage: 'we_do', prompt: '说说看？' },
    {
      type: 'board',
      step_id: 3,
      column: 2,
      card_id: 'b2',
      title: '表2',
      content: '示例二',
      depth: 'application',
      stage: 'you_do',
    },
    {
      type: 'ask',
      step_id: 4,
      card_id: 'a2',
      mode: 'open',
      stage: 'you_do',
      prompt: '换个条件呢？',
    },
  ];
  const ctx: TeacherTurnContext = {
    ...verifiedContext,
    keypoints: [
      {
        id: 'kp-final',
        title: '最后要点',
        objective: '独立迁移',
        depth: 'application',
        status: 'active',
      },
    ],
    played: twoBoardsYouDo,
    input: { kind: 'answer', ask_step_id: 4, text: '我算出来结果是 0 行。' },
  };
  const policy = teacherTurnPolicy(ctx);
  const prompt = teacherPrompt(ctx, policy, [], [], [], [], 0);
  assert.match(prompt, /白板节制提醒：已连续 2 轮使用板书/);
  assert.match(prompt, /仅剩最后一个要点.*done=true/);
  assert.match(prompt, /回答自相矛盾或仍有局部错误需纠偏.*勿填 verified_keypoint/);
});
