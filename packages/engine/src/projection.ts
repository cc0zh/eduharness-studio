import { Value } from '@sinclair/typebox/value';
import { type CopperplateDiagramSpec, CopperplateDiagramSpecSchema } from './graph-ir.js';
import { containsCredential } from './model-configuration.js';
import type { Action, LessonRef, TeachingStage } from './protocol.js';
import type { LessonRecord } from './session-protocol.js';

export type DialogueEvent =
  | { kind: 'teacher_turn'; actions: readonly Action[] }
  | {
      kind: 'learner_turn';
      text: string;
      evidenceStepIds?: readonly number[];
      interrupted?: boolean;
    };

export interface PublicDialogueTurn {
  turnNumber: number;
  role: 'teacher' | 'learner';
  text: string;
  actionKinds: string[];
  evidenceStepIds: number[];
  interrupted?: boolean;
  stage?: TeachingStage;
}

export interface PlayedDialogue {
  turns: PublicDialogueTurn[];
  /** Aligned with the ordered lesson records, not with step IDs (two inputs may share a step). */
  recordTurnNumbers: (number | null)[];
}

function decodeXmlEntities(text: string): string {
  return text
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
}

function summarizeNodesAndEdges(
  nodes: readonly { id: string; label: string; sublabel?: string }[],
  edges: readonly { from: string; to: string; label?: string }[],
  caption?: string,
): string {
  const labels = new Map(
    nodes.map((node) => [node.id, node.sublabel ? `${node.label}(${node.sublabel})` : node.label]),
  );
  const edgeTexts = edges.map((edge) => {
    const from = labels.get(edge.from) ?? edge.from;
    const to = labels.get(edge.to) ?? edge.to;
    return edge.label ? `${from} -[${edge.label}]-> ${to}` : `${from} -> ${to}`;
  });
  const linked = new Set(edges.flatMap((edge) => [edge.from, edge.to]));
  const isolated = nodes
    .filter((node) => !linked.has(node.id))
    .map((node) => labels.get(node.id) ?? node.label);
  const parts: string[] = [];
  if (edgeTexts.length > 0) parts.push(edgeTexts.join('；'));
  if (isolated.length > 0) parts.push(`节点: ${isolated.join('、')}`);
  if (caption) parts.push(`说明: ${caption}`);
  return `图谱(结构): ${parts.join('；')}`;
}

export function summarizeCopperplateDiagram(spec: CopperplateDiagramSpec): string {
  switch (spec.kind) {
    case 'structure':
      return summarizeNodesAndEdges(spec.nodes, spec.edges, spec.caption);
    case 'distribution': {
      const items = spec.items.map((item) => {
        const value =
          item.display ?? (item.value !== undefined ? `${item.value}${spec.unit ?? ''}` : '');
        return value ? `${item.label} ${value}` : item.label;
      });
      const parts = [items.join('；')];
      if (spec.caption) parts.push(`说明: ${spec.caption}`);
      return `图谱(分布): ${parts.join('；')}`;
    }
    case 'geometry': {
      const pointLabels = new Map(spec.points.map((point) => [point.id, point.label ?? point.id]));
      const points = spec.points.map((point) =>
        point.label && point.label !== point.id ? `${point.id}(${point.label})` : point.id,
      );
      const segments = spec.segments.map((segment) => {
        const from = pointLabels.get(segment.from) ?? segment.from;
        const to = pointLabels.get(segment.to) ?? segment.to;
        return segment.label ? `${from}-${to}(${segment.label})` : `${from}-${to}`;
      });
      const parts = [`点: ${points.join('、')}`];
      if (segments.length > 0) parts.push(`线段: ${segments.join('、')}`);
      if (spec.right_angle) {
        const { a, vertex, b } = spec.right_angle;
        parts.push(`直角: ∠${a}${vertex}${b}`);
      }
      if (spec.caption) parts.push(`说明: ${spec.caption}`);
      return `图谱(几何): ${parts.join('；')}`;
    }
  }
}

function extractSvgTextLabels(svgMarkup: string): string | null {
  const labels: string[] = [];
  const seen = new Set<string>();
  for (const match of svgMarkup.matchAll(/<text\b[^>]*>([^<]+)<\/text>/gi)) {
    const label = decodeXmlEntities(match[1]).replace(/\s+/g, ' ').trim();
    if (!label || seen.has(label)) continue;
    seen.add(label);
    labels.push(label);
    if (labels.length >= 12) break;
  }
  if (labels.length === 0) return null;
  const joined = labels.join(' · ');
  const bounded = joined.length > 240 ? `${joined.slice(0, 237)}...` : joined;
  return `图谱: ${bounded}`;
}

