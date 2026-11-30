import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { projectPlayedActions, projectPlayedDialogue } from '@eduharness-studio/engine';
import { sessionReader } from '../apps/server/src/session-db.js';

const HARD_TEMPLATE_RE = /(?:要点未验证|不算过关|记为未验证|学生错算\s*\/\s*反例)/g;
const THIRD_PERSON_VERDICT_RE =
  /(?:学生|同学|学习者)(?:指出|认为|提到|答对|答错|已经掌握|正确识别|混淆了|误以为|尚未理解|给出了)/g;
const FAKE_STUDENT_QUOTE_RE =
  /(?:(?:学生|同学|学习者)\s*[:：]\s*[「“"『']|(?:^|\n)\s*(?:学生|同学|学习者)\s*[:：])/gu;
const CLOSED_QUESTION_PROSE_RE =
  /(?:(?:[A-D]\s*还是\s*[A-D])|(?:选\s*[A-D]\s*(?:还是|或)\s*[A-D])|[①②③④]|以下哪[一两三]?[个项种]|请从下面选)/gu;
const LEARNER_WANTS_EXAMPLE_OR_DIAGRAM_RE =
  /(?:举个?例子|给个?例子|画个?图|画一张?图|画出来|示意|配图|画表|列个?表|图解)/u;

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? Math.round((sorted[mid - 1] + sorted[mid]) / 2) : sorted[mid];
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function countMatches(text, regex) {
  const flags = regex.flags.includes('g') ? regex.flags : `${regex.flags}g`;
  const cloned = new RegExp(regex.source, flags);
  return [...text.matchAll(cloned)].length;
}

function groupTeacherTurns(playedActions, records) {
  const dialogue = projectPlayedDialogue(playedActions, records);
  const byStep = new Map(playedActions.map((a) => [a.step_id, a]));
  return dialogue.turns.map((turn) => ({
    ...turn,
    actions: turn.evidenceStepIds.map((id) => byStep.get(id)).filter(Boolean),
  }));
}

export function analyzeSession(session) {
  const played = projectPlayedActions(session);
  const turns = groupTeacherTurns(played, session.records);
  const teacherTurns = turns.filter((t) => t.role === 'teacher');

  let noBoardTurns = 0;
  let choiceTurns = 0;
  let youDoTurns = 0;
  let youDoChoiceTurns = 0;
  let hardTemplateHits = 0;
  let thirdPersonVerdictHits = 0;
  let fakeStudentQuoteHits = 0;
  let closedQuestionInProseHits = 0;
  let exampleRequests = 0;
  let exampleFulfilled = 0;
  const boardCharCounts = [];
  const teacherCharCounts = [];

  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i];
    if (turn.role === 'learner') {
      if (LEARNER_WANTS_EXAMPLE_OR_DIAGRAM_RE.test(turn.text)) {
        const nextTeacher = turns[i + 1];
        if (nextTeacher?.role === 'teacher') {
          exampleRequests++;
          if (nextTeacher.actions.some((a) => a.type === 'board' || a.type === 'graph')) {
            exampleFulfilled++;
          }
        }
      }
      continue;
    }

    const boards = turn.actions.filter((a) => a.type === 'board');
    if (boards.length === 0) noBoardTurns++;
    for (const b of boards) {
      boardCharCounts.push(b.content.length);
    }

    const ask = [...turn.actions].reverse().find((a) => a.type === 'ask');
    const isChoice = ask?.type === 'ask' && ask.mode === 'choice';
    if (isChoice) choiceTurns++;
    if (turn.stage === 'you_do') {
      youDoTurns++;
      if (isChoice) youDoChoiceTurns++;
    }

    teacherCharCounts.push(turn.text.length);
    hardTemplateHits += countMatches(turn.text, HARD_TEMPLATE_RE);
    thirdPersonVerdictHits += countMatches(turn.text, THIRD_PERSON_VERDICT_RE);
    fakeStudentQuoteHits += countMatches(turn.text, FAKE_STUDENT_QUOTE_RE);

    const prose = turn.actions
      .flatMap((a) => (a.type === 'speak' ? [a.text] : a.type === 'ask' ? [a.prompt] : []))
      .join('\n');
    closedQuestionInProseHits += countMatches(prose, CLOSED_QUESTION_PROSE_RE);
  }

  const traceTurns = session.teacherTurns ?? [];
  const http502Count = traceTurns.filter((t) => t.outcome === 'rejected').length;
  const retries = traceTurns.reduce((sum, t) => sum + (t.guardrails?.length ?? 0), 0);
  const numericRejections = traceTurns.reduce(
    (sum, t) =>
      sum +
      (t.guardrails ?? []).filter((g) =>
        g.reasons.some((r) => /numeric|arithmetic|calc_verify/i.test(r)),
      ).length,
    0,
  );
  const highlightSilentDrops = traceTurns.reduce(
    (sum, t) => sum + (t.silentDrops?.highlight ?? 0),
    0,
  );
  const unverifiedKeypointSilentDrops = traceTurns.reduce(
    (sum, t) => sum + (t.silentDrops?.unverifiedKeypoint ?? 0),
    0,
  );
  const graphFallbacks = (session.spans ?? []).filter(
    (s) =>
      s.name === 'graph_generator' &&
      s.result &&
      typeof s.result === 'object' &&
      s.result.status === 'fallback',
  ).length;
  const latenciesMs = (session.spans ?? [])
    .filter((s) => s.kind === 'model' && (s.name === 'teacher_turn' || s.name === 'lesson_opening'))
    .map((s) => s.durationMs)
    .filter((n) => typeof n === 'number' && Number.isFinite(n));

  return {
    sessionId: session.id,
    teacherTurnCount: teacherTurns.length,
    http502Count,
    retries,
    silentDrops: {
      highlight: highlightSilentDrops,
      unverifiedKeypoint: unverifiedKeypointSilentDrops,
      graphFallback: graphFallbacks,
    },
    noBoardTurns,
    noBoardRatio: teacherTurns.length ? noBoardTurns / teacherTurns.length : 0,
    exampleRequests,
    exampleFulfilled,
    exampleFulfilledRatio: exampleRequests ? exampleFulfilled / exampleRequests : null,
    boardCharCounts,
    maxBoardChars: boardCharCounts.length ? Math.max(...boardCharCounts) : 0,
    boardsOver150: boardCharCounts.filter((n) => n > 150).length,
    teacherCharCounts,
    teacherMedianChars: median(teacherCharCounts),
    hardTemplateHits,
    thirdPersonVerdictHits,
    fakeStudentQuoteHits,
    choiceTurns,
    choiceRatio: teacherTurns.length ? choiceTurns / teacherTurns.length : 0,
    youDoTurns,
    youDoChoiceTurns,
    youDoChoiceRatio: youDoTurns ? youDoChoiceTurns / youDoTurns : 0,
    closedQuestionInProseHits,
    latenciesMs,
    latencyP50Ms: percentile(latenciesMs, 50),
    latencyP90Ms: percentile(latenciesMs, 90),
    numericRejections,
    numericConflictRate: teacherTurns.length ? numericRejections / teacherTurns.length : 0,
  };
}

