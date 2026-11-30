import type { Action, LessonRecord, TeachingStage } from '@eduharness-studio/engine';

export function recordKey(record: LessonRecord) {
  switch (record.kind) {
    case 'subtitle':
      return `subtitle-${record.step_id}`;
    case 'answer':
      return `answer-${record.ask_step_id}`;
    case 'interrupt':
      return `interrupt-${record.generation}`;
  }
}

export function shouldFollowLatestPage(
  pinned: { id: string; step: number } | null,
  playedStep: number,
): boolean {
  return pinned === null || pinned.step < playedStep;
}

export type BoardCardAction = Extract<Action, { type: 'board' | 'graph' }>;
export interface BoardMark {
  step_id: number;
  target: string;
  style: 'highlight' | 'circle';
}
export interface BoardCard {
  action: BoardCardAction;
  marks: BoardMark[];
}
export interface BoardPage {
  id: string;
  title: string;
  cards: BoardCard[];
  columns: number;
  stepIds: number[];
  cardIds: string[];
}

function blankPage(id: string, title: string): BoardPage {
  return { id, title, cards: [], columns: 1, stepIds: [], cardIds: [] };
}

export interface BoardProjection {
  pages: BoardPage[];
  droppedHighlights: number;
}

export function projectPersistentBoard(actions: readonly Action[]): BoardProjection {
  let page = blankPage('opening', '白板课堂');
  const pages = [page];
  let droppedHighlights = 0;
  for (const action of actions) {
    if (action.type === 'board' || action.type === 'graph' || action.type === 'ask') {
      page.cardIds.push(action.card_id);
    }
    if (action.type === 'new_page') {
      page = blankPage(action.page_id, action.title ?? '新的一页');
      pages.push(page);
    } else if (action.type === 'new_column') {
      page.columns = Math.max(page.columns, action.column);
    } else if (action.type === 'board' || action.type === 'graph') {
      page.columns = Math.max(page.columns, action.column);
      page.cards.push({ action, marks: [] });
    } else if (action.type === 'highlight') {
      const allCards = pages.flatMap(({ cards }) => cards);
      const exact = allCards.find(
        ({ action: cardAction }) =>
          cardAction.card_id === action.card_id &&
          cardAction.type === 'board' &&
          cardAction.content.includes(action.target_text),
      );
      const nearest =
        exact ??
        [...allCards]
          .reverse()
          .find(
            ({ action: cardAction }) =>
              cardAction.type === 'board' && cardAction.content.includes(action.target_text),
          ) ??
        allCards.find(({ action: cardAction }) => cardAction.card_id === action.card_id);
      if (nearest) {
        nearest.marks.push({
          step_id: action.step_id,
          target: action.target_text,
          style: action.style,
        });
      } else {
        droppedHighlights += 1;
      }
    }
    page.stepIds.push(action.step_id);
  }
  return { pages, droppedHighlights };
}

export function projectBoard(actions: readonly Action[]): BoardPage[] {
  return projectPersistentBoard(actions).pages;
}

export interface DialogueVisualRef {
  cardId: string;
  kind: 'board' | 'graph';
  title: string;
  stepId: number;
}

export type DialogueFeedItem =
  | {
      id: string;
      role: 'teacher';
      stage?: TeachingStage;
      lines: { stepId: number; text: string; checkpoint?: 'verify' }[];
      visuals: DialogueVisualRef[];
      ask?: Extract<Action, { type: 'ask' }>;
      stepIds: number[];
    }
  | {
      id: string;
      role: 'learner';
      text: string;
      interrupted?: boolean;
      stepId: number;
    };

/**
 * Project acknowledged played actions and learner records into a chronological 1v1 dialogue feed.
 * Strictly honors the last_played_step_id boundary (never reads queued unplayed actions).
 */