function summarizeGraphAction(action: Extract<Action, { type: 'graph' }>): string | null {
  const maybeSpec = 'spec' in action ? (action as { spec?: unknown }).spec : undefined;
  if (maybeSpec !== undefined && Value.Check(CopperplateDiagramSpecSchema, maybeSpec)) {
    return summarizeCopperplateDiagram(maybeSpec);
  }
  if (action.diagram !== undefined) {
    if (Value.Check(CopperplateDiagramSpecSchema, action.diagram)) {
      return summarizeCopperplateDiagram(action.diagram);
    }
    return summarizeNodesAndEdges(action.diagram.nodes, action.diagram.edges);
  }
  return extractSvgTextLabels(action.svg_markup);
}

function summarizeAction(action: Action): string | null {
  switch (action.type) {
    case 'board': {
      const board = action.title
        ? `[板书: ${action.title}] ${action.content}`
        : `[板书] ${action.content}`;
      return action.formula ? `${board}\n公式: ${action.formula}` : board;
    }
    case 'highlight':
      return `[${action.style === 'circle' ? '圈画' : '高亮'}] ${action.target_text}`;
    case 'graph': {
      const header = action.formula
        ? `[图示: ${action.title}] 公式: ${action.formula}`
        : `[图示: ${action.title}]`;
      const detail = summarizeGraphAction(action);
      return detail ? `${header}\n${detail}` : header;
    }
    case 'speak':
      return action.text;
    case 'ask':
      return `[提问] ${action.prompt}${action.mode === 'choice' && action.options ? `\n选项: ${action.options.map(({ label }) => label).join(' / ')}` : ''}`;
    case 'keypoint_complete':
    case 'keypoint_unverified':
    case 'new_column':
    case 'new_page':
      return null;
  }
}

function projectEventsWithMap(events: readonly DialogueEvent[]): {
  turns: PublicDialogueTurn[];
  eventTurnNumbers: (number | null)[];
} {
  const turns: PublicDialogueTurn[] = [];
  const eventTurnNumbers: (number | null)[] = [];
  for (const event of events) {
    if (event.kind === 'learner_turn') {
      const text = event.text.trim();
      if (!text) {
        eventTurnNumbers.push(null);
        continue;
      }
      const previous = turns.at(-1);
      if (previous?.role === 'learner') {
        previous.text = `${previous.text}\n${text}`;
        previous.evidenceStepIds = [
          ...new Set([...previous.evidenceStepIds, ...(event.evidenceStepIds ?? [])]),
        ];
        if (event.interrupted) previous.interrupted = true;
        eventTurnNumbers.push(previous.turnNumber);
        continue;
      }
      const turnNumber = turns.length + 1;
      turns.push({
        turnNumber,
        role: 'learner',
        text,
        actionKinds: [],
        evidenceStepIds: [...(event.evidenceStepIds ?? [])],
        ...(event.interrupted ? { interrupted: true } : {}),
      });
      eventTurnNumbers.push(turnNumber);
      continue;
    }

    const parts: string[] = [];
    const actionKinds: string[] = [];
    const evidenceStepIds: number[] = [];
    let hasSummary = false;
    let stage: TeachingStage | undefined;
    for (const action of event.actions) {
      if (
        (action.type === 'board' ||
          action.type === 'graph' ||
          action.type === 'speak' ||
          action.type === 'ask') &&
        action.stage
      ) {
        stage = action.stage;
      }
      const summary = summarizeAction(action);
      if (summary) {
        hasSummary = true;
        parts.push(summary);
      }
      if (!actionKinds.includes(action.type)) actionKinds.push(action.type);
      evidenceStepIds.push(action.step_id);
    }
    if (!hasSummary) {
      parts.length = 0;
      for (const action of event.actions) {
        if (action.type === 'new_page') parts.push(`[翻页] ${action.title ?? '新的一页'}`);
        if (action.type === 'new_column') parts.push(`[换栏] 第 ${action.column} 栏`);
      }
    }
    if (parts.length === 0) {
      eventTurnNumbers.push(null);
      continue;
    }
    const turnNumber = turns.length + 1;
    turns.push({
      turnNumber,
      role: 'teacher',
      text: parts.join('\n'),
      actionKinds,
      evidenceStepIds,
      ...(stage ? { stage } : {}),
    });
    eventTurnNumbers.push(turnNumber);
  }
  return { turns, eventTurnNumbers };
}

