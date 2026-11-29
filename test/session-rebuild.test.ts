import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BAYES_DEMO_ID,
  demoCourses,
  offlineLesson,
  projectEvidenceMessages,
  projectPlayedActions,
  projectSessionSnapshot,
  projectSessionTrace,
} from '@eduharness-studio/engine';
import { openStudioDatabase } from '../apps/server/src/db.js';
import { sessionDatabase } from '../apps/server/src/session-db.js';
import { createSessionStore } from '../apps/server/src/session-store.js';

test('clearing the sessions cache table and rebuilding from session_events yields field-identical projections', async (t) => {
  const database = openStudioDatabase(':memory:');
  t.after(() => database.close());
  const db = sessionDatabase(database.db);
  const sessions = createSessionStore(db);
  const course = demoCourses.find(({ id }) => id === BAYES_DEMO_ID) ?? demoCourses[0];
  const lesson = course.units[0].lessons[0];

  const started = await sessions.start({
    courseId: course.id,
    lessonId: lesson.id,
    topic: course.topic,
    prepare: () => ({ script: offlineLesson(course, lesson) }),
    restart: false,
  });
  assert.ok('snapshot' in started);
  const id = started.snapshot.session_id;
  let generation = started.snapshot.generation;

  // Play up to the first ask, answer it, issue next beat, then interrupt before acking it.
  const stream = sessions.openStream(id, generation);
  assert.ok(stream && !('error' in stream));
  let askStep = 0;
  while (!askStep) {
    const next = sessions.poll(stream);
    assert.equal(next.kind, 'beat');
    const stepId = next.beat.action.step_id;
    assert.ok('ok' in sessions.progress(id, { generation, last_played_step_id: stepId }));
    if (next.beat.action.type === 'ask') askStep = stepId;
  }
  const ans = await sessions.answer(id, {
    generation,
    ask_step_id: askStep,
    text: '先只看报警的包裹。',
  });
  assert.ok('ok' in ans);

  const unacked = sessions.poll(stream);
  assert.equal(unacked.kind, 'beat');
  const interrupted = await sessions.interrupt(id, {
    generation,
    last_played_step_id: askStep,
    text: '为什么不能直接算总包裹？',
  });
  assert.ok('session_id' in interrupted);
  generation = interrupted.generation;

  const resumed = sessions.resume(id);
  assert.ok(resumed && !('error' in resumed));
  generation = resumed.generation;
  const stream2 = sessions.openStream(id, generation);
  assert.ok(stream2 && !('error' in stream2));
  const afterResume = sessions.poll(stream2);
  assert.equal(afterResume.kind, 'beat');
  assert.ok(
    'ok' in
      sessions.progress(id, { generation, last_played_step_id: afterResume.beat.action.step_id }),
  );

  // Capture all projections before nuking the derived sessions table.
  const beforeInspect = sessions.inspect(id);
  assert.ok(beforeInspect);
  const beforeAggregate = db.load(id);
  assert.ok(beforeAggregate);
  const beforeEvidence = projectEvidenceMessages({
    topic: course.topic,
    lesson,
    played: projectPlayedActions(beforeAggregate),
    records: beforeAggregate.records,
    lastPlayedStepId: beforeAggregate.lastPlayed,
  });

  // Wipe the derived sessions cache table completely and rebuild purely from session_events.
  database.db.exec('DELETE FROM sessions');
  assert.equal(db.cacheRow(id), undefined);
  assert.equal(db.rebuildAllSessions(), 1);

  const rebuilt = db.load(id);
  assert.ok(rebuilt);
  assert.deepEqual(projectSessionSnapshot(rebuilt), beforeInspect.snapshot);
  assert.deepEqual(projectSessionTrace(rebuilt), beforeInspect.trace);
  assert.deepEqual(rebuilt.script.keypoints, beforeAggregate.script.keypoints);
  const afterEvidence = projectEvidenceMessages({
    topic: course.topic,
    lesson,
    played: projectPlayedActions(rebuilt),
    records: rebuilt.records,
    lastPlayedStepId: rebuilt.lastPlayed,
  });
  assert.deepEqual(afterEvidence, beforeEvidence);
  assert.deepEqual(sessions.inspect(id), beforeInspect);
});
