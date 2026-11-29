import { classifyInterrupt } from './interrupt-scripts.js';
import {
  type LessonBeat,
  type LessonScript,
  projectKeypointProgress,
  stateAfterScriptBeat,
} from './lesson-playback.js';
import type { Action, Keypoint } from './protocol.js';
import type {
  LessonRecord,
  LessonTraceSpan,
  PlaybackWriteReceipt,
  SessionSnapshot,
  SessionTrace,
} from './session-protocol.js';
import { canTransition, type TeachingState, type TeachingTransition } from './state.js';
import type { TeacherProgress } from './teacher-context.js';
import type { LessonBasis, TeacherTurnTrace } from './teacher-protocol.js';

export const SESSION_EVENT_VERSION = 1;

export interface SessionCreatedPayload {
  version: typeof SESSION_EVENT_VERSION;
  courseId: string;
  lessonId: string;
  topic: string;
  script: LessonScript;
  teacher?: TeacherProgress;
  basis?: LessonBasis;
}

export interface SessionScriptUpdatedPayload {
  generation: number;
  script: LessonScript;
  teacher?: TeacherProgress;
  askStep: number | null;
}

export type SessionEvent =
  | { kind: 'created'; payload: SessionCreatedPayload }
  | { kind: 'state'; payload: TeachingTransition }
  | { kind: 'stream'; payload: { generation: number } }
  | { kind: 'superseded'; payload: { generation: number } }
  | { kind: 'retired'; payload: { generation: number } }
  | { kind: 'beat'; payload: LessonBeat }
  | { kind: 'played-step'; payload: { generation: number; step_id: number } }
  | { kind: 'subtitle'; payload: Extract<LessonRecord, { kind: 'subtitle' }> }
  | { kind: 'answer'; payload: Extract<LessonRecord, { kind: 'answer' }> }
  | { kind: 'interrupt'; payload: Extract<LessonRecord, { kind: 'interrupt' }> }
  | { kind: 'script-updated'; payload: SessionScriptUpdatedPayload }
  | { kind: 'trace'; payload: LessonTraceSpan }
  | { kind: 'teacher-turn'; payload: TeacherTurnTrace };

export interface SessionAggregate {
  id: string;
  version: typeof SESSION_EVENT_VERSION;
  courseId: string;
  lessonId: string;
  topic: string;
  state: TeachingState;
  generation: number;
  retired: boolean;
  lastPlayed: number;
  askStep: number | null;
  script: LessonScript;
  teacher?: TeacherProgress;
  basis?: LessonBasis;
  lastBeat?: LessonBeat;
  lastSubtitle?: Extract<LessonRecord, { kind: 'subtitle' }>;
  lastAnswer?: Extract<LessonRecord, { kind: 'answer' }>;
  interruptedGenerations: number[];
  records: LessonRecord[];
  playedStepIds: number[];
  transitions: TeachingTransition[];
  spans: LessonTraceSpan[];
  teacherTurns: TeacherTurnTrace[];
}

export type SessionError = {
  error: 'session_not_found' | 'stale_generation' | 'unexpected_step';
};

export interface SessionResumeReceipt {
  generation: number;
  last_played_step_id: number;
}

export type SessionCommand =
  | {
      type: 'create';
      courseId: string;
      lessonId: string;
      topic: string;
      script: LessonScript;
      teacher?: TeacherProgress;
      basis?: LessonBasis;
    }
  | { type: 'retire' }
  | { type: 'claim'; receipt?: SessionResumeReceipt }
  | { type: 'issue_beat'; generation: number; action: Action }
  | { type: 'acknowledge'; generation: number; step_id: number }
  | { type: 'answer_offline'; generation: number; ask_step_id: number; text: string }
  | {
      type: 'commit_teacher_answer';
      generation: number;
      ask_step_id: number;
      text: string;
      script: LessonScript;
      teacher: TeacherProgress;
      initialState: TeachingState;
    }
  | {
      type: 'interrupt';
      generation: number;
      last_played_step_id: number;
      text: string;
      nextScript: LessonScript;
      nextTeacher?: TeacherProgress;
      truncatedStepIds: number[];
      initialState?: TeachingState;
    };

export type SessionDecision =
  | {
      ok: true;
      events: SessionEvent[];
      state: SessionAggregate;
      receipt?: PlaybackWriteReceipt;
      beat?: LessonBeat;
    }
  | ({ ok: false } & SessionError);

function cloneTeacher(teacher?: TeacherProgress): TeacherProgress | undefined {
  return teacher ? { ...teacher, truncatedCardIds: [...teacher.truncatedCardIds] } : undefined;
}