export function aggregateMetrics(perSession) {
  const totalTeacherTurns = perSession.reduce((s, r) => s + r.teacherTurnCount, 0);
  const totalNoBoard = perSession.reduce((s, r) => s + r.noBoardTurns, 0);
  const totalChoice = perSession.reduce((s, r) => s + r.choiceTurns, 0);
  const totalYouDo = perSession.reduce((s, r) => s + r.youDoTurns, 0);
  const totalYouDoChoice = perSession.reduce((s, r) => s + r.youDoChoiceTurns, 0);
  const totalExampleReq = perSession.reduce((s, r) => s + r.exampleRequests, 0);
  const totalExampleHit = perSession.reduce((s, r) => s + r.exampleFulfilled, 0);
  const allBoardChars = perSession.flatMap((r) => r.boardCharCounts);
  const allTeacherChars = perSession.flatMap((r) => r.teacherCharCounts);
  const allLatencies = perSession.flatMap((r) => r.latenciesMs);
  const totalNumericRejections = perSession.reduce((s, r) => s + r.numericRejections, 0);

  return {
    sessions: perSession.length,
    totalTeacherTurns,
    http502Count: perSession.reduce((s, r) => s + r.http502Count, 0),
    totalRetries: perSession.reduce((s, r) => s + r.retries, 0),
    maxRetriesPerLesson: perSession.length ? Math.max(...perSession.map((r) => r.retries)) : 0,
    silentDrops: {
      highlight: perSession.reduce((s, r) => s + r.silentDrops.highlight, 0),
      unverifiedKeypoint: perSession.reduce((s, r) => s + r.silentDrops.unverifiedKeypoint, 0),
      graphFallback: perSession.reduce((s, r) => s + r.silentDrops.graphFallback, 0),
    },
    noBoardRatio: totalTeacherTurns ? totalNoBoard / totalTeacherTurns : 0,
    exampleFulfilledRatio: totalExampleReq ? totalExampleHit / totalExampleReq : null,
    maxBoardChars: allBoardChars.length ? Math.max(...allBoardChars) : 0,
    medianBoardChars: median(allBoardChars),
    boardsOver150: allBoardChars.filter((n) => n > 150).length,
    teacherMedianChars: median(allTeacherChars),
    hardTemplateHits: perSession.reduce((s, r) => s + r.hardTemplateHits, 0),
    thirdPersonVerdictHits: perSession.reduce((s, r) => s + r.thirdPersonVerdictHits, 0),
    fakeStudentQuoteHits: perSession.reduce((s, r) => s + r.fakeStudentQuoteHits, 0),
    choiceRatio: totalTeacherTurns ? totalChoice / totalTeacherTurns : 0,
    youDoChoiceRatio: totalYouDo ? totalYouDoChoice / totalYouDo : 0,
    closedQuestionInProseHits: perSession.reduce((s, r) => s + r.closedQuestionInProseHits, 0),
    latencyP50Ms: percentile(allLatencies, 50),
    latencyP90Ms: percentile(allLatencies, 90),
    numericRejections: totalNumericRejections,
    numericConflictRate: totalTeacherTurns ? totalNumericRejections / totalTeacherTurns : 0,
  };
}

