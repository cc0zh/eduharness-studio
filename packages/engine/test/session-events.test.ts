import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applySessionEvent,
  BAYES_DEMO_ID,
  buildInterruptQueue,
  canTransition,
  decideSession,
  demoCourses,
  offlineLesson,
  projectPlayedActions,
  projectPlayedDialogue,
  projectSessionSnapshot,
  projectSessionTrace,
  reduceSession,
  type SessionAggregate,
  type SessionEvent,
} from '../src/index.js';

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function assertInvariants(id: string, events: readonly SessionEvent[], expected: SessionAggregate) {
  const replayed = reduceSession(id, events);
  assert.deepEqual(replayed, expected);

  const snapshot = projectSessionSnapshot(expected);
  const trace = projectSessionTrace(expected);
  const played = projectPlayedActions(expected);

  // 1. Played-evidence boundary: never expose any beat beyond last_played_step_id.
  assert.equal(snapshot.last_played_step_id, expected.lastPlayed);
  assert.ok(played.every(({ step_id }) => step_id <= expected.lastPlayed));
  assert.deepEqual(snapshot.playedActions, played);
  assert.ok(trace.queued.every(({ step_id }) => step_id > expected.lastPlayed));

  const dialogue = projectPlayedDialogue(played, expected.records);
  for (const turn of dialogue.turns) {
    for (const stepId of turn.evidenceStepIds) {
      assert.ok(
        stepId <= expected.lastPlayed,
        `Unplayed step ${stepId} leaked beyond lastPlayed ${expected.lastPlayed}`,
      );
    }
  }

  // 2. Every recorded state transition must obey the teaching state machine.
  for (const transition of expected.transitions) {
    if (transition.from !== null) {
      assert.equal(canTransition(transition.from, transition.to), true);
    }
  }

  // 3. playedStepIds must match strictly increasing acknowledged steps.
  for (let i = 1; i < expected.playedStepIds.length; i += 1) {
    assert.ok(expected.playedStepIds[i] > expected.playedStepIds[i - 1]);
  }
}

test('randomized command sequences preserve played-evidence boundary and prefix-replay equivalence', () => {
  const course = demoCourses.find(({ id }) => id === BAYES_DEMO_ID) ?? demoCourses[0];
  const lesson = course.units[0].lessons[0];
  const baseScript = offlineLesson(course, lesson);

  for (let seed = 1; seed <= 60; seed += 1) {
    const rand = mulberry32(seed * 7919);
    const id = `prop-session-${seed}`;
    const created = decideSession(id, undefined, {
      type: 'create',
      courseId: course.id,
      lessonId: lesson.id,
      topic: course.topic,
      script: baseScript,
    });
    assert.equal(created.ok, true);
    if (!created.ok) continue;

    const events: SessionEvent[] = [...created.events];
    let state: SessionAggregate = created.state;

    for (let step = 0; step < 35; step += 1) {
      const roll = rand();
      const nextAction = state.script.actions.find(({ step_id }) => step_id > state.lastPlayed);

      if (roll < 0.25 && nextAction && state.askStep === null && state.state !== 'completed') {
        const issued = decideSession(id, state, {
          type: 'issue_beat',
          generation: state.generation,
          action: nextAction,
        });
        assert.equal(issued.ok, true);
        if (issued.ok) {
          events.push(...issued.events);
          state = issued.state;
        }
      } else if (roll < 0.52) {
        // Valid ack, duplicate ack, out-of-order ack, or stale generation ack
        const gen = rand() < 0.15 ? state.generation + 1 : state.generation;
        const targetStep =
          rand() < 0.2
            ? state.lastPlayed
            : rand() < 0.2
              ? state.lastPlayed + 99
              : (state.lastBeat?.action.step_id ?? state.lastPlayed);
        const ack = decideSession(id, state, {
          type: 'acknowledge',
          generation: gen,
          step_id: targetStep,
        });
        if (ack.ok) {
          events.push(...ack.events);
          state = ack.state;
        } else if (gen !== state.generation) {
          assert.equal(ack.error, 'stale_generation');
        }
      } else if (roll < 0.7) {
        // Answer (valid, duplicate, or unexpected)
        const askStep = state.askStep ?? state.lastAnswer?.ask_step_id ?? 1;
        const ans = decideSession(id, state, {
          type: 'answer_offline',
          generation: state.generation,
          ask_step_id: askStep,
          text: '只在报警的包裹里数',
        });
        if (ans.ok) {
          events.push(...ans.events);
          state = ans.state;
        }
      } else if (roll < 0.85 && state.state !== 'completed') {
        // Interrupt with either current lastPlayed or an unacked beat
        const interruptStep =
          rand() < 0.5 ? state.lastPlayed : (state.lastBeat?.action.step_id ?? state.lastPlayed);
        const text = rand() < 0.5 ? '为什么不能直接算？' : '请直接告诉我答案';
        const cut = buildInterruptQueue(state.script, interruptStep || null, text, state.topic);
        const res = decideSession(id, state, {
          type: 'interrupt',
          generation: state.generation,
          last_played_step_id: interruptStep,
          text,
          nextScript: { ...state.script, actions: cut.actions },
          truncatedStepIds: cut.truncated.map(({ step_id }) => step_id),
        });
        if (res.ok) {
          events.push(...res.events);
          state = res.state;
        }
      } else {
        // Claim / resume with optional receipt
        const withReceipt = rand() < 0.5 && state.lastBeat !== undefined;
        const claimed = decideSession(id, state, {
          type: 'claim',
          receipt: withReceipt
            ? { generation: state.generation, last_played_step_id: state.lastBeat!.action.step_id }
            : undefined,
        });
        if (claimed.ok) {
          assert.equal(claimed.state.generation, state.generation + 1);
          events.push(...claimed.events);
          state = claimed.state;
        }
      }

      // Check incremental apply matches full replay at every step
      assertInvariants(id, events, state);
    }

    // Prefix replay check across every prefix k = 1..events.length
    let incremental: SessionAggregate | undefined;
    for (let k = 0; k < events.length; k += 1) {
      incremental = applySessionEvent(incremental, id, events[k]);
      assert.deepEqual(reduceSession(id, events.slice(0, k + 1)), incremental);
    }
  }
});