export function applySessionEvent(
  current: SessionAggregate | undefined,
  id: string,
  event: SessionEvent,
): SessionAggregate | undefined {
  if (event.kind === 'created') {
    const { payload } = event;
    return {
      id,
      version: payload.version,
      courseId: payload.courseId,
      lessonId: payload.lessonId,
      topic: payload.topic,
      state: 'intake',
      generation: 0,
      retired: false,
      lastPlayed: 0,
      askStep: null,
      script: payload.script,
      teacher: cloneTeacher(payload.teacher),
      basis: payload.basis,
      interruptedGenerations: [],
      records: [],
      playedStepIds: [],
      transitions: [],
      spans: [],
      teacherTurns: [],
    };
  }
  if (!current) return undefined;
  switch (event.kind) {
    case 'state':
      return {
        ...current,
        state: event.payload.to,
        transitions: [...current.transitions, event.payload],
      };
    case 'stream':
      return { ...current, generation: event.payload.generation };
    case 'superseded':
      return current;
    case 'retired':
      return { ...current, retired: true };
    case 'beat':
      return { ...current, lastBeat: event.payload };
    case 'played-step': {
      const stepId = event.payload.step_id;
      const action = current.script.actions.find(({ step_id }) => step_id === stepId);
      const askStep = action?.type === 'ask' ? stepId : current.askStep;
      const teacher =
        action?.type === 'keypoint_unverified' && current.teacher
          ? { ...current.teacher, lowEffortStreak: 0 }
          : current.teacher;
      return {
        ...current,
        lastPlayed: stepId,
        askStep,
        teacher,
        playedStepIds: [...current.playedStepIds, stepId],
      };
    }
    case 'subtitle':
      return {
        ...current,
        lastSubtitle: event.payload,
        records: [...current.records, event.payload],
      };
    case 'answer':
      return {
        ...current,
        askStep: null,
        lastAnswer: event.payload,
        records: [...current.records, event.payload],
      };
    case 'interrupt':
      return {
        ...current,
        generation: event.payload.generation,
        askStep: null,
        interruptedGenerations: [
          ...current.interruptedGenerations,
          event.payload.previous_generation,
        ],
        records: [...current.records, event.payload],
      };
    case 'script-updated':
      return {
        ...current,
        script: event.payload.script,
        teacher: cloneTeacher(event.payload.teacher),
        askStep: event.payload.askStep,
      };
    case 'trace':
      return { ...current, spans: [...current.spans, event.payload] };
    case 'teacher-turn':
      return { ...current, teacherTurns: [...current.teacherTurns, event.payload] };
  }
}

export function reduceSession(
  id: string,
  events: readonly SessionEvent[],
): SessionAggregate | undefined {
  let state: SessionAggregate | undefined;
  for (const event of events) {
    state = applySessionEvent(state, id, event);
  }
  return state;
}

export function projectPlayedActions(
  session: Pick<SessionAggregate, 'lastPlayed' | 'script'>,
): Action[] {
  return session.script.actions.filter(({ step_id }) => step_id <= session.lastPlayed);
}

export function projectOptionalSessionKeypoints(
  session: Pick<SessionAggregate, 'lastPlayed' | 'script' | 'teacher'>,
): { keypoints?: Keypoint[] } {
  return session.teacher
    ? {
        keypoints: projectKeypointProgress(session.script.keypoints, projectPlayedActions(session))
          .keypoints,
      }
    : {};
}

export function projectSessionSnapshot(session: SessionAggregate): SessionSnapshot {
  const playedActions = projectPlayedActions(session);
  return {
    session_id: session.id,
    generation: session.generation,
    last_played_step_id: session.lastPlayed,
    playedActions,
    records: session.records,
    state: session.state,
    askStep: session.askStep,
    keypoints: projectOptionalSessionKeypoints(session).keypoints ?? session.script.keypoints,
  };
}

export function projectSessionTrace(session: SessionAggregate): SessionTrace {
  return {
    generation: session.generation,
    last_played_step_id: session.lastPlayed,
    queued: session.script.actions
      .filter(({ step_id }) => step_id > session.lastPlayed)
      .map(({ step_id, type }) => ({ step_id, type })),
    transitions: session.transitions,
    spans: session.spans,
    playedStepIds: session.playedStepIds,
    ...(session.teacherTurns.length ? { teacherTurns: session.teacherTurns } : {}),
  };
}

function transitionEvent(
  session: SessionAggregate,
  to: TeachingState,
  generation = session.generation,
): SessionEvent[] {
  if (session.state === to) return [];
  if (!canTransition(session.state, to)) {
    throw new Error(`Invalid teaching transition to ${to}`);
  }
  return [
    {
      kind: 'state',
      payload: {
        from: session.state,
        to,
        generation,
        step_id: session.lastPlayed,
      },
    },
  ];
}

