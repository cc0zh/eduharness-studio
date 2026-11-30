// Course-planner fixtures use topic-specific plans, not the offline lesson generator.
export function countingScene(stage = 'i_do') {
  return {
    stage,
    say: ['把两组物件合在一起，再数一数。'],
    board: {
      title: '先观察合并',
      content: '2 + 3 = ?',
      highlight: '2 + 3',
    },
    ask: '两组合并后共有多少？',
  };
}

export function firstLesson(counting) {
  if (counting)
    return {
      keypoints: [
        {
          id: 'group-sizes',
          title: '数出两组物件',
          objective: '分别数出物件数。',
          depth: 'intuition',
        },
        {
          id: 'merged-total',
          title: '核对合并总数',
          objective: '合并后重新计数。',
          depth: 'application',
        },
      ],
      opening: countingScene('i_do'),
    };
  return {
    keypoints: [
      {
        id: 'thermometer',
        title: '辨认温度计读数',
        objective: '区分显示值和被测对象。',
        depth: 'intuition',
      },
      {
        id: 'conditions',
        title: '找出测温条件',
        objective: '判断读数是否已稳定。',
        depth: 'definition',
      },
      {
        id: 'compare',
        title: '复核温度变化',
        objective: '用同一测量条件比较两次温度。',
        depth: 'application',
      },
    ],
    opening: {
      stage: 'i_do',
      say: ['同一杯水，两个读数。'],
      board: {
        title: '杯水的两次读数',
        content: '刚放入：21 ℃。等一分钟：24 ℃。',
      },
      ask: '这两个读数能直接证明水变热了吗？',
    },
  };
}
