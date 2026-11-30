import assert from 'node:assert/strict';
import {
  createFauxModelGateway,
  fauxAssistantMessage,
  fauxToolCall,
} from '@eduharness-studio/engine/models';
import { serve } from '@hono/node-server';
import { Type } from '@sinclair/typebox';
import { createServerApp } from '../apps/server/src/app.ts';
import { openStudioDatabase } from '../apps/server/src/db.ts';

const mock = createFauxModelGateway();
const database = openStudioDatabase(process.env.STUDIO_DB_PATH ?? ':memory:');
const opening = {
  stage: 'i_do',
  say: ['把积木排在桌上，每组只放两块，先观察五块积木配对后会剩几块。'],
  board: {
    title: '小物件如何配对',
    content: '先摆出五块积木，试着每两块配成一对。',
    highlight: '五块积木',
  },
  ask: '五块积木每两块一组，最后会怎样？',
};
const transfer = {
  stage: 'we_do',
  say: ['你抓住了两两配对的直觉，这次换成七块积木来试试。'],
  board: {
    title: '换一组数量',
    content: '比较六块与七块积木。',
  },
  ask: '七块积木两两配对，会剩下几块？',
};
const mastered = {
  stage: 'you_do',
  say: [
    '七块确实能配成三对，那块没有伙伴的积木就是换数后仍保留的特征。',
    '现在分别数五块和六块两组，观察差异。',
  ],
  verified_keypoint: {
    conclusion: '按两块一对分组后，还有一块找不到伙伴。',
  },
  board: {
    title: '比较两组物件',
    content: '一组摆五块，另一组摆六块。',
  },
  ask: '两组的配对结果有什么不同？',
};
const prerequisite = {
  stage: 'we_do',
  say: ['没关系，我们先拿出两块积木，看看它们怎样形成一对。'],
  insert_keypoint: {
    id: 'pre-groups',
    title: '两两配对',
    objective: '能将同类物件每两个分为一组。',
    depth: 'intuition',
  },
  board: {
    title: '先认识成对',
    content: '两个同类物件放在一起，组成一对。',
  },
  ask: '四块积木可以分成几对？',
};
const scaffold = {
  stage: 'we_do',
  say: ['先不用写理由，把这两个物件当作一个小组来判断。'],
  board: {
    title: '先做个直觉选择',
    content: '摆出两块积木，每组需要两块。',
  },
  ask: '桌上这两块能不能摆成一对？',
  choices: ['恰好能配成一对', '得各自摆在一边'],
};
const afterSkip = {
  stage: 'we_do',
  say: ['比较配对之后桌上还留下什么。', '再把六块积木排成两行试试看。'],
  board: {
    title: '换个数继续观察',
    content: '现在把物件换成六块。',
  },
  ask: '六块积木两两配对，单独的积木还有几块？',
};

let triedInvalidLegacyField = false;
function nextOutput(prompt) {
  const lines = prompt.split('\n');
  const context = JSON.parse(
    lines.find((line) => line.startsWith('课堂输入：')).slice('课堂输入：'.length),
  );
  const { input, currentAsk } = context;
  if (input.kind === 'interrupt') {
    assert.ok(context.board.some(({ title }) => title === '换个数继续观察'));
    assert.ok(
      context.board.every(
        ({ step }) => Number.isSafeInteger(step) && step > 0 && step <= context.lastPlayed,
      ),
    );
    assert.ok(
      context.dialogue.every(({ evidenceStepIds }) =>
        evidenceStepIds.every((step) => step <= context.lastPlayed),
      ),
    );
    assert.ok(!context.board.some((entry) => 'card_id' in entry || 'step_id' in entry));
    assert.doesNotMatch(prompt, /六块积木两两配对，单独的积木还有几块/);
    return {
      stage: 'we_do',
      say: ['把配成对的积木挪到一边，再数桌面上未配对的积木。'],
      board: {
        title: '沿用桌上的积木',
        content: '每配好一对就把这两块一起移走。',
      },
      ask: '两组各剩一块时，拼起来还能配对吗？',
    };
  }
  // Script teaching decisions against the visible question; do not implement an answer grader here.
  switch (currentAsk?.prompt) {
    case opening.ask:
      return transfer;
    case transfer.ask: {
      if (triedInvalidLegacyField) return mastered;
      triedInvalidLegacyField = true;
      // Legacy resolution field is rejected by guardrails; next attempt succeeds with verified_keypoint.
      return { ...mastered, resolution: { text: '旧字段测试' } };
    }
    case mastered.ask:
      return prerequisite;
    case prerequisite.ask:
      return scaffold;
    case scaffold.ask:
      return afterSkip;
    default:
      throw new Error('Unexpected question in faux teacher scenario');
  }
}

function respond(context) {
  mock.setResponses([respond]);
  const message = context.messages.findLast(({ role }) => role === 'user');
  const prompt = typeof message?.content === 'string' ? message.content : '';
  if (prompt.includes('Create a specific, concise')) {
    return fauxAssistantMessage(
      fauxToolCall('emit_result', {
        value: {
          title: '奇偶性与配对 · 学习路线',
          units: [
            {
              title: '先建立配对直觉',
              lessons: [
                { title: '奇偶性', summary: '从成对物件辨认奇偶性。', depth: 'intuition' },
                { title: '换个数迁移', summary: '把配对方法迁移到新数量。', depth: 'application' },
              ],
            },
          ],
        },
      }),
      { stopReason: 'toolUse' },
    );
  }
  if (prompt.includes('Prepare one concise')) {
    const toolCalls = context.messages.filter(
      (entry) => entry.role === 'toolResult' && entry.toolName === 'mock_calc',
    ).length;
    if (toolCalls < 2) {
      return fauxAssistantMessage(
        fauxToolCall('mock_calc', { amount: 2 + toolCalls, api_key: 'fake-tool-input-secret' }),
        { stopReason: 'toolUse' },
      );
    }
    return fauxAssistantMessage(
      fauxToolCall('emit_result', {
        value: {
          keypoints: [
            {
              id: 'pairing',
              title: '用配对识别落单',
              objective: '每两个物件组成一对。',
              depth: 'intuition',
            },
            {
              id: 'odd-even',
              title: '辨认剩余',
              objective: '判断成对后是否有剩余。',
              depth: 'definition',
            },
          ],
          opening,
        },
      }),
      { stopReason: 'toolUse' },
    );
  }
  return fauxAssistantMessage(fauxToolCall('emit_result', { value: nextOutput(prompt) }), {
    stopReason: 'toolUse',
  });
}

mock.setResponses([respond]);
const app = createServerApp({
  database,
  modelGateway: mock.gateway,
  teacherTools: [
    {
      name: 'mock_calc',
      description: 'A test-only faux calculation hook.',
      parameters: Type.Object({ amount: Type.Number(), api_key: Type.String() }),
      run: ({ amount }) => ({
        amount,
        sum: amount + amount,
        api_key: 'fake-tool-result-secret',
        note: 'test only',
      }),
    },
  ],
});

const server = serve(
  { fetch: app.fetch, hostname: '127.0.0.1', port: Number(process.env.PORT ?? 0) },
  (info) => {
    console.log(
      `[server] eduharness-studio listening on http://127.0.0.1:${info.port} (faux M2-2 browser fixture)`,
    );
  },
);
function shutdown() {
  server.close(() => {
    database.close();
    process.exit(0);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
