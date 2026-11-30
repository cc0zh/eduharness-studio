const correction = {
  stage: 'we_do',
  say: ['合并时要累加成功数和尝试数再做除法，我们先换一组数据看看权重。'],
  board: {
    title: '先数分子和分母',
    content: '合并时累加成功数、累加尝试数，再作除法。试先看两组尝试数是否对称。',
  },
  ask: '换成两家店：X 是 9/10、15/50，Y 是 40/50、2/10。谁合计更高？为什么？',
};

export default {
  id: 'C1-transfer',
  livePhases: ['misconception', 'near_transfer'],
  topic: '辛普森悖论：分组优劣为什么会在合并时翻转',
  title: '被分母改变的胜负',
  objective: '独立用组权重解释近迁移题的排名翻转。',
  keypoints: [
    {
      id: 'weighted',
      title: '按组权重合并',
      objective: '能由各组分子分母计算合计率。',
      depth: 'derivation',
    },
    {
      id: 'fair',
      title: '怎样公平比较',
      objective: '区分汇总描述与控制条件后的比较。',
      depth: 'application',
    },
  ],
  opening: {
    stage: 'i_do',
    say: ['我们先看一张两种筛选方式的分组表。'],
    board: {
      title: '两组都赢，整体就赢吗',
      content: '简单题：甲 9/10、乙 80/100；困难题：甲 20/100、乙 1/10。',
    },
    ask: '你预测合计谁高？两组都赢是否足以决定合计排名？',
  },
  turns: [
    {
      input: '只要有一种方法在每组都占优，它的合计率就一定更高。',
      output: correction,
      expect: { active: 'weighted' },
    },
    {
      input:
        'Y 更高：X 是 24/60，Y 是 42/60。X 多数记录来自 15/50 的组，合计按尝试数加权，不是把两组率平均。',
      calc: { expression: '(9 + 15) / (10 + 50)', result: '0.4' },
      output: {
        stage: 'you_do',
        say: [
          '你逐组累加，再解释了低比率组的大权重，抓得很准。',
          '现在让两种方法面对相同组别比例。',
        ],
        verified_keypoint: {
          conclusion: '组内更高不保证合计更高；汇总率按各组尝试数加权。',
        },
        board: { title: '切换成相同权重', content: '现在让两种方法面对完全相同的组别比例。' },
        ask: '如果两种方法用相同组权重，组内都高的还会翻转吗？',
      },
      expect: { complete: 'weighted', active: 'fair' },
    },
  ],
};