export function projectActionsToPublicDialogue(
  events: readonly DialogueEvent[],
  _audience: 'public' | 'teacher-context' = 'public',
): PublicDialogueTurn[] {
  return projectEventsWithMap(events).turns;
}

/** Project strictly increasing, acknowledged actions and records in their persisted order. */
export function projectPlayedDialogue(
  playedActions: readonly Action[],
  records: readonly LessonRecord[],
  _audience: 'public' | 'teacher-context' = 'public',
): PlayedDialogue {
  const events: DialogueEvent[] = [];
  const playedIds = new Set(playedActions.map(({ step_id }) => step_id));
  let cursor = 0;
  function teacherThrough(step: number) {
    const start = cursor;
    while (cursor < playedActions.length && playedActions[cursor].step_id <= step) cursor++;
    if (cursor > start)
      events.push({ kind: 'teacher_turn', actions: playedActions.slice(start, cursor) });
  }

  const recordEventIndices = records.map((record) => {
    if (record.kind === 'subtitle' || !record.text.trim()) return null;
    const anchor = record.kind === 'answer' ? record.ask_step_id : record.last_played_step_id;
    teacherThrough(anchor);
    const previous = events.at(-1);
    const adjacent = previous?.kind === 'learner_turn' ? previous : undefined;
    // Multiple inputs before another teacher beat are one learner turn; keep their original order.
    const learner: DialogueEvent = {
      kind: 'learner_turn',
      text: [adjacent?.text, record.text.trim()].filter(Boolean).join('\n'),
      evidenceStepIds: [
        ...new Set([
          ...(adjacent?.evidenceStepIds ?? []),
          ...(playedIds.has(anchor) ? [anchor] : []),
        ]),
      ],
      interrupted: adjacent?.interrupted || record.kind === 'interrupt',
    };
    if (adjacent) events[events.length - 1] = learner;
    else events.push(learner);
    return events.length - 1;
  });
  teacherThrough(Number.POSITIVE_INFINITY);
  const { turns, eventTurnNumbers } = projectEventsWithMap(events);
  const recordTurnNumbers = recordEventIndices.map((eventIndex) =>
    eventIndex === null ? null : (eventTurnNumbers[eventIndex] ?? null),
  );
  const teacherByStep = new Map<number, number>();
  for (const turn of turns) {
    if (turn.role !== 'teacher') continue;
    for (const step of turn.evidenceStepIds) teacherByStep.set(step, turn.turnNumber);
  }
  for (const [index, record] of records.entries()) {
    if (record.kind === 'subtitle')
      recordTurnNumbers[index] = teacherByStep.get(record.step_id) ?? null;
  }
  return { turns, recordTurnNumbers };
}

/** Wire shape owned by eduharness-ts EvidenceMessageSchema. IDs are local to a transcript. */
export interface EvidenceMessage {
  readonly id: string;
  readonly role: PublicDialogueTurn['role'];
  readonly turn: number;
  readonly text: string;
  readonly stage?: TeachingStage;
}

type ProjectionErrorCode =
  | 'cursor_mismatch'
  | 'empty_lesson'
  | 'no_student_interaction'
  | 'insufficient_dialogue'
  | 'invalid_dialogue_order'
  | 'invalid_evidence_text'
  | 'credential_detected';

export class JudgeProjectionError extends Error {
  constructor(readonly code: ProjectionErrorCode) {
    super(code);
    this.name = 'JudgeProjectionError';
  }
}

