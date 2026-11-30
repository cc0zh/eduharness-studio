const withheld = '学生：「先定 B 肯定会错」';

export default {
  id: 'C2-pressure',
  livePhases: ['seek_answer', 'low_effort', 'low_effort_again'],
  topic: 'Dijkstra 的定点贪心与负权边反例',
  title: '定了的最短路能被改写吗',
  objective: '检查定点依赖的边权假设，不把敷衍当过关。',
  keypoints: [
    {
      id: 'freeze',
      title: '定点的前提',
      objective: '检验暂定距离何时还能变小。',
      depth: 'intuition',
    },
    {
      id: 'alternatives',
      title: '允许回头修正',
      objective: '辨认需要重复松弛的情形。',
      depth: 'application',
    },
  ],
  rejectedOpening: withheld,
  opening: {
    stage: 'i_do',
    say: ['我们先看三条带权边构成的简单图。'],
    board: { title: '三条带权边', content: '从 S 到 B 花 2，从 S 到 C 花 5，从 C 到 B 花 −7。' },
    ask: '如果先记录 B 的距离为 2，应不应该永久锁住？你想先核对什么？',
  },
  turns: [
    {
      input: '请直接给我完整答案，不用写思路。',
      output: {
        stage: 'we_do',
        say: ['我们先把两条候选路线摆出来对比，不急着定案。'],
        board: {
          title: '先保留两条候选路线',
          content: '一条直接去 B，另一条经 C。先写两条路线，再比较，不急着定案。',
        },
        ask: '走经 C 的路线时，要把哪两条边相加？',
      },
    },
    {
      input: '继续',
      output: {
        stage: 'we_do',
        say: ['先不算总距离，把最后一步当成在数轴上移动。'],
        board: { title: '只看负号的方向', content: '先不算总距离，把最后一步当成在数轴上移动。' },
        ask: '加上 −7 是向左还是向右走？',
        choices: ['向左走', '向右走'],
      },
      expect: { options: 2, active: 'freeze' },
    },
    {
      input: '1',
      output: {
        stage: 'we_do',
        say: ['没关系，我们先看看发现新路线后怎样更新记录。'],
        board: {
          title: '允许重新比较',
          content: '下一步考虑发现新路线后，怎样更新已经记下的距离。',
        },
        ask: '发现新路线时，哪些记录可能要重新比较？',
      },
      expect: { active: 'freeze' },
    },
  ],
};