export function analyzePlanJson(planPath) {
  const raw = JSON.parse(readFileSync(resolve(planPath), 'utf8'));
  const cells = Array.isArray(raw.cells) ? raw.cells : [];
  const results = cells.map((cell) => {
    const transcript = Array.isArray(cell.transcript) ? cell.transcript : [];
    const teacherMsgs = transcript.filter((m) => m.role === 'teacher');
    const teacherCharCounts = teacherMsgs.map((m) => m.text.length);
    const boardCharCounts = [];
    let noBoardTurns = 0;
    let choiceTurns = 0;
    let youDoTurns = 0;
    let youDoChoiceTurns = 0;
    let hardTemplateHits = 0;
    let thirdPersonVerdictHits = 0;
    let fakeStudentQuoteHits = 0;
    let closedQuestionInProseHits = 0;
    let exampleRequests = 0;
    let exampleFulfilled = 0;

    for (let i = 0; i < transcript.length; i++) {
      const m = transcript[i];
      if (m.role === 'learner') {
        if (LEARNER_WANTS_EXAMPLE_OR_DIAGRAM_RE.test(m.text)) {
          const next = transcript[i + 1];
          if (next?.role === 'teacher') {
            exampleRequests++;
            if (/\[板书|\[图示/.test(next.text)) exampleFulfilled++;
          }
        }
        continue;
      }
      const boardMatches = [...m.text.matchAll(/\[板书(?::[^\]]*)?\]\s*([^\n]+)/g)];
      if (boardMatches.length === 0) noBoardTurns++;
      for (const bm of boardMatches) boardCharCounts.push(bm[1].length);
      const isChoice = /\n选项:\s*/.test(m.text);
      if (isChoice) choiceTurns++;
      if (m.stage === 'you_do') {
        youDoTurns++;
        if (isChoice) youDoChoiceTurns++;
      }
      hardTemplateHits += countMatches(m.text, HARD_TEMPLATE_RE);
      thirdPersonVerdictHits += countMatches(m.text, THIRD_PERSON_VERDICT_RE);
      fakeStudentQuoteHits += countMatches(m.text, FAKE_STUDENT_QUOTE_RE);
      closedQuestionInProseHits += countMatches(m.text, CLOSED_QUESTION_PROSE_RE);
    }

    return {
      sessionId: cell.cellId,
      teacherTurnCount: teacherMsgs.length,
      http502Count: 0,
      retries: 0,
      silentDrops: { highlight: 0, unverifiedKeypoint: 0, graphFallback: 0 },
      noBoardTurns,
      noBoardRatio: teacherMsgs.length ? noBoardTurns / teacherMsgs.length : 0,
      exampleRequests,
      exampleFulfilled,
      exampleFulfilledRatio: exampleRequests ? exampleFulfilled / exampleRequests : null,
      boardCharCounts,
      maxBoardChars: boardCharCounts.length ? Math.max(...boardCharCounts) : 0,
      boardsOver150: boardCharCounts.filter((n) => n > 150).length,
      teacherCharCounts,
      teacherMedianChars: median(teacherCharCounts),
      hardTemplateHits,
      thirdPersonVerdictHits,
      fakeStudentQuoteHits,
      choiceTurns,
      choiceRatio: teacherMsgs.length ? choiceTurns / teacherMsgs.length : 0,
      youDoTurns,
      youDoChoiceTurns,
      youDoChoiceRatio: youDoTurns ? youDoChoiceTurns / youDoTurns : 0,
      closedQuestionInProseHits,
      latenciesMs: [],
      latencyP50Ms: 0,
      latencyP90Ms: 0,
      numericRejections: 0,
      numericConflictRate: 0,
    };
  });
  return { perSession: results, summary: aggregateMetrics(results) };
}

function main() {
  const { values } = parseArgs({
    options: {
      db: { type: 'string' },
      plan: { type: 'string' },
      session: { type: 'string', multiple: true },
      json: { type: 'boolean' },
    },
  });

  let report;
  if (values.plan) {
    report = analyzePlanJson(values.plan);
  } else {
    const dbPath = values.db ?? process.env.STUDIO_DB_PATH ?? 'data/studio.sqlite';
    const db = new DatabaseSync(resolve(dbPath), { readOnly: true });
    try {
      const reader = sessionReader(db);
      const ids = values.session?.length
        ? values.session
        : db
            .prepare('SELECT id FROM sessions ORDER BY updated_at ASC')
            .all()
            .map((r) => String(r.id));
      const perSession = ids
        .map((id) => reader.load(id))
        .filter(Boolean)
        .map((session) => analyzeSession(session));
      report = { perSession, summary: aggregateMetrics(perSession) };
    } finally {
      db.close();
    }
  }

  if (values.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  const s = report.summary;
  const pct = (v) => (v === null ? 'N/A' : `${(v * 100).toFixed(1)}%`);
  console.log(`Sessions analyzed: ${s.sessions} (${s.totalTeacherTurns} teacher turns)`);
  console.log(
    `502=${s.http502Count} | retries=${s.totalRetries} (max/lesson=${s.maxRetriesPerLesson}) | silentDrops=${JSON.stringify(s.silentDrops)}`,
  );
  console.log(
    `noBoard=${pct(s.noBoardRatio)} | exampleOrDiagram=${pct(s.exampleFulfilledRatio)} | boardChars max=${s.maxBoardChars} p50=${s.medianBoardChars} (>150: ${s.boardsOver150})`,
  );
  console.log(
    `teacherMedianChars=${s.teacherMedianChars} | hardTemplate=${s.hardTemplateHits} | thirdPersonVerdict=${s.thirdPersonVerdictHits} | fakeStudentQuote=${s.fakeStudentQuoteHits}`,
  );
  console.log(
    `choiceRatio=${pct(s.choiceRatio)} | youDoChoice=${pct(s.youDoChoiceRatio)} | closedQuestionInProse=${s.closedQuestionInProseHits}`,
  );
  console.log(
    `latencyMs p50=${s.latencyP50Ms} p90=${s.latencyP90Ms} | numericConflict=${s.numericRejections} (${pct(s.numericConflictRate)})`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
