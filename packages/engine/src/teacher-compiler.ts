import { Value } from '@sinclair/typebox/value';
import {
  type ActionDraft,
  projectKeypointProgress,
  stateAfterScriptBeat,
  validateLessonScript,
} from './lesson-playback.js';
import type { Action, Keypoint } from './protocol.js';
import type { TeachingState } from './state.js';
import {
  hasSensitiveFields,
  schemaReasons,
  sensitiveOutputReason,
} from './structured-model-output.js';
import {
  auditTeacherNumbers,
  bindTeacherNumbers,
  type ResolvedTeacherTurn,
} from './teacher-numeric.js';
import type { TeacherCalculation } from './teacher-prompt.js';
import {
  normalizeReply,
  oneLine,
  type TeacherSilentDrops,
  type TeacherTurnContext,
  type TeacherTurnTrace,
  teacherAnswerEvidence,
} from './teacher-protocol.js';
import {
  isOpenKeypoint,
  type TeacherGraphDraft,
  type TurnPolicy,
  teacherTurnPolicy,
} from './teacher-semantics.js';

// ---------------------------------------------------------------------------
// 4 Thin Hard Redlines (No stage_rejected, no revealsOpeningAnswer, no 70-beat cap)
// 1. Credentials / sensitive fields
// 2. Lesson max turn ceiling (turn-limit-close)
// 3. Board numeric bindings + calc_verify audit
// 4. No fabricated student quotes ("学生：「…」")
// ---------------------------------------------------------------------------