export function projectDialogueFeed(
  played: readonly Action[],
  records: readonly LessonRecord[],
): DialogueFeedItem[] {
  const answersByAskStep = new Map<number, Extract<LessonRecord, { kind: 'answer' }>>();
  const interruptsByAfterStep = new Map<number, Extract<LessonRecord, { kind: 'interrupt' }>[]>();
  for (const record of records) {
    if (record.kind === 'answer') {
      answersByAskStep.set(record.ask_step_id, record);
    } else if (record.kind === 'interrupt') {
      const bucket = interruptsByAfterStep.get(record.last_played_step_id) ?? [];
      bucket.push(record);
      interruptsByAfterStep.set(record.last_played_step_id, bucket);
    }
  }

  const items: DialogueFeedItem[] = [];
  let current: Extract<DialogueFeedItem, { role: 'teacher' }> | undefined;

  const flushTeacher = () => {
    if (
      current &&
      (current.lines.length > 0 || current.visuals.length > 0 || current.ask !== undefined)
    ) {
      items.push(current);
    }
    current = undefined;
  };

  const ensureTeacher = (stage?: TeachingStage) => {
    if (!current) {
      current = {
        id: '',
        role: 'teacher',
        stage,
        lines: [],
        visuals: [],
        stepIds: [],
      };
    } else if (stage && !current.stage) {
      current.stage = stage;
    }
    return current;
  };

  const pushInterruptsAt = (stepId: number) => {
    const interrupts = interruptsByAfterStep.get(stepId);
    if (!interrupts?.length) return;
    flushTeacher();
    for (const entry of interrupts) {
      items.push({
        id: `learner-int-${entry.generation}-${entry.last_played_step_id}`,
        role: 'learner',
        text: entry.text,
        interrupted: true,
        stepId: entry.last_played_step_id,
      });
    }
    interruptsByAfterStep.delete(stepId);
  };

  pushInterruptsAt(0);

  for (const action of played) {
    if (action.type === 'speak') {
      const turn = ensureTeacher(action.stage);
      if (!turn.id) turn.id = `teacher-${action.step_id}`;
      turn.lines.push({ stepId: action.step_id, text: action.text, checkpoint: action.checkpoint });
      turn.stepIds.push(action.step_id);
    } else if (action.type === 'board' || action.type === 'graph') {
      const turn = ensureTeacher(action.stage);
      if (!turn.id) turn.id = `teacher-${action.step_id}`;
      turn.visuals.push({
        cardId: action.card_id,
        kind: action.type,
        title: action.title ?? (action.type === 'graph' ? '示意图' : '板书'),
        stepId: action.step_id,
      });
      turn.stepIds.push(action.step_id);
    } else if (action.type === 'ask') {
      const turn = ensureTeacher(action.stage);
      if (!turn.id) turn.id = `teacher-${action.step_id}`;
      turn.ask = action;
      turn.stepIds.push(action.step_id);
      flushTeacher();
      const answer = answersByAskStep.get(action.step_id);
      if (answer) {
        items.push({
          id: `learner-ans-${answer.ask_step_id}`,
          role: 'learner',
          text: answer.text,
          stepId: answer.ask_step_id,
        });
      }
    }
    pushInterruptsAt(action.step_id);
  }

  flushTeacher();
  return items;
}

// Returns a zero-based page index. Step anchors cover every beat; card anchors also include ask cards.
export function findBoardPage(
  pages: readonly BoardPage[],
  anchor: { step_id: number } | { card_id: string },
): number | undefined {
  const index = pages.findIndex((page) =>
    'step_id' in anchor
      ? page.stepIds.includes(anchor.step_id)
      : page.cardIds.includes(anchor.card_id),
  );
  return index < 0 ? undefined : index;
}

export function latestCaption(actions: readonly Action[]) {
  for (let index = actions.length - 1; index >= 0; index--) {
    const action = actions[index];
    if (action.type === 'speak') return action;
  }
  return undefined;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

// 按上一拍已在屏幕上的内容量计算舒适阅读停顿时长（毫秒）
export function beatAutoplayDelayMs(previous?: Action): number {
  if (!previous) return 120;
  switch (previous.type) {
    case 'new_column':
    case 'new_page':
      return 320;
    case 'ask':
      return 240;
    case 'keypoint_complete':
    case 'keypoint_unverified':
      return 1100;
    case 'highlight':
      return 1300;
    case 'graph':
      return 2800;
    case 'board': {
      const length = (previous.title?.length ?? 0) + previous.content.length;
      const formulaBonus = previous.formula ? 650 : 0;
      return clamp(1600 + length * 30 + formulaBonus, 2400, 4200);
    }
    case 'speak':
      return clamp(1500 + previous.text.length * 65, 2200, 4500);
  }
}
