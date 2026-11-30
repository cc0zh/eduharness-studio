import {
  type Action,
  decideSession,
  type LessonRecord,
  type LessonScript,
  projectKeypointProgress,
  projectOptionalSessionKeypoints,
  type SessionAggregate,
  validateLessonScript,
} from '@eduharness-studio/engine';
import {
  compileTeacherTurn,
  effortSignal,
  type TeacherTurnContext,
  teacherTurnPolicy,
} from '@eduharness-studio/engine/teacher';
import type { sessionDatabase } from './session-db.js';
import type { TeacherOperationLock } from './session-lock.js';
import { buildTeacherContext, sameSession } from './session-store.js';

type Store = ReturnType<typeof sessionDatabase>;

export function createTeacherFallback(
  store: Store,
  traceOffline: (session: SessionAggregate, name: string, durationMs: number) => void,
) {
  function unavailableTurn(
    context: TeacherTurnContext,
    markUnverified: boolean,
    firstLowEffort = false,
  ) {
    const { played, progress } = context;
    const policy = teacherTurnPolicy(context);
    if (policy.mode === 'turn-limit-close') return compileTeacherTurn(context);
    const { keypoints, currentIndex } = projectKeypointProgress(context.keypoints, played);
    const current = keypoints[currentIndex];
    if (!current) throw new Error('Missing active keypoint in teacher fallback');
    const stage = policy.stageProgress.stage;
    if (current.status !== 'active') {
      return compileTeacherTurn(context, {
        stage,
        say: ['保留已经确认的要点，这节课先到这里。'],
        board: { title: '课堂回顾', content: '保留已经确认的要点，这节课先到这里。' },
        done: true,
      });
    }
    const next = keypoints[currentIndex + 1];
    let step = Math.max(progress.highWater, played.at(-1)?.step_id ?? 0);
    const id = `offline-${step + 1}`;
    const actions: Action[] = [];
    const speak = (text: string) => actions.push({ type: 'speak', step_id: ++step, stage, text });
    const board = (point: typeof current, cardId: string) =>
      actions.push({
        type: 'board',
        step_id: ++step,
        column: 1,
        card_id: cardId,
        title: point.title.slice(0, 48),
        content: point.objective.slice(0, 150),
        depth: point.depth,
        stage,
      });
    const unverified = () =>
      actions.push({
        type: 'keypoint_unverified',
        step_id: ++step,
        keypoint_id: current.id,
      });
    const ask = (point: typeof current, cardId: string) =>
      actions.push({
        type: 'ask',
        step_id: ++step,
        card_id: cardId,
        prompt: `围绕「${point.title}」：${point.objective}`.slice(0, 140),
        mode: 'open',
        stage,
      });

    if (firstLowEffort) {
      speak('先不用写理由，选一个最接近直觉的判断。');
      board(current, id);
      actions.push({
        type: 'ask',
        step_id: ++step,
        card_id: `${id}-ask`,
        prompt: `围绕「${current.title}」，哪种判断更接近你的直觉？`.slice(0, 140),
        mode: 'choice',
        stage: 'we_do',
        options: [
          { id: 'intuitive-1', label: '先选一个具体例子试试' },
          { id: 'intuitive-2', label: '先看另一个例子再判断' },
        ],
      });
    } else if (markUnverified && next) {
      speak('先保留刚才的思路，我们顺着下一个具体例子往下看。');
      unverified();
      board(next, id);
      ask(next, `${id}-ask`);
    } else if (markUnverified) {
      speak('先保留刚才的思路，我们回看白板上的关键条件，今天先到这里。');
      board(current, id);
      unverified();
    } else {
      speak('沿用白板上已经确认的内容，我们换一个具体例子试试。');
      board(current, id);
      ask(current, `${id}-ask`);
    }
    return {
      ok: true as const,
      actions,
      keypoints,
      initialState: 'diagnose' as const,
      progress: {
        ...progress,
        highWater: step,
        lowEffortStreak: firstLowEffort ? 1 : progress.lowEffortStreak,
        turnCount: (progress.turnCount ?? 0) + 1,
      },
    };
  }

  function answer(
    expected: SessionAggregate,
    entry: Extract<LessonRecord, { kind: 'answer' }>,
    operation: TeacherOperationLock,
    optionId?: string,
  ) {
    return store.transaction(() => {
      const current = store.load(expected.id);
      if (!current) return { error: 'session_not_found' as const };
      if (
        current.retired ||
        current.generation !== expected.generation ||
        !store.ownsTeacherLock(operation.scope, operation.token) ||
        !sameSession(expected, current)
      ) {
        return { error: 'stale_generation' as const };
      }
      const progress = current.teacher;
      if (!progress) return { error: 'teacher_turn_failed' as const };
      const context = buildTeacherContext(
        current,
        { ...entry, choice: optionId !== undefined },
        progress,
      );
      const signal = effortSignal(context.input);
      const firstLowEffort = signal === 'low' && progress.lowEffortStreak === 0;
      const plan = unavailableTurn(context, !firstLowEffort, firstLowEffort);
      if (!plan.ok) return { error: 'teacher_turn_failed' as const };
      const script: LessonScript = {
        keypoints: plan.keypoints,
        actions: [...context.played, ...plan.actions],
      };
      if (!validateLessonScript(script)) return { error: 'teacher_turn_failed' as const };
      const decision = decideSession(current.id, current, {
        type: 'commit_teacher_answer',
        generation: current.generation,
        ask_step_id: entry.ask_step_id,
        text: entry.text,
        script,
        teacher: plan.progress,
        initialState: plan.initialState,
      });
      if (!decision.ok) return { error: decision.error };
      const updated = store.appendEvents(current.id, decision.events);
      traceOffline(updated, 'teacher_model_unavailable_fallback', 0);
      return { ok: true as const, ...projectOptionalSessionKeypoints(updated) };
    });
  }

  return { unavailableTurn, answer };
}
