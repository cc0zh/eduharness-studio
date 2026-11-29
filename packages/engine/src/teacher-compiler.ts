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
  type TeacherTurnContext,
  type TeacherTurnTrace,
  teacherAnswerEvidence,
} from './teacher-protocol.js';
import {
  isOpenKeypoint,
  minTeachingTurnBeats,
  type TeacherGraphDraft,
  type TeacherPacing,
  type TurnPolicy,
  teacherBeatBudgetReason,
  teacherTurnPolicy,
} from './teacher-semantics.js';

// ---------------------------------------------------------------------------
// Pedagogical Guardrails
// ---------------------------------------------------------------------------

const leadsWithAnswer =
  /(?:(?:正确|最终)的?(?:答案|选项|结果)|答案)\s*(?:是|为|[:=])|\b(?:the |correct |final )?answer\s*(?:is\b|[:=])/giu;
const identifiesAnswer =
  /(?:是|为)\s*(?:(?:正确|最终)的?(?:答案|选项|结果)|答案)|\b(?:is|was)\s+(?:the\s+)?(?:correct\s+|final\s+)?answer\b/giu;
const questionWord =
  /(?:什么|谁|哪[个一项种里些边]|多少|如何|怎样|是否|是不是|还是|为什么|为何)|\b(?:what|which|who|how|why|do you)\b/i;
const hasValue = /[\p{L}\p{N}]/u;