const fabricatedStudentQuotePattern =
  /(?:(?:学生|同学|学习者)\s*[:：]\s*[「“"『']|(?:^|\n)\s*(?:学生|同学|学习者)\s*[:：])/u;

export function hasFabricatedStudentQuote(text: string): boolean {
  return fabricatedStudentQuotePattern.test(text);
}

function sceneHasFabricatedStudentQuote(scene: ResolvedTeacherTurn): boolean {
  const texts = [
    ...scene.say,
    scene.board?.title,
    scene.board?.content,
    scene.diagram?.title,
    scene.diagram?.description,
    scene.ask,
    scene.hint,
    ...(scene.choices ?? []),
  ];
  return texts.some((value) => value !== undefined && hasFabricatedStudentQuote(value));
}

function guardTeacherTurn(
  context: TeacherTurnContext,
  scene: ResolvedTeacherTurn,
  policy: TurnPolicy,
  calculations: readonly TeacherCalculation[],
) {
  const { keypoints, currentIndex } = projectKeypointProgress(context.keypoints, context.played);
  const current = keypoints[currentIndex];
  const following = keypoints[currentIndex + 1];
  const evidence = teacherAnswerEvidence(context);
  const inserted = scene.insert_keypoint;
  const reasons: string[] = [];

  if (context.input.kind === 'answer' && !evidence.ask) {
    reasons.push('answer must match the acknowledged, pending ask');
  }

  // Hard redline #4: forbid fabricated student quotes
  if (sceneHasFabricatedStudentQuote(scene)) {
    reasons.push('fabricated student quote is forbidden');
  }

  // Choice gate: regular turns & you_do never allow choices; only we_do when stuck/low-effort
  if (scene.choices) {
    if (!policy.allowChoices || scene.stage !== 'we_do') {
      reasons.push('choices are only allowed in we_do when the learner is stuck or low-effort');
    } else if (new Set(scene.choices.map(normalizeReply)).size !== scene.choices.length) {
      reasons.push('choice labels must be distinct');
    }
  }

  // Closing vs handoff consistency
  const closing = Boolean(scene.done);
  if (closing && scene.ask) {
    reasons.push('close the lesson without handing off again');
  }
  if (!closing && !scene.ask) {
    reasons.push('hand off with one question');
  }

  // Optional prerequisite insertion (no harsh transfer/diagnosis mutex)
  if (inserted) {
    if (current?.status !== 'active') {
      reasons.push('cannot insert a prerequisite when no active keypoint remains');
    } else if (keypoints.some(({ id }) => id === inserted.id)) {
      reasons.push('a prerequisite must have a new ID');
    }
  }

  // Hard redline #3: numeric arithmetic & consistency audit
  reasons.push(...auditTeacherNumbers(scene, calculations));

  if (reasons.length) return { ok: false as const, reasons };

  // Honest internal metadata: only write verified keypoint when in you_do with substantive answer evidence.
  const canVerify =
    Boolean(scene.verified_keypoint) &&
    scene.stage === 'you_do' &&
    evidence.substantive &&
    current?.status === 'active' &&
    !inserted;

  const silentDrops: TeacherSilentDrops = {};
  if (scene.verified_keypoint && !canVerify) {
    silentDrops.unverifiedKeypoint = 1;
  }

  const trace: Pick<
    TeacherTurnTrace,
    'stage' | 'inserted' | 'unverified' | 'unverifiedStepId' | 'silentDrops'
  > = { stage: scene.stage };

  if (inserted && current) {
    keypoints[currentIndex] = { ...current, status: 'pending' };
    keypoints.splice(currentIndex, 0, { ...inserted, status: 'active' });
    trace.inserted = { id: inserted.id, title: inserted.title, before: current.id };
  }

  return {
    ok: true as const,
    keypoints,
    current,
    following,
    trace,
    silentDrops,
    canVerify,
    closing,
    changedPoint: Boolean(inserted || (following && canVerify)),
    teachingPoint: inserted ?? (canVerify && following ? following : current),
  };
}

// ---------------------------------------------------------------------------
// Deterministic Action[] Compiler
// ---------------------------------------------------------------------------

function boardPlacement(played: readonly Action[]) {
  let column = 0;
  let resolvedOnPage = false;
  for (const beat of played) {
    if (beat.type === 'new_page') {
      column = 0;
      resolvedOnPage = false;
    } else if (beat.type === 'board' || beat.type === 'graph' || beat.type === 'new_column') {
      column = Math.max(column, beat.column);
    } else if (beat.type === 'keypoint_complete' || beat.type === 'keypoint_unverified') {
      resolvedOnPage = true;
    }
  }
  return { column, resolvedOnPage };
}

function idAllocator(context: TeacherTurnContext) {
  const used = new Set(['opening', ...context.progress.truncatedCardIds]);
  for (const beat of context.played) {
    if (beat.type === 'new_page') used.add(beat.page_id);
    if ('card_id' in beat) used.add(beat.card_id);
  }
  return (step: number, kind: 'page' | 'panel' | 'ask') => {
    const base = `s${step}-${kind}`;
    let id = base;
    let suffix = 1;
    while (used.has(id)) id = `${base}-${++suffix}`;
    used.add(id);
    return id;
  };
}

function shuffledOptions(labels: readonly string[], seed: string) {
  let hash = 2166136261;
  for (const char of seed) hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 16777619);
  const options = labels.map((label, index) => ({ id: `option-${index + 1}`, label }));
  for (let i = options.length - 1; i > 0; i--) {
    hash = Math.imul(hash, 1664525) + 1013904223;
    const j = (hash >>> 16) % (i + 1);
    [options[i], options[j]] = [options[j], options[i]];
  }
  return options;
}

const reject = (reasons: string[]) => ({ ok: false as const, reasons });

function scheduleBeats(context: TeacherTurnContext) {
  const actions: Action[] = [];
  let step = Math.max(context.progress.highWater, context.played.at(-1)?.step_id ?? 0);
  const allocate = idAllocator(context);
  return {
    actions,
    get nextStep() {
      return step + 1;
    },
    allocate: (kind: 'page' | 'panel' | 'ask') => allocate(step + 1, kind),
    emit: (draft: ActionDraft) => {
      actions.push({ ...draft, step_id: ++step });
      return step;
    },
  };
}

type TurnTrace = Pick<
  TeacherTurnTrace,
  'stage' | 'inserted' | 'unverified' | 'unverifiedStepId' | 'silentDrops'
>;
type Illustration = { index: number; request: TeacherGraphDraft & { title: string } };
type TurnDraft = {
  actions: Action[];
  keypoints: Keypoint[];
  initialState: TeachingState;
  trace: TurnTrace;
  illustration?: Illustration;
};

function validateTurn(context: TeacherTurnContext, draft: TurnDraft, lowEffortStreak: number) {
  const { actions, keypoints, initialState, trace } = draft;
  const { progress, played } = context;

  const script = { keypoints, actions: [...played, ...actions] };
  const highWater = actions.at(-1)?.step_id;
  if (
    highWater === undefined ||
    !Number.isSafeInteger(highWater) ||
    !validateLessonScript(script)
  ) {
    return reject(['compiled scene did not form a valid playback script']);
  }
  let state = initialState;
  for (const action of actions) {
    const next = stateAfterScriptBeat(state, action, false, script);
    if (!next) return reject(['compiled scene could not play in the teaching state']);
    state = next;
  }
  return {
    ok: true as const,
    ...draft,
    progress: {
      ...progress,
      highWater,
      insertedCount: progress.insertedCount + Number(Boolean(trace.inserted)),
      lowEffortStreak,
      turnCount: (progress.turnCount ?? 0) + 1,
    },
  };
}

/** Deterministic terminal turn when maxLessonTurns is reached; no "未验证" broadcast to student. */
function compileTurnLimitClose(context: TeacherTurnContext, policy: TurnPolicy) {
  if (context.input.kind === 'answer' && !teacherAnswerEvidence(context).ask) {
    return reject(['answer must match the acknowledged, pending ask']);
  }
  const { keypoints } = projectKeypointProgress(context.keypoints, context.played);
  const { actions, emit } = scheduleBeats(context);
  const stage = policy.stageProgress.stage;
  const trace: TurnTrace = { stage };

  emit({
    type: 'speak',
    stage,
    text: '这节课我们聊得差不多了，先把今天确认过的核心思路留在这里，随时可以回来接着练。',
  });

  const open = keypoints.filter(isOpenKeypoint);
  for (const point of open) {
    const step = emit({ type: 'keypoint_unverified', keypoint_id: point.id });
    trace.unverified ??= point.id;
    trace.unverifiedStepId ??= step;
  }

  return validateTurn(context, { actions, keypoints, initialState: 'diagnose', trace }, 0);
}

/** Compile normalized teaching semantics without IO, clock reads or random state. */
export function compileTeacherTurn(
  context: TeacherTurnContext,
  draft?: unknown,
  calculations: readonly TeacherCalculation[] = [],
) {
  // Hard redline #1: credentials / sensitive fields
  if (hasSensitiveFields(draft)) return reject([sensitiveOutputReason]);
  const policy = teacherTurnPolicy(context);
  // Hard redline #2: lesson max turn ceiling
  if (policy.mode === 'turn-limit-close') return compileTurnLimitClose(context, policy);

  const { schema } = policy;
  if (!Value.Check(schema, draft)) return reject(schemaReasons(schema, draft));
  const bound = bindTeacherNumbers(draft);
  if (!bound.ok) return bound;
  const { scene } = bound;
  const checked = guardTeacherTurn(context, scene, policy, calculations);
  if (!checked.ok) return checked;

  const { played } = context;
  const { current, keypoints, teachingPoint, trace, silentDrops, canVerify, closing } = checked;
  const schedule = scheduleBeats(context);
  const { actions, allocate, emit } = schedule;
  const { column: playedColumn, resolvedOnPage } = boardPlacement(played);
  let column = playedColumn;
  let turnPage = closing || checked.changedPoint || resolvedOnPage;
  let illustration: Illustration | undefined;
  const stage = scene.stage;

  const ensureBoardSpace = () => {
    if (turnPage || column >= 2) {
      emit({
        type: 'new_page',
        page_id: allocate('page'),
        title: closing ? '课堂回顾' : (teachingPoint?.title ?? '白板笔记'),
      });
      column = 0;
      turnPage = false;
    }
  };

  // Determine remaining open keypoints if closing
  const remainingOpen = closing
    ? keypoints.filter(
        (point) => isOpenKeypoint(point) && !(canVerify && current && point.id === current.id),
      )
    : [];

  let sayStart = 0;
  let initialState: TeachingState = 'diagnose';

  if (canVerify && current && scene.verified_keypoint) {
    initialState = 'handoff';
    const mergeClosingSay = closing && !scene.board && !scene.diagram && remainingOpen.length === 0;
    const verifyText = mergeClosingSay ? scene.say.join('\n') : scene.say[0];
    sayStart = mergeClosingSay ? scene.say.length : 1;
    emit({ type: 'speak', checkpoint: 'verify', stage, text: verifyText });
    emit({
      type: 'keypoint_complete',
      keypoint_id: current.id,
      summary: oneLine(scene.verified_keypoint.conclusion),
    });
  }

  if (scene.board) {
    ensureBoardSpace();
    const card_id = allocate('panel');
    const mark =
      scene.board.highlight && scene.board.content.includes(scene.board.highlight)
        ? scene.board.highlight
        : undefined;
    if (scene.board.highlight && !mark) {
      silentDrops.highlight = (silentDrops.highlight ?? 0) + 1;
    }
    emit({
      type: 'board',
      column: ++column,
      card_id,
      title: scene.board.title,
      content: scene.board.content,
      depth: teachingPoint?.depth ?? 'intuition',
      stage,
      ...(scene.board.formula === undefined ? {} : { formula: scene.board.formula }),
    });
    if (mark) {
      emit({ type: 'highlight', card_id, target_text: mark, style: 'highlight' });
    }
  }

  if (scene.diagram) {
    ensureBoardSpace();
    const card_id = allocate('panel');
    const title = scene.diagram.title ?? scene.board?.title ?? teachingPoint?.title ?? '示意图';
    illustration = { index: actions.length, request: { ...scene.diagram, title } };
    emit({
      type: 'board',
      column: ++column,
      card_id,
      title,
      content: scene.diagram.description,
      depth: teachingPoint?.depth ?? 'intuition',
      stage,
    });
  }

  for (let i = sayStart; i < scene.say.length; i++) {
    emit({ type: 'speak', stage, text: scene.say[i] });
  }

  // Silently close any remaining open keypoints without broadcasting "未验证" to the student.
  if (remainingOpen.length > 0) {
    // Ensure we are in scaffold before emitting keypoint_unverified (e.g. if canVerify happened with no trailing beats).
    const lastType = actions.at(-1)?.type;
    if (lastType === 'keypoint_complete') {
      emit({ type: 'speak', stage, text: '这节课我们先到这里。' });
    }
    for (const point of remainingOpen) {
      const step = emit({ type: 'keypoint_unverified', keypoint_id: point.id });
      trace.unverified ??= point.id;
      trace.unverifiedStepId ??= step;
    }
  }

  if (scene.ask) {
    if (actions.at(-1)?.type === 'keypoint_complete') {
      emit({
        type: 'new_page',
        page_id: allocate('page'),
        title: teachingPoint?.title ?? '白板笔记',
      });
    }
    const common = {
      type: 'ask' as const,
      card_id: allocate('ask'),
      prompt: scene.ask,
      stage,
      ...(scene.hint === undefined ? {} : { hint: scene.hint }),
    };
    emit(
      scene.choices
        ? {
            ...common,
            mode: 'choice',
            options: shuffledOptions(scene.choices, `${context.seed}:${schedule.nextStep}`),
          }
        : { ...common, mode: 'open' },
    );
  }

  if (Object.keys(silentDrops).length > 0) {
    trace.silentDrops = silentDrops;
  }

  const lowEffortStreak = policy.allowChoices
    ? Math.min(context.progress.lowEffortStreak + 1, 2)
    : 0;
  return validateTurn(
    context,
    { actions, illustration, keypoints, initialState, trace },
    lowEffortStreak,
  );
}

export type CompiledTeacherTurn = Extract<ReturnType<typeof compileTeacherTurn>, { ok: true }>;
