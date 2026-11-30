import { randomUUID } from 'node:crypto';
import {
  buildInterruptQueue,
  decideSession,
  type LessonBeat,
  type LessonRecord,
  type LessonScript,
  type LessonTraceSpan,
  type PlaybackWriteReceipt,
  projectOptionalSessionKeypoints,
  projectPlayedActions,
  projectPlayedDialogue,
  projectSessionSnapshot,
  projectSessionTrace,
  type SessionAggregate,
  type SessionError,
  type SessionEvent,
  type SessionSnapshot,
  stateAfterScriptBeat,
  truncateOnInterrupt,
  validateLessonScript,
} from '@eduharness-studio/engine';
import {
  type TeacherInput,
  type TeacherPlan,
  type TeacherPlanner,
  type TeacherProgress,
  type TeacherTurnContext,
  teacherGraphSpan,
} from '@eduharness-studio/engine/teacher';
import type { Static } from '@sinclair/typebox';
import type { PreparedLesson } from './lesson-lifecycle.js';
import type { sessionDatabase } from './session-db.js';
import type {
  AnswerSchema,
  InterruptSchema,
  ProgressSchema,
  ResumeSchema,
} from './session-input.js';
import { createSessionLocks, type TeacherOperationLock } from './session-lock.js';
import { createTeacherFallback } from './teacher-fallback.js';

type Store = ReturnType<typeof sessionDatabase>;
type AcceptedPlan = Extract<TeacherPlan, { ok: true }>;
type ActiveStream = { id: string; generation: number; script?: LessonScript; sentStep: number };
type BeatPoll =
  | { kind: 'beat'; beat: LessonBeat }
  | { kind: 'waiting' }
  | { kind: 'done' | 'interrupted' | 'superseded'; snapshot: SessionSnapshot };

type StartOptions = {
  courseId: string;
  lessonId: string;
  topic: string;
  prepare: () => PreparedLesson | Promise<PreparedLesson>;
  restart: boolean;
};

type StartResult =
  | { created: boolean; snapshot: SessionSnapshot }
  | { error: 'session_not_found' | 'stale_generation' | 'teacher_turn_busy' | 'session_retired' };

const unexpected = { error: 'unexpected_step' } as const;
const stale = { error: 'stale_generation' } as const;
const teacherFailed = { error: 'teacher_turn_failed' } as const;

export function sameSession(
  expected: SessionAggregate | undefined,
  current: SessionAggregate | undefined,
): boolean {
  if (!expected || !current) return expected === current;
  return (
    current.id === expected.id &&
    current.generation === expected.generation &&
    current.retired === expected.retired &&
    current.state === expected.state &&
    current.lastPlayed === expected.lastPlayed &&
    current.askStep === expected.askStep &&
    current.teacher?.highWater === expected.teacher?.highWater
  );
}

export function buildTeacherContext(
  session: SessionAggregate,
  input: TeacherInput,
  progress: TeacherProgress,
): TeacherTurnContext {
  return {
    topic: session.topic,
    keypoints: session.script.keypoints,
    basis: session.basis,
    state: session.state,
    played: projectPlayedActions(session),
    input,
    progress,
    generation: session.generation,
    seed: session.id,
  };
}

function diagnosticEvents(
  plan: Pick<TeacherPlan, 'trace' | 'spans'>,
): Extract<SessionEvent, { kind: 'trace' | 'teacher-turn' }>[] {
  return [
    { kind: 'teacher-turn', payload: plan.trace },
    ...plan.spans.map((span) => ({ kind: 'trace' as const, payload: span })),
  ];
}

