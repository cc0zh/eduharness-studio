import type { Action, TeachingStage } from './protocol.js';

export const teachingStages = ['i_do', 'we_do', 'you_do'] as const;
export type { TeachingStage };

export interface StageProgress {
  stage: TeachingStage;
  turnsInStage: number;
  totalTurns: number;
  stageHistory: TeachingStage[];
}

function actionStage(action: Action): TeachingStage | undefined {
  if (
    action.type === 'board' ||
    action.type === 'graph' ||
    action.type === 'speak' ||
    action.type === 'ask'
  ) {
    return action.stage;
  }
  return undefined;
}

/**
 * Pure event reduction for macro 3-stage progress from acknowledged played actions.
 * Groups actions into teacher turns (delimited by `ask` handoffs or trailing played beats)
 * and computes the current stage and consecutive turns spent in that stage.
 */
export function reduceTeachingStage(played: readonly Action[]): StageProgress {
  if (played.length === 0) {
    return { stage: 'i_do', turnsInStage: 0, totalTurns: 0, stageHistory: [] };
  }

  const stageHistory: TeachingStage[] = [];
  let segmentStage: TeachingStage | undefined;
  let segmentHasContent = false;

  const flush = () => {
    if (!segmentHasContent) return;
    const resolved: TeachingStage =
      segmentStage ?? stageHistory.at(-1) ?? (stageHistory.length === 0 ? 'i_do' : 'we_do');
    stageHistory.push(resolved);
    segmentStage = undefined;
    segmentHasContent = false;
  };

  for (const action of played) {
    const tagged = actionStage(action);
    if (tagged) segmentStage = tagged;
    if (
      action.type === 'board' ||
      action.type === 'graph' ||
      action.type === 'speak' ||
      action.type === 'ask'
    ) {
      segmentHasContent = true;
    }
    if (action.type === 'ask') {
      flush();
    }
  }
  flush();

  if (stageHistory.length === 0) {
    return { stage: 'i_do', turnsInStage: 0, totalTurns: 0, stageHistory: [] };
  }

  const current = stageHistory.at(-1) ?? 'i_do';
  let turnsInStage = 0;
  for (let i = stageHistory.length - 1; i >= 0; i--) {
    if (stageHistory[i] !== current) break;
    turnsInStage++;
  }
  return {
    stage: current,
    turnsInStage,
    totalTurns: stageHistory.length,
    stageHistory,
  };
}

export type TeachingState = 'intake' | 'diagnose' | 'scaffold' | 'handoff' | 'verify' | 'completed';

export interface TeachingTransition {
  from: TeachingState | null;
  to: TeachingState;
  generation: number;
  step_id: number;
}

const ALLOWED_TRANSITIONS: Record<TeachingState, readonly TeachingState[]> = {
  intake: ['diagnose'],
  diagnose: ['scaffold'],
  scaffold: ['handoff', 'diagnose', 'completed'],
  handoff: ['verify', 'diagnose'],
  verify: ['diagnose', 'completed'],
  completed: [],
};

export function canTransition(from: TeachingState, to: TeachingState): boolean {
  if (from === to) return true;
  return ALLOWED_TRANSITIONS[from].includes(to);
}

// Evaluate both before dispatch (guard) and on acknowledgement (commit).
export function stateAfterBeat(
  state: TeachingState,
  action: Action,
  waitingForAnswer: boolean,
  final: boolean,
): TeachingState | undefined {
  if (waitingForAnswer || state === 'intake' || state === 'completed') return undefined;
  if (action.type === 'ask') return state === 'scaffold' ? 'handoff' : undefined;
  if (action.type === 'keypoint_complete') {
    return state === 'verify' ? (final ? 'completed' : 'diagnose') : undefined;
  }
  if (action.type === 'keypoint_unverified') {
    return state === 'scaffold' ? (final ? 'completed' : 'scaffold') : undefined;
  }
  if (final) return undefined;
  if (action.type === 'speak' && action.checkpoint === 'verify') {
    return state === 'handoff' ? 'verify' : undefined;
  }
  if (state === 'verify') return undefined;
  return state === 'diagnose' ? 'scaffold' : state;
}

export interface InterruptResult {
  played: Action[];
  truncated: Action[];
  lastPlayedStepId: number | null;
}

export function truncateOnInterrupt(
  queue: readonly Action[],
  lastPlayedStepId: number | null,
): InterruptResult {
  if (lastPlayedStepId === null) {
    return { played: [], truncated: [...queue], lastPlayedStepId: null };
  }
  const played: Action[] = [];
  const truncated: Action[] = [];
  for (const action of queue) {
    if (action.step_id <= lastPlayedStepId) {
      played.push(action);
    } else {
      truncated.push(action);
    }
  }
  const actualLast = played.length > 0 ? played[played.length - 1].step_id : null;
  return { played, truncated, lastPlayedStepId: actualLast };
}