function foldEvents(
  initial: SessionAggregate | undefined,
  id: string,
  events: readonly SessionEvent[],
): SessionAggregate {
  let state = initial;
  for (const event of events) {
    state = applySessionEvent(state, id, event);
  }
  if (!state) throw new Error('Session events did not produce a valid aggregate');
  return state;
}

function ownedError(
  session: SessionAggregate | undefined,
  generation: number,
): SessionError | null {
  if (!session) return { error: 'session_not_found' };
  if (session.retired || session.generation !== generation) return { error: 'stale_generation' };
  return null;
}

function decideAcknowledge(
  session: SessionAggregate,
  generation: number,
  stepId: number,
): SessionDecision {
  const err = ownedError(session, generation);
  if (err) return { ok: false, ...err };
  if (session.lastPlayed === stepId) {
    const last = session.lastSubtitle;
    const receipt: PlaybackWriteReceipt =
      last?.kind === 'subtitle' && last.step_id === stepId
        ? { ok: true, record: last }
        : { ok: true };
    return { ok: true, events: [], state: session, receipt };
  }
  const next = session.script.actions.find(({ step_id }) => step_id > session.lastPlayed);
  const sent = session.lastBeat;
  if (
    stepId !== next?.step_id ||
    sent?.generation !== session.generation ||
    sent.action.step_id !== stepId
  ) {
    return { ok: false, error: 'unexpected_step' };
  }
  const nextState = stateAfterScriptBeat(
    session.state,
    next,
    session.askStep !== null,
    session.script,
  );
  if (!nextState) return { ok: false, error: 'unexpected_step' };

  const events: SessionEvent[] = [];
  if (nextState !== session.state) {
    if (!canTransition(session.state, nextState)) {
      return { ok: false, error: 'unexpected_step' };
    }
    events.push({
      kind: 'state',
      payload: {
        from: session.state,
        to: nextState,
        generation: session.generation,
        step_id: stepId,
      },
    });
  }
  events.push({
    kind: 'played-step',
    payload: { generation: session.generation, step_id: stepId },
  });
  let record: Extract<LessonRecord, { kind: 'subtitle' }> | undefined;
  if (next.type === 'speak') {
    record = {
      kind: 'subtitle',
      generation: session.generation,
      step_id: stepId,
      text: next.text,
    };
    events.push({ kind: 'subtitle', payload: record });
  }
  const updated = foldEvents(session, session.id, events);
  return {
    ok: true,
    events,
    state: updated,
    receipt: record ? { ok: true, record } : { ok: true },
  };
}