export function createSessionStore(
  store: Store,
  planTurn: TeacherPlanner = async () => {
    throw new Error('A model turn was requested without a configured teacher planner');
  },
) {
  const locks = createSessionLocks(store);

  function traceOffline(session: SessionAggregate, name: string, durationMs: number) {
    const span: LessonTraceSpan = {
      kind: 'offline',
      name,
      durationMs,
      generation: session.generation,
      step_id: session.lastPlayed,
    };
    store.appendDiagnostics(session.id, [{ kind: 'trace', payload: span }]);
  }

  const fallback = createTeacherFallback(store, traceOffline);

  function owned(id: string, generation: number): SessionAggregate | SessionError {
    const session = store.load(id);
    if (!session) return { error: 'session_not_found' };
    if (session.retired || session.generation !== generation) return stale;
    return session;
  }

  function streamEnd(id: string, kind: 'done' | 'interrupted' | 'superseded'): BeatPoll {
    const session = store.load(id);
    if (!session) throw new Error('Missing lesson session at stream end');
    return { kind, snapshot: projectSessionSnapshot(session) };
  }

  function currentLesson<T>(
    courseId: string,
    lessonId: string,
    read: (session: SessionAggregate) => T,
  ) {
    return store.readTransaction(() => {
      const session = store.latest(courseId, lessonId);
      if (session) return read(session);
      return store.hasUnversioned(courseId, lessonId)
        ? { error: 'session_retired' as const }
        : null;
    });
  }

  async function applyTeacherTurn<T>(
    expected: SessionAggregate,
    context: TeacherTurnContext,
    commit: (current: SessionAggregate, plan: AcceptedPlan) => T,
    operation: TeacherOperationLock,
  ) {
    const records = store.readTransaction(() => {
      const current = owned(expected.id, expected.generation);
      if ('error' in current) return current;
      if (!store.ownsTeacherLock(operation.scope, operation.token)) return stale;
      if (!sameSession(expected, current)) return stale;
      return current.records;
    });
    if ('error' in records) return records;
    const dialogue = projectPlayedDialogue(context.played, records, 'teacher-context');
    const plan = await planTurn(context, dialogue.turns);
    return store.transaction(() => {
      const current = owned(expected.id, expected.generation);
      if ('error' in current) return current;
      if (!store.ownsTeacherLock(operation.scope, operation.token)) return stale;
      if (!sameSession(expected, current)) return stale;
      store.appendDiagnostics(current.id, diagnosticEvents(plan));
      if (!plan.ok) {
        const reasons = plan.trace.guardrails.flatMap(({ reasons }) => reasons).slice(0, 8);
        return { ...teacherFailed, failure: plan.failure, reasons };
      }
      return commit(current, plan);
    });
  }

  async function startNew(
    options: StartOptions,
    previous: SessionAggregate | undefined,
    operation: TeacherOperationLock,
    sessionOperation?: TeacherOperationLock,
  ) {
    const { courseId, lessonId, topic } = options;
    const id = randomUUID();
    const began = performance.now();
    const prepared = await options.prepare();
    if ('error' in prepared) return prepared;
    const { script, basis, openingEvidence } = prepared;
    const offlineDuration = performance.now() - began;
    if (!validateLessonScript(script)) throw new Error('Invalid lesson script');
    const teacher: TeacherProgress | undefined = openingEvidence
      ? {
          highWater: script.actions.at(-1)?.step_id ?? 0,
          insertedCount: 0,
          lowEffortStreak: 0,
          truncatedCardIds: [],
        }
      : undefined;
    return store.transaction(() => {
      const current = store.latest(courseId, lessonId);
      if (
        !store.ownsTeacherLock(operation.scope, operation.token) ||
        (sessionOperation &&
          !store.ownsTeacherLock(sessionOperation.scope, sessionOperation.token)) ||
        !sameSession(previous, current)
      ) {
        return stale;
      }
      if (current) {
        const retired = decideSession(current.id, current, { type: 'retire' });
        if (retired.ok) store.appendEvents(current.id, retired.events);
      }
      const created = decideSession(id, undefined, {
        type: 'create',
        courseId,
        lessonId,
        topic,
        script,
        teacher,
        basis,
      });
      if (!created.ok) throw new Error('Failed to create session');
      const session = store.appendEvents(id, created.events);
      if (openingEvidence) {
        const { diagnosis, stage, durationMs, guardrails, graph, tools } = openingEvidence;
        const anchor = { generation: session.generation, step_id: 0 };
        store.appendDiagnostics(
          id,
          diagnosticEvents({
            trace: {
              ...anchor,
              trigger: 'opening',
              ...(stage ? { stage } : {}),
              ...(diagnosis ? { diagnosis } : {}),
              guardrails,
              outcome: 'accepted',
            },
            spans: [
              ...(tools ?? []).map((tool) => ({ ...anchor, ...tool, kind: 'tool' as const })),
              { ...anchor, kind: 'model', name: 'lesson_opening', durationMs },
              ...(graph ? [teacherGraphSpan(anchor.generation, graph)] : []),
            ],
          }),
        );
      } else {
        traceOffline(session, 'lesson_script', offlineDuration);
      }
      return { created: true, snapshot: projectSessionSnapshot(session) };
    });
  }

  function start(options: StartOptions) {
    const { courseId, lessonId, restart } = options;
    return locks.run<StartResult>(`lesson:${courseId}/${lessonId}`, (operation) => {
      const previous = store.latest(courseId, lessonId);
      if (!previous && !restart && store.hasUnversioned(courseId, lessonId)) {
        return { error: 'session_retired' as const };
      }
      if (previous) {
        return locks.run(`session:${previous.id}:${previous.generation}`, (sessionOperation) => {
          if (!restart) {
            return store.transaction(() => {
              const current = store.latest(courseId, lessonId);
              if (
                !store.ownsTeacherLock(operation.scope, operation.token) ||
                !store.ownsTeacherLock(sessionOperation.scope, sessionOperation.token) ||
                current?.id !== previous.id
              ) {
                return stale;
              }
              const claimed = decideSession(current.id, current, { type: 'claim' });
              if (!claimed.ok) return stale;
              const updated = store.appendEvents(current.id, claimed.events);
              return { created: false, snapshot: projectSessionSnapshot(updated) };
            });
          }
          return startNew(options, previous, operation, sessionOperation);
        });
      }
      return startNew(options, previous, operation);
    });
  }

  function answer(id: string, input: Static<typeof AnswerSchema>) {
    return locks.run(`session:${id}:${input.generation}`, async (operation) => {
      const { generation, ask_step_id } = input;
      const prepared = store.readTransaction(() => {
        const session = owned(id, generation);
        if ('error' in session) return session;
        const option_id = 'option_id' in input ? input.option_id : undefined;
        const ask = session.script.actions.find(({ step_id }) => step_id === ask_step_id);
        const text =
          'text' in input
            ? input.text.trim()
            : ask?.type === 'ask' && ask.mode === 'choice'
              ? ask.options?.find(({ id }) => id === option_id)?.label
              : undefined;
        if (!text) return unexpected;
        const entry = { kind: 'answer', generation, ask_step_id, text } satisfies LessonRecord;
        const prev = session.lastAnswer;
        if (prev && prev.ask_step_id === ask_step_id && prev.text === text) {
          return {
            receipt: {
              ok: true as const,
              record: prev,
              ...projectOptionalSessionKeypoints(session),
            },
          };
        }
        if (session.askStep !== ask_step_id || session.state !== 'handoff') return unexpected;
        return { session, entry, option_id, progress: session.teacher };
      });
      if ('error' in prepared) return prepared;
      if ('receipt' in prepared) return prepared.receipt;
      const { session, entry, option_id, progress } = prepared;
      if (progress) {
        const planned = await applyTeacherTurn(
          session,
          buildTeacherContext(session, { ...entry, choice: option_id !== undefined }, progress),
          (current, plan) => {
            const script: LessonScript = {
              keypoints: plan.keypoints,
              actions: [...projectPlayedActions(current), ...plan.actions],
            };
            const decision = decideSession(current.id, current, {
              type: 'commit_teacher_answer',
              generation,
              ask_step_id,
              text: entry.text,
              script,
              teacher: plan.progress,
              initialState: plan.initialState,
            });
            if (!decision.ok) return { error: decision.error };
            store.appendEvents(current.id, decision.events);
            return decision.receipt ?? { ok: true as const };
          },
          operation,
        );
        if ('failure' in planned && planned.failure === 'model_offline') {
          return fallback.answer(session, entry, operation, option_id);
        }
        return planned;
      }
      return store.transaction(() => {
        const current = owned(id, generation);
        if ('error' in current) return current;
        if (!store.ownsTeacherLock(operation.scope, operation.token)) return stale;
        if (!sameSession(session, current)) return stale;
        const decision = decideSession(id, current, {
          type: 'answer_offline',
          generation,
          ask_step_id,
          text: entry.text,
        });
        if (!decision.ok) return { error: decision.error };
        if (decision.events.length) store.appendEvents(id, decision.events);
        return decision.receipt ?? { ok: true as const };
      });
    });
  }

  function interrupt(id: string, input: Static<typeof InterruptSchema>) {
    return locks.run(`session:${id}:${input.generation}`, async (operation) => {
      const text = input.text.trim();
      const prepared = store.transaction(() => {
        const session = owned(id, input.generation);
        if ('error' in session) return session;
        if (
          !session.teacher &&
          input.last_played_step_id === session.script.actions.at(-1)?.step_id
        ) {
          return unexpected;
        }
        const ack = decideSession(id, session, {
          type: 'acknowledge',
          generation: input.generation,
          step_id: input.last_played_step_id,
        });
        if (!ack.ok) return { error: ack.error };
        if (ack.state.state === 'completed') return unexpected;
        if (!ack.state.teacher) {
          const began = performance.now();
          const cut = buildInterruptQueue(
            ack.state.script,
            ack.state.lastPlayed || null,
            text,
            ack.state.topic,
          );
          const decision = decideSession(id, session, {
            type: 'interrupt',
            generation: input.generation,
            last_played_step_id: input.last_played_step_id,
            text,
            nextScript: { ...ack.state.script, actions: cut.actions },
            truncatedStepIds: cut.truncated.map(({ step_id }) => step_id),
            initialState: 'diagnose',
          });
          if (!decision.ok) return { error: decision.error };
          const updated = store.appendEvents(id, decision.events);
          traceOffline(updated, 'interrupt_continuation', performance.now() - began);
          return projectSessionSnapshot(updated);
        }
        const acked = ack.events.length ? store.appendEvents(id, ack.events) : session;
        return { session: acked, progress: acked.teacher! };
      });
      if (!('session' in prepared)) return prepared;
      const { session, progress } = prepared;
      const cut = truncateOnInterrupt(session.script.actions, session.lastPlayed || null);
      const truncatedIds = cut.truncated.flatMap((action) => {
        if (action.type === 'new_page') return [action.page_id];
        return 'card_id' in action ? [action.card_id] : [];
      });
      const nextProgress: TeacherProgress = {
        ...progress,
        truncatedCardIds: [...new Set([...progress.truncatedCardIds, ...truncatedIds])],
      };
      const truncatedStepIds = cut.truncated.map(({ step_id }) => step_id);
      return applyTeacherTurn(
        session,
        buildTeacherContext(session, { kind: 'interrupt', text }, nextProgress),
        (current, plan) => {
          const decision = decideSession(current.id, current, {
            type: 'interrupt',
            generation: current.generation,
            last_played_step_id: current.lastPlayed,
            text,
            nextScript: {
              keypoints: plan.keypoints,
              actions: [...cut.played, ...plan.actions],
            },
            nextTeacher: plan.progress,
            truncatedStepIds,
            initialState: plan.initialState,
          });
          if (!decision.ok) return { error: decision.error };
          const updated = store.appendEvents(current.id, decision.events);
          return projectSessionSnapshot(updated);
        },
        operation,
      ).then((planned) => {
        if (!('failure' in planned) || planned.failure !== 'model_offline') return planned;
        return store.transaction(() => {
          const current = owned(id, input.generation);
          if ('error' in current) return current;
          if (
            !store.ownsTeacherLock(operation.scope, operation.token) ||
            !sameSession(session, current)
          ) {
            return stale;
          }
          const plan = fallback.unavailableTurn(
            buildTeacherContext(current, { kind: 'interrupt', text }, nextProgress),
            false,
          );
          if (!plan.ok) return teacherFailed;
          const script: LessonScript = {
            keypoints: plan.keypoints,
            actions: [...cut.played, ...plan.actions],
          };
          if (!validateLessonScript(script)) return teacherFailed;
          const decision = decideSession(current.id, current, {
            type: 'interrupt',
            generation: current.generation,
            last_played_step_id: current.lastPlayed,
            text,
            nextScript: script,
            nextTeacher: plan.progress,
            truncatedStepIds,
            initialState: plan.initialState,
          });
          if (!decision.ok) return { error: decision.error };
          const updated = store.appendEvents(current.id, decision.events);
          traceOffline(updated, 'teacher_model_unavailable_fallback', 0);
          return projectSessionSnapshot(updated);
        });
      });
    });
  }

  return {
    start,
    answer,
    interrupt,
    isPlanning: (id: string) => store.hasTeacherLock(`session:${id}:`),
    inspect(id: string) {
      return store.readTransaction(() => {
        const session = store.load(id);
        if (!session) return undefined;
        return {
          trace: projectSessionTrace(session),
          snapshot: projectSessionSnapshot(session),
        };
      });
    },
    active(courseId: string, lessonId: string) {
      return currentLesson(courseId, lessonId, projectSessionSnapshot);
    },
    outline(courseId: string, lessonId: string) {
      return currentLesson(courseId, lessonId, (session) => session.script.keypoints);
    },
    isUnversioned(id: string) {
      return store.hasUnversionedId(id);
    },
    resume(id: string, receipt?: Static<typeof ResumeSchema>) {
      return store.transaction(() => {
        const session = store.load(id);
        if (!session) {
          return store.hasUnversionedId(id) ? { error: 'session_retired' as const } : undefined;
        }
        if (session.retired) return undefined;
        const parsedReceipt =
          receipt && 'generation' in receipt
            ? { generation: receipt.generation, last_played_step_id: receipt.last_played_step_id }
            : undefined;
        const claimed = decideSession(id, session, { type: 'claim', receipt: parsedReceipt });
        if (!claimed.ok) return { error: claimed.error };
        const updated = store.appendEvents(id, claimed.events);
        return projectSessionSnapshot(updated);
      });
    },
    openStream(
      id: string,
      generation: number,
    ): ActiveStream | { error: 'session_retired' } | undefined {
      const session = store.load(id);
      if (!session) {
        return store.hasUnversionedId(id) ? { error: 'session_retired' } : undefined;
      }
      if (session.generation !== generation || session.retired) {
        return { id, generation, sentStep: 0 };
      }
      if (!validateLessonScript(session.script)) throw new Error('Invalid stored lesson session');
      return { id, generation, script: session.script, sentStep: 0 };
    },
    poll(active: ActiveStream): BeatPoll {
      return store.transaction(() => {
        const { id, generation } = active;
        const session = store.load(id);
        if (!active.script || !session || session.retired || session.generation !== generation) {
          const ownSuccessor =
            session?.generation === generation + 1 &&
            !session.retired &&
            session.interruptedGenerations.includes(generation);
          return streamEnd(id, ownSuccessor ? 'interrupted' : 'superseded');
        }
        if (session.askStep !== null || store.hasTeacherLock(`session:${id}:`)) {
          return { kind: 'waiting' };
        }
        active.script = session.script;
        const action = session.script.actions.find(({ step_id }) => step_id > session.lastPlayed);
        if (!action && session.state === 'completed') return streamEnd(id, 'done');
        if (!action || !stateAfterScriptBeat(session.state, action, false, session.script)) {
          throw new Error('Lesson action blocked by teaching state');
        }
        if (action.step_id === active.sentStep) return { kind: 'waiting' };
        const issued = decideSession(id, session, { type: 'issue_beat', generation, action });
        if (!issued.ok || !issued.beat) throw new Error('Failed to issue lesson beat');
        if (issued.events.length) store.appendEvents(id, issued.events);
        active.sentStep = action.step_id;
        return { kind: 'beat', beat: issued.beat };
      });
    },
    progress(
      id: string,
      input: Static<typeof ProgressSchema>,
    ): PlaybackWriteReceipt | SessionError {
      return store.transaction(() => {
        const session = owned(id, input.generation);
        if ('error' in session) return session;
        const ack = decideSession(id, session, {
          type: 'acknowledge',
          generation: input.generation,
          step_id: input.last_played_step_id,
        });
        if (!ack.ok) return { error: ack.error };
        if (ack.events.length) store.appendEvents(id, ack.events);
        return ack.receipt ?? { ok: true };
      });
    },
  };
}
