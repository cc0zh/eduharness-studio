import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lessonDraft, makeFixture, startAtAsk } from './teacher-test-support.js';

test('a truncated closing keypoint_unverified stays active until its replacement outcome is acknowledged', async (t) => {
  const fixture = makeFixture(t);
  fixture.faux.setResponses([fixture.structured(lessonDraft())]);
  const live = await startAtAsk(fixture.store, () => fixture.store.start(fixture.options(false)));
  const activeKeypointId = fixture.store
    .inspect(live.id)
    ?.snapshot.keypoints?.find(({ status }) => status === 'active')?.id;
  assert.ok(activeKeypointId);

  const closingTurn = {
    stage: 'we_do' as const,
    say: ['今天我们先聊到这里，下次接着练。'],
    done: true as const,
  };
  fixture.faux.setResponses([fixture.structured(closingTurn)]);
  const second = await fixture.store.answer(live.id, {
    generation: live.generation,
    ask_step_id: live.ask.step_id,
    text: '今天先到这里吧',
  });
  assert.ok('keypoints' in second);
  assert.equal(fixture.store.inspect(live.id)?.snapshot.keypoints?.[0].status, 'active');
  const queued = fixture.store.openStream(live.id, live.generation);
  assert.ok(queued && !('error' in queued));

  // Receive the planned keypoint_unverified but interrupt before acknowledging it.
  let playedBeforeTruncation = live.ask.step_id;
  let issuedMark: number | undefined;
  for (let step = 0; step < 12; step += 1) {
    const beat = fixture.store.poll(queued);
    assert.equal(beat.kind, 'beat');
    if (beat.kind !== 'beat') throw new Error('Expected the queued unverified mark');
    if (beat.beat.action.type === 'keypoint_unverified') {
      issuedMark = beat.beat.action.step_id;
      break;
    }
    playedBeforeTruncation = beat.beat.action.step_id;
    assert.ok(
      'ok' in
        fixture.store.progress(live.id, {
          generation: live.generation,
          last_played_step_id: playedBeforeTruncation,
        }),
    );
  }
  assert.ok(issuedMark);
  const beforeInterrupt = fixture.store.inspect(live.id);
  assert.equal(beforeInterrupt?.snapshot.keypoints?.[0].status, 'active');

  fixture.faux.setResponses([fixture.structured(closingTurn)]);
  const resumed = await fixture.store.interrupt(live.id, {
    generation: live.generation,
    last_played_step_id: playedBeforeTruncation,
    text: '稍等，再确认一下。',
  });
  assert.ok(!('error' in resumed));
  assert.equal(resumed.keypoints?.[0].status, 'active');

  const resumedStream = fixture.store.openStream(live.id, resumed.generation);
  assert.ok(resumedStream && !('error' in resumedStream));
  let acknowledgedStep = 0;
  for (let step = 0; step < 8; step += 1) {
    const beat = fixture.store.poll(resumedStream);
    assert.equal(beat.kind, 'beat');
    if (beat.kind !== 'beat') throw new Error('Expected the retried unverified beat');
    acknowledgedStep = beat.beat.action.step_id;
    assert.ok(
      'ok' in
        fixture.store.progress(live.id, {
          generation: resumed.generation,
          last_played_step_id: acknowledgedStep,
        }),
    );
    if (beat.beat.action.type === 'keypoint_unverified') break;
  }
  assert.ok(acknowledgedStep > issuedMark);
  assert.equal(fixture.store.inspect(live.id)?.snapshot.keypoints?.[0].status, 'unverified');
});