export function decideSession(
  id: string,
  session: SessionAggregate | undefined,
  command: SessionCommand,
): SessionDecision {
  switch (command.type) {
    case 'create': {
      const events: SessionEvent[] = [
        {
          kind: 'created',
          payload: {
            version: SESSION_EVENT_VERSION,
            courseId: command.courseId,
            lessonId: command.lessonId,
            topic: command.topic,
            script: command.script,
            ...(command.teacher ? { teacher: cloneTeacher(command.teacher) } : {}),
            ...(command.basis ? { basis: command.basis } : {}),
          },
        },
        {
          kind: 'state',
          payload: { from: null, to: 'intake', generation: 0, step_id: 0 },
        },
        {
          kind: 'state',
          payload: { from: 'intake', to: 'diagnose', generation: 1, step_id: 0 },
        },
        {
          kind: 'stream',
          payload: { generation: 1 },
        },
      ];
      return { ok: true, events, state: foldEvents(undefined, id, events) };
    }
    case 'retire': {
      if (!session) return { ok: false, error: 'session_not_found' };
      const events: SessionEvent[] = [
        ...(session.generation > 0
          ? [{ kind: 'superseded' as const, payload: { generation: session.generation } }]
          : []),
        { kind: 'retired' as const, payload: { generation: session.generation } },
      ];
      return { ok: true, events, state: foldEvents(session, id, events) };
    }
    case 'claim': {
      if (!session || session.retired) return { ok: false, error: 'session_not_found' };
      const events: SessionEvent[] = [];
      let current = session;
      if (
        command.receipt &&
        command.receipt.generation === current.generation &&
        command.receipt.last_played_step_id > current.lastPlayed
      ) {
        const ack = decideAcknowledge(
          current,
          command.receipt.generation,
          command.receipt.last_played_step_id,
        );
        if (!ack.ok) return ack;
        events.push(...ack.events);
        current = ack.state;
      }
      if (current.generation > 0) {
        events.push({ kind: 'superseded', payload: { generation: current.generation } });
      }
      const nextGen = current.generation + 1;
      if (current.state === 'intake') {
        events.push(...transitionEvent(current, 'diagnose', nextGen));
      }
      events.push({ kind: 'stream', payload: { generation: nextGen } });
      return { ok: true, events, state: foldEvents(session, id, events) };
    }
    case 'issue_beat': {
      const err = ownedError(session, command.generation);
      if (err) return { ok: false, ...err };
      const current = session!;
      if (
        current.lastBeat?.generation === command.generation &&
        current.lastBeat.action.step_id === command.action.step_id
      ) {
        return { ok: true, events: [], state: current, beat: current.lastBeat };
      }
      const beat: LessonBeat = {
        generation: command.generation,
        seq: (current.lastBeat?.seq ?? 0) + 1,
        action: command.action,
      };
      const events: SessionEvent[] = [{ kind: 'beat', payload: beat }];
      return { ok: true, events, state: foldEvents(current, id, events), beat };
    }
    case 'acknowledge': {
      if (!session) return { ok: false, error: 'session_not_found' };
      return decideAcknowledge(session, command.generation, command.step_id);
    }
    case 'answer_offline': {
      const err = ownedError(session, command.generation);
      if (err) return { ok: false, ...err };
      const current = session!;
      const prev = current.lastAnswer;
      if (prev && prev.ask_step_id === command.ask_step_id && prev.text === command.text) {
        return {
          ok: true,
          events: [],
          state: current,
          receipt: { ok: true, record: prev, ...projectOptionalSessionKeypoints(current) },
        };
      }
      if (current.askStep !== command.ask_step_id || current.state !== 'handoff') {
        return { ok: false, error: 'unexpected_step' };
      }
      const record: Extract<LessonRecord, { kind: 'answer' }> = {
        kind: 'answer',
        generation: command.generation,
        ask_step_id: command.ask_step_id,
        text: command.text,
      };
      const events: SessionEvent[] = [{ kind: 'answer', payload: record }];
      const updated = foldEvents(current, id, events);
      return {
        ok: true,
        events,
        state: updated,
        receipt: { ok: true, record, ...projectOptionalSessionKeypoints(updated) },
      };
    }
    case 'commit_teacher_answer': {
      const err = ownedError(session, command.generation);
      if (err) return { ok: false, ...err };
      const current = session!;
      if (current.askStep !== command.ask_step_id || current.state !== 'handoff') {
        return { ok: false, error: 'unexpected_step' };
      }
      const record: Extract<LessonRecord, { kind: 'answer' }> = {
        kind: 'answer',
        generation: command.generation,
        ask_step_id: command.ask_step_id,
        text: command.text,
      };
      const events: SessionEvent[] = [
        {
          kind: 'script-updated',
          payload: {
            generation: command.generation,
            script: command.script,
            teacher: cloneTeacher(command.teacher),
            askStep: null,
          },
        },
        ...transitionEvent(current, command.initialState, command.generation),
        { kind: 'answer', payload: record },
      ];
      const updated = foldEvents(current, id, events);
      return {
        ok: true,
        events,
        state: updated,
        receipt: { ok: true, record, ...projectOptionalSessionKeypoints(updated) },
      };
    }
    case 'interrupt': {
      const err = ownedError(session, command.generation);
      if (err) return { ok: false, ...err };
      const current = session!;
      const ack = decideAcknowledge(current, command.generation, command.last_played_step_id);
      if (!ack.ok) return ack;
      if (ack.state.state === 'completed') return { ok: false, error: 'unexpected_step' };
      const previousGeneration = ack.state.generation;
      const nextGeneration = previousGeneration + 1;
      const targetState = command.initialState ?? 'diagnose';
      const events: SessionEvent[] = [
        ...ack.events,
        {
          kind: 'script-updated',
          payload: {
            generation: nextGeneration,
            script: command.nextScript,
            ...(command.nextTeacher ? { teacher: cloneTeacher(command.nextTeacher) } : {}),
            askStep: null,
          },
        },
        ...transitionEvent(ack.state, targetState, nextGeneration),
        {
          kind: 'interrupt',
          payload: {
            kind: 'interrupt',
            generation: nextGeneration,
            previous_generation: previousGeneration,
            last_played_step_id: ack.state.lastPlayed,
            truncated_step_ids: command.truncatedStepIds,
            intent: classifyInterrupt(command.text),
            text: command.text,
          },
        },
        { kind: 'stream', payload: { generation: nextGeneration } },
      ];
      const updated = foldEvents(current, id, events);
      return { ok: true, events, state: updated };
    }
  }
}
