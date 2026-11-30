import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectDialogueFeed, projectPersistentBoard } from '../apps/web/src/lesson-playback.ts';

test('projectPersistentBoard resolves highlights to the nearest matching board card and counts dropped misses', () => {
  const actions = [
    {
      type: 'board',
      step_id: 1,
      column: 1,
      card_id: 'c1',
      title: '第一张',
      content: '核心结论：权重决定翻转方向',
      depth: 'intuition',
    },
    {
      type: 'new_page',
      step_id: 2,
      page_id: 'p2',
      title: '第二页',
    },
    {
      type: 'board',
      step_id: 3,
      column: 1,
      card_id: 'c2',
      title: '第二张',
      content: '同样包含：权重决定翻转方向',
      depth: 'application',
    },
    {
      type: 'highlight',
      step_id: 4,
      card_id: 'missing-card',
      target_text: '权重决定翻转方向',
      style: 'highlight',
    },
    {
      type: 'highlight',
      step_id: 5,
      card_id: 'missing-card-2',
      target_text: '白板上完全不存在的短语',
      style: 'highlight',
    },
  ];

  const { pages, droppedHighlights } = projectPersistentBoard(actions);
  assert.equal(pages.length, 2);
  assert.equal(pages[0].cards[0].marks.length, 0);
  assert.equal(pages[1].cards[0].marks.length, 1);
  assert.equal(pages[1].cards[0].marks[0].target, '权重决定翻转方向');
  assert.equal(droppedHighlights, 1);
});

test('projectDialogueFeed strictly follows acknowledged played actions and learner records', () => {
  const played = [
    { type: 'speak', step_id: 1, stage: 'i_do', text: '先看一个例子。' },
    {
      type: 'board',
      step_id: 2,
      column: 1,
      card_id: 'b1',
      title: '示例表',
      content: 'A vs B',
      depth: 'intuition',
    },
    {
      type: 'ask',
      step_id: 3,
      card_id: 'a1',
      mode: 'open',
      stage: 'i_do',
      prompt: '你发现了什么？',
    },
    { type: 'speak', step_id: 4, stage: 'we_do', text: '对，我们来验证一下。' },
  ];
  const records = [
    { kind: 'answer', generation: 1, ask_step_id: 3, text: '人数比例不一样。' },
    {
      kind: 'interrupt',
      generation: 2,
      previous_generation: 1,
      last_played_step_id: 4,
      truncated_step_ids: [5, 6],
      intent: 'explain',
      text: '能再举个例子吗？',
    },
  ];

  const items = projectDialogueFeed(played, records);
  assert.equal(items.length, 4);
  assert.equal(items[0].role, 'teacher');
  assert.equal(items[0].visuals[0].cardId, 'b1');
  assert.equal(items[0].ask?.step_id, 3);
  assert.equal(items[1].role, 'learner');
  assert.equal(items[1].text, '人数比例不一样。');
  assert.equal(items[2].role, 'teacher');
  assert.equal(items[2].lines[0].text, '对，我们来验证一下。');
  assert.equal(items[3].role, 'learner');
  assert.equal(items[3].interrupted, true);
  assert.equal(items[3].text, '能再举个例子吗？');
});