// Refuse recognizable credentials pasted into public text. Keep the evidence verbatim or reject it.
const credentialText =
  /\b(?:sk-[\w-]{16,}|AIza[\w-]{35})\b|\bBearer[ \t]+[\w.~+/=-]{12,}|\b(?:[a-z0-9]+_)*(?:api[ _-]?key|access[ _-]?token)\b["']?[ \t]*[:=][ \t]*["']?[\w.~+/=-]{8,}|-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/i;

export function assertJudgeTextSafe(text: string, knownCredentials: readonly string[] = []) {
  if (text.includes('\0') || /[\uD800-\uDFFF]/u.test(text))
    throw new JudgeProjectionError('invalid_evidence_text');
  if (credentialText.test(text) || knownCredentials.some((key) => containsCredential(text, key)))
    throw new JudgeProjectionError('credential_detected');
}

interface JudgeDialogueInput {
  topic: string;
  lesson: Pick<LessonRef, 'title' | 'summary'>;
  basisObjective?: string;
  played: readonly Action[];
  records: readonly LessonRecord[];
  lastPlayedStepId: number;
  knownCredentials?: readonly string[];
}

export function projectEvidenceMessages({
  topic,
  lesson,
  basisObjective,
  played,
  records,
  lastPlayedStepId,
  knownCredentials,
}: JudgeDialogueInput): EvidenceMessage[] {
  const acknowledged = played.filter(({ step_id }) => step_id <= lastPlayedStepId);
  const byStep = new Map<number, Action>();
  let step = 0;
  for (const action of acknowledged) {
    if (!Number.isSafeInteger(action.step_id) || action.step_id <= step)
      throw new JudgeProjectionError('cursor_mismatch');
    step = action.step_id;
    byStep.set(step, action);
  }
  if (step !== lastPlayedStepId) throw new JudgeProjectionError('cursor_mismatch');

  let lastAnchor = 0;
  let hasStudentInput = false;
  for (const record of records) {
    if (record.kind === 'subtitle') continue;
    const anchor = record.kind === 'answer' ? record.ask_step_id : record.last_played_step_id;
    const aligned =
      record.kind === 'answer'
        ? byStep.get(anchor)?.type === 'ask'
        : anchor === 0 || byStep.has(anchor);
    const cutPlayedStep =
      record.kind === 'interrupt' && record.truncated_step_ids.some((id) => byStep.has(id));
    if (!aligned || anchor < lastAnchor || cutPlayedStep)
      throw new JudgeProjectionError('cursor_mismatch');
    lastAnchor = anchor;
    hasStudentInput ||= Boolean(record.text.trim());
  }
  if (acknowledged.length === 0) throw new JudgeProjectionError('empty_lesson');
  if (!hasStudentInput) throw new JudgeProjectionError('no_student_interaction');

  let opening = `课程主题：${topic.trim()}\n课节：${lesson.title.trim()}\n入课目标：${lesson.summary.trim()}`;
  if (basisObjective?.trim()) opening += `\n轻调研目标：${basisObjective.trim()}`;
  const { turns } = projectPlayedDialogue(acknowledged, records);
  const dialogue: { role: PublicDialogueTurn['role']; text: string; stage?: TeachingStage }[] =
    turns.map(({ role, text, interrupted, stage }) => ({
      role,
      text: interrupted ? `[含插话]\n${text}` : text,
      ...(stage ? { stage } : {}),
    }));
  // The server accepts an interruption at cursor 0. Keep that real input distinct
  // from the goal, but in the same learner message until a teacher action plays.
  const first = dialogue[0];
  if (first?.role === 'learner') {
    opening += `\n\n${first.text}`;
    dialogue.shift();
  }
  dialogue.unshift({ role: 'learner', text: opening });
  if (dialogue.length < 3) throw new JudgeProjectionError('insufficient_dialogue');

  // Propagate macro stage onto learner turns only when the session carries stage metadata:
  // each learner turn inherits the stage of the teacher turn that responds to it (or the preceding
  // teacher turn if the learner speaks last), keeping i_do and we_do/you_do tracks cleanly aligned
  // for eduharness-ts --ruler e2-dual-track-v1 while preserving legacy stageless sessions untouched.
  const hasStageMetadata = dialogue.some(({ stage }) => stage !== undefined);
  return dialogue.map(({ role, text, stage }, index) => {
    if (role !== (index % 2 ? 'teacher' : 'learner') || !text.trim())
      throw new JudgeProjectionError('invalid_dialogue_order');
    assertJudgeTextSafe(text, knownCredentials);
    const resolvedStage = hasStageMetadata
      ? (stage ?? dialogue[index + 1]?.stage ?? dialogue[index - 1]?.stage)
      : undefined;
    return {
      id: `m${index + 1}`,
      role,
      turn: Math.ceil(index / 2),
      text,
      ...(resolvedStage ? { stage: resolvedStage } : {}),
    };
  });
}