export function revealsOpeningAnswer(text: string): boolean {
  const clauses = text
    .normalize('NFKC')
    .replace(/[*_`]/g, '')
    .split(/[，,。.!;]+|(?<=\?)/);
  for (const clause of clauses) {
    if (/(?:[吗么]\s*\??|\?)\s*$/.test(clause)) continue;
    for (const match of clause.matchAll(leadsWithAnswer)) {
      const before = clause.slice(0, match.index);
      const value = clause.slice((match.index ?? 0) + match[0].length).replace(/^[\s"'「“:]+/, '');
      if (hasValue.test(value) && !questionWord.test(before) && !questionWord.test(value))
        return true;
    }
    for (const match of clause.matchAll(identifiesAnswer)) {
      const value = clause.slice(0, match.index);
      if (hasValue.test(value) && !questionWord.test(value)) return true;
    }
  }
  return false;
}

function revealsOpening(scene: ResolvedTeacherTurn): boolean {
  const { panels, next_ask: ask } = scene;
  return [
    ...panels.flatMap(
      ({ title, content, formula, highlight, voiceover, quoted_error, diagram }) => [
        title,
        content,
        formula,
        highlight,
        voiceover,
        quoted_error,
        diagram?.description,
      ],
    ),
    ask?.prompt,
    ask?.hint,
    ...(ask?.options ?? []),
  ].some((text) => text !== undefined && revealsOpeningAnswer(text));
}

// These are pedagogical checks, not repairs to syntax or to an emitted action queue.
function guardTeacherTurn(
  context: TeacherTurnContext,
  scene: ResolvedTeacherTurn,
  policy: TurnPolicy,
  calculations: readonly TeacherCalculation[],
) {
  const { keypoints, currentIndex } = projectKeypointProgress(context.keypoints, context.played);
  const current = keypoints[currentIndex];
  const following = keypoints[currentIndex + 1];
  const { diagnosis, resolution, panels, insert_keypoint: inserted, next_ask: ask } = scene;
  const closing = policy.phase === 'closing';
  const mastered = diagnosis.status === 'mastered';
  const unverified = policy.phase === 'unverified' || scene.mark_unverified === true;
  const finishing = closing || ((mastered || unverified) && !following);
  const reasons: string[] = [];

  if (!closing && current?.status !== 'active') reasons.push('no active keypoint remains');
  if (context.input.kind === 'answer' && !teacherAnswerEvidence(context).ask) {
    reasons.push('answer must match the acknowledged, pending ask');
  }
  if (mastered !== Boolean(resolution)) {
    reasons.push('a passed check and its resolution must be submitted together');
  }
  if (mastered && scene.mark_unverified) {
    reasons.push('cannot mark a keypoint both mastered and unverified');
  }
  if (
    inserted &&
    (diagnosis.status !== 'missing_prereq' || keypoints.some(({ id }) => id === inserted.id))
  ) {
    reasons.push('a prerequisite must have a new ID and a missing-prerequisite diagnosis');
  }
  if (panels.filter(({ diagram }) => diagram).length > 1) {
    reasons.push('only one illustration may be requested in a scene');
  }
  if (finishing === Boolean(ask)) {
    reasons.push(
      finishing ? 'close the lesson without handing off again' : 'hand off with one question',
    );
  }
  if (ask?.options && new Set(ask.options.map(normalizeReply)).size !== ask.options.length) {
    reasons.push('choice labels must be distinct');
  }
  if (
    ask?.transfer &&
    (inserted ||
      context.played.some(
        (action) =>
          action.type === 'ask' && normalizeReply(action.prompt) === normalizeReply(ask.prompt),
      ))
  ) {
    reasons.push('transfer requires a new question for the same active point');
  }
  if (policy.phase === 'opening' && revealsOpening(scene)) {
    reasons.push('the scene explicitly reveals the answer in the opening');
  }
  reasons.push(...auditTeacherNumbers(scene, calculations));
  if (reasons.length) return { ok: false as const, reasons };

  const trace: Pick<
    TeacherTurnTrace,
    'diagnosis' | 'inserted' | 'unverified' | 'unverifiedStepId'
  > = { diagnosis };
  if (inserted) {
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
    finishing,
    unverified,
    changedPoint: Boolean(inserted || (following && (mastered || unverified))),
    teachingPoint: inserted ?? ((mastered || unverified) && following ? following : current),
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
  'diagnosis' | 'inserted' | 'unverified' | 'unverifiedStepId'
>;
type Illustration = { index: number; request: TeacherGraphDraft & { title: string } };
type TurnDraft = {
  actions: Action[];
  keypoints: Keypoint[];
  initialState: TeachingState;
  trace: TurnTrace;
  illustration?: Illustration;
};

function validateTurn(
  context: TeacherTurnContext,
  draft: TurnDraft,
  reserveClose: boolean,
  lowEffortStreak: number,
  finishing = false,
) {
  const { actions, keypoints, initialState, trace } = draft;
  const { progress, played } = context;
  const overBudget = teacherBeatBudgetReason(
    played.length,
    actions,
    reserveClose ? keypoints : undefined,
    finishing,
  );
  if (overBudget) return reject([overBudget]);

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
    },
  };
}

/** Deterministic terminal turn; only acknowledged point outcomes survive an interruption. */
function compileTeacherBudgetClose(context: TeacherTurnContext, pacing: TeacherPacing) {
  if (context.input.kind === 'answer' && !teacherAnswerEvidence(context).ask) {
    return reject(['answer must match the acknowledged, pending ask']);
  }
  const { keypoints } = projectKeypointProgress(context.keypoints, context.played);
  const initialState = context.state === 'scaffold' ? 'scaffold' : 'diagnose';
  let scaffolded = initialState === 'scaffold';
  // Reusing the first cue frees one beat. Don't let that undo the close when cut after its outcome.
  let needsCue = !scaffolded || pacing.teachingBeats + 1 >= minTeachingTurnBeats;
  const { actions, allocate, emit } = scheduleBeats(context);
  const trace: TurnTrace = {
    diagnosis: {
      status: 'clarifying',
      summary: '本课拍数预算已用到收尾。',
      strategy: '仅保留已验证结果，简短回顾。',
    },
  };
  for (const point of keypoints.filter(isOpenKeypoint)) {
    if (needsCue)
      emit({ type: 'speak', text: `「${oneLine(point.title).slice(0, 48)}」先记为未验证。` });
    const step = emit({ type: 'keypoint_unverified', keypoint_id: point.id });
    trace.unverified ??= point.id;
    trace.unverifiedStepId ??= step;
    scaffolded = false;
    needsCue = true;
  }

  let { column } = boardPlacement(context.played);
  if (!scaffolded || column >= 2) {
    emit({ type: 'new_page', page_id: allocate('page'), title: '课堂回顾' });
    column = 0;
  }
  const verified = keypoints.filter(({ status }) => status === 'completed').length;
  const unverified = keypoints.length - verified;
  const nextReview = keypoints.find(({ status }) => status !== 'completed');
  emit({
    type: 'board',
    column: column + 1,
    card_id: allocate('panel'),
    title: '课堂回顾',
    content: nextReview
      ? `已验证 ${verified} 个要点；另有 ${unverified} 个未验证，不算过关。可从「${oneLine(nextReview.title).slice(0, 48)}」再练一道题。`
      : `已验证 ${verified} 个要点。保留已确认的结论，这节课先到这里。`,
  });
  return validateTurn(context, { actions, keypoints, initialState, trace }, false, 0);
}

/** Compile normalized teaching semantics without IO, clock reads or random state. */
export function compileTeacherTurn(
  context: TeacherTurnContext,
  draft?: unknown,
  calculations: readonly TeacherCalculation[] = [],
) {
  if (hasSensitiveFields(draft)) return reject([sensitiveOutputReason]);
  const policy = teacherTurnPolicy(context);
  if (policy.phase === 'budget-close') return compileTeacherBudgetClose(context, policy.pacing);
  const { schema } = policy;
  if (!Value.Check(schema, draft)) return reject(schemaReasons(schema, draft));
  const bound = bindTeacherNumbers(draft);
  if (!bound.ok) return bound;
  const { scene } = bound;
  const checked = guardTeacherTurn(context, scene, policy, calculations);
  if (!checked.ok) return checked;

  const { played } = context;
  const { current, keypoints, teachingPoint, trace } = checked;
  const schedule = scheduleBeats(context);
  const { actions, allocate, emit } = schedule;
  const { column: playedColumn, resolvedOnPage } = boardPlacement(played);
  let column = playedColumn;
  // The recap starts a new section, so even one bare panel can enter scaffold before closing.
  const recap = checked.finishing && !checked.unverified;
  let turnPage = recap || checked.changedPoint || resolvedOnPage;
  let illustration: Illustration | undefined;
  const markUnverified = () => {
    trace.unverified = current.id;
    trace.unverifiedStepId = emit({ type: 'keypoint_unverified', keypoint_id: current.id });
  };

  if (scene.resolution) {
    emit({ type: 'speak', checkpoint: 'verify', text: scene.resolution.text });
    emit({
      type: 'keypoint_complete',
      keypoint_id: current.id,
      summary: oneLine(scene.resolution.conclusion),
    });
  } else if (checked.unverified) {
    emit({ type: 'speak', text: '这个要点先记为未验证，不算过关。' });
    if (!checked.finishing) markUnverified();
  }

  for (const panel of scene.panels) {
    if (turnPage || column >= 2) {
      emit({
        type: 'new_page',
        page_id: allocate('page'),
        title: recap ? '课堂回顾' : teachingPoint.title,
      });
      column = 0;
      turnPage = false;
    }
    const card_id = allocate('panel');
    const hasDiagram = Boolean(panel.diagram && !panel.quoted_error);
    // An explicit diagram takes precedence over a text highlight so graph requests are never silently dropped.
    const mark =
      !hasDiagram && panel.highlight && panel.content.includes(panel.highlight)
        ? panel.highlight
        : undefined;
    if (hasDiagram && panel.diagram) {
      illustration = { index: actions.length, request: { ...panel.diagram, title: panel.title } };
    }
    const boardContent = [
      panel.content,
      panel.quoted_error ? `**学生错算 / 反例（仅作对照）**\n\n${panel.quoted_error}` : undefined,
    ]
      .filter(Boolean)
      .join('\n\n');
    emit({
      type: 'board',
      column: ++column,
      card_id,
      title: panel.title,
      content: boardContent,
      depth: teachingPoint.depth,
      ...(panel.formula === undefined ? {} : { formula: panel.formula }),
    });
    if (mark) {
      emit({ type: 'highlight', card_id, target_text: mark, style: 'highlight' });
    }
    if (panel.voiceover) emit({ type: 'speak', text: panel.voiceover });
  }

  if (checked.unverified && checked.finishing) markUnverified();
  if (scene.next_ask) {
    const { prompt, hint, options, transfer } = scene.next_ask;
    const common = {
      type: 'ask' as const,
      card_id: allocate('ask'),
      prompt,
      ...(hint === undefined ? {} : { hint }),
      ...(transfer ? { checkpoint: 'verify' as const } : {}),
    };
    emit(
      options
        ? {
            ...common,
            mode: 'choice',
            options: shuffledOptions(options, `${context.seed}:${schedule.nextStep}`),
          }
        : { ...common, mode: 'open' },
    );
  }

  const initialState: TeachingState = scene.resolution ? 'handoff' : 'diagnose';
  const lowEffortStreak =
    policy.phase === 'first-low-effort' || checked.unverified
      ? Math.min(context.progress.lowEffortStreak + 1, 2)
      : 0;
  return validateTurn(
    context,
    { actions, illustration, keypoints, initialState, trace },
    true,
    lowEffortStreak,
    checked.finishing,
  );
}

export type CompiledTeacherTurn = Extract<ReturnType<typeof compileTeacherTurn>, { ok: true }>;
