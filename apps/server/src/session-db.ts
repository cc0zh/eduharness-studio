import type { DatabaseSync } from 'node:sqlite';
import {
  type LessonBasis,
  type LessonBeat,
  type LessonRecord,
  type LessonScript,
  type LessonTraceSpan,
  reduceSession,
  SESSION_EVENT_VERSION,
  type SessionAggregate,
  type SessionEvent,
  type TeacherTurnTrace,
  type TeachingState,
  type TeachingTransition,
} from '@eduharness-studio/engine';
import type { TeacherProgress } from '@eduharness-studio/engine/teacher';

const currentFormat = `json_extract(snapshot_json, '$.version') = ${SESSION_EVENT_VERSION}`;

interface MaterializedQueue {
  version: typeof SESSION_EVENT_VERSION;
  generation: number;
  retired: boolean;
  askStep: number | null;
  topic: string;
  script: LessonScript;
  teacher?: TeacherProgress;
  basis?: LessonBasis;
}

const KNOWN_EVENT_KINDS = new Set<SessionEvent['kind']>([
  'created',
  'state',
  'stream',
  'superseded',
  'retired',
  'beat',
  'played-step',
  'subtitle',
  'answer',
  'interrupt',
  'script-updated',
  'trace',
  'teacher-turn',
]);

function parseEventRow(kind: string, payloadJson: string): SessionEvent | undefined {
  if (!KNOWN_EVENT_KINDS.has(kind as SessionEvent['kind'])) return undefined;
  return { kind, payload: JSON.parse(payloadJson) } as SessionEvent;
}

function hydrateLegacySession(
  row: {
    id: string;
    course_id: string | null;
    lesson_id: string;
    state: TeachingState;
    lastPlayed: number;
    snapshot_json: string;
  },
  events: readonly SessionEvent[],
): SessionAggregate {
  const queue = JSON.parse(row.snapshot_json) as MaterializedQueue;
  const records: LessonRecord[] = [];
  const playedStepIds: number[] = [];
  const transitions: TeachingTransition[] = [];
  const spans: LessonTraceSpan[] = [];
  const teacherTurns: TeacherTurnTrace[] = [];
  const interruptedGenerations: number[] = [];
  let lastBeat: LessonBeat | undefined;
  let lastSubtitle: Extract<LessonRecord, { kind: 'subtitle' }> | undefined;
  let lastAnswer: Extract<LessonRecord, { kind: 'answer' }> | undefined;

  for (const event of events) {
    switch (event.kind) {
      case 'state':
        transitions.push(event.payload);
        break;
      case 'beat':
        lastBeat = event.payload;
        break;
      case 'played-step':
        if (typeof event.payload.step_id === 'number') playedStepIds.push(event.payload.step_id);
        break;
      case 'subtitle':
        lastSubtitle = event.payload;
        records.push(event.payload);
        break;
      case 'answer':
        lastAnswer = event.payload;
        records.push(event.payload);
        break;
      case 'interrupt':
        interruptedGenerations.push(event.payload.previous_generation);
        records.push(event.payload);
        break;
      case 'trace':
        spans.push(event.payload);
        break;
      case 'teacher-turn':
        teacherTurns.push(event.payload);
        break;
      default:
        break;
    }
  }

  return {
    id: row.id,
    version: SESSION_EVENT_VERSION,
    courseId: row.course_id ?? '',
    lessonId: row.lesson_id,
    topic: queue.topic,
    state: row.state,
    generation: queue.generation,
    retired: queue.retired,
    lastPlayed: row.lastPlayed,
    askStep: queue.askStep,
    script: queue.script,
    teacher: queue.teacher,
    basis: queue.basis,
    lastBeat,
    lastSubtitle,
    lastAnswer,
    interruptedGenerations,
    records,
    playedStepIds,
    transitions,
    spans,
    teacherTurns,
  };
}

/** Shared persisted reads; safe to construct with a read-only SQLite connection. */
export function sessionReader(db: DatabaseSync) {
  const selectEvents = db.prepare(
    'SELECT kind, payload_json FROM session_events WHERE session_id = ? ORDER BY id',
  );
  const getCache = db.prepare(`
    SELECT id, course_id, lesson_id, state, COALESCE(last_played_step_id, 0) AS lastPlayed, snapshot_json
    FROM sessions WHERE id = ? AND ${currentFormat}
  `);

  function events(id: string): SessionEvent[] {
    const out: SessionEvent[] = [];
    for (const row of selectEvents.all(id) as { kind: string; payload_json: string }[]) {
      const parsed = parseEventRow(String(row.kind), String(row.payload_json));
      if (parsed) out.push(parsed);
    }
    return out;
  }

  function cacheRow(id: string) {
    return getCache.get(id) as
      | {
          id: string;
          course_id: string | null;
          lesson_id: string;
          state: TeachingState;
          lastPlayed: number;
          snapshot_json: string;
        }
      | undefined;
  }

  return {
    events,
    cacheRow,
    load(id: string): SessionAggregate | undefined {
      const stream = events(id);
      const reduced = reduceSession(id, stream);
      if (reduced) return reduced;
      const legacy = cacheRow(id);
      return legacy ? hydrateLegacySession(legacy, stream) : undefined;
    },
    latestId() {
      const row = db
        .prepare(`
        SELECT id FROM sessions WHERE ${currentFormat} AND json_extract(snapshot_json, '$.retired') = 0
        ORDER BY updated_at DESC, rowid DESC LIMIT 1
      `)
        .get();
      return typeof row?.id === 'string' ? row.id : undefined;
    },
    readTransaction<T>(read: () => T): T {
      db.exec('BEGIN');
      try {
        const result = read();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

export function sessionDatabase(db: DatabaseSync) {
  const reader = sessionReader(db);
  const upsertCache = db.prepare(`
    INSERT INTO sessions (id, course_id, lesson_id, state, last_played_step_id, snapshot_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      course_id = excluded.course_id,
      lesson_id = excluded.lesson_id,
      state = excluded.state,
      last_played_step_id = excluded.last_played_step_id,
      snapshot_json = excluded.snapshot_json,
      updated_at = excluded.updated_at
  `);
  const latest = db.prepare(`
    SELECT id FROM sessions WHERE course_id = ? AND lesson_id = ? AND ${currentFormat}
      AND json_extract(snapshot_json, '$.retired') = 0
    ORDER BY updated_at DESC, rowid DESC LIMIT 1
  `);
  const unversioned = db.prepare(`
    SELECT 1 FROM sessions WHERE course_id = ? AND lesson_id = ?
      AND json_type(snapshot_json, '$.version') IS NULL
    ORDER BY updated_at DESC, rowid DESC LIMIT 1
  `);
  const unversionedById = db.prepare(`
    SELECT 1 FROM sessions WHERE id = ?
      AND json_type(snapshot_json, '$.version') IS NULL LIMIT 1
  `);
  const append = db.prepare(`
    INSERT INTO session_events (session_id, kind, payload_json, created_at) VALUES (?, ?, ?, ?)
  `);
  const eventSourcedIds = db.prepare(
    "SELECT DISTINCT session_id FROM session_events WHERE kind = 'created' ORDER BY id",
  );
  const acquireTeacherLock = db.prepare(`
    INSERT INTO teacher_turn_locks (scope, token, expires_at) VALUES (?, ?, ?)
    ON CONFLICT(scope) DO UPDATE SET token = excluded.token, expires_at = excluded.expires_at
      WHERE teacher_turn_locks.expires_at <= ?
  `);
  const ownsTeacherLock = db.prepare(
    'SELECT 1 FROM teacher_turn_locks WHERE scope = ? AND token = ? AND expires_at > ?',
  );
  const releaseTeacherLock = db.prepare(
    'DELETE FROM teacher_turn_locks WHERE scope = ? AND token = ?',
  );
  const activeTeacherLock = db.prepare(
    'SELECT 1 FROM teacher_turn_locks WHERE scope LIKE ? AND expires_at > ? LIMIT 1',
  );

  function materialize(session: SessionAggregate) {
    const queue: MaterializedQueue = {
      version: session.version,
      generation: session.generation,
      retired: session.retired,
      askStep: session.askStep,
      topic: session.topic,
      script: session.script,
      ...(session.teacher ? { teacher: session.teacher } : {}),
      ...(session.basis ? { basis: session.basis } : {}),
    };
    upsertCache.run(
      session.id,
      session.courseId,
      session.lessonId,
      session.state,
      session.lastPlayed || null,
      JSON.stringify(queue),
      new Date().toISOString(),
    );
  }

  function appendEvents(id: string, newEvents: readonly SessionEvent[]): SessionAggregate {
    const now = new Date().toISOString();
    for (const event of newEvents) {
      append.run(id, event.kind, JSON.stringify(event.payload), now);
    }
    const reduced = reader.load(id);
    if (!reduced) throw new Error(`Missing event-sourced session ${id} after append`);
    materialize(reduced);
    return reduced;
  }

  function appendDiagnostics(
    id: string,
    diagnostics: readonly Extract<SessionEvent, { kind: 'trace' | 'teacher-turn' }>[],
  ) {
    const now = new Date().toISOString();
    for (const event of diagnostics) {
      append.run(id, event.kind, JSON.stringify(event.payload), now);
    }
  }

  function rebuildSession(id: string): SessionAggregate | undefined {
    const reduced = reduceSession(id, reader.events(id));
    if (!reduced) return undefined;
    materialize(reduced);
    return reduced;
  }

  return {
    ...reader,
    latest(courseId: string, lessonId: string) {
      const row = latest.get(courseId, lessonId);
      return typeof row?.id === 'string' ? reader.load(row.id) : undefined;
    },
    hasUnversioned(courseId: string, lessonId: string) {
      return Boolean(unversioned.get(courseId, lessonId));
    },
    hasUnversionedId(id: string) {
      return Boolean(unversionedById.get(id));
    },
    appendEvents,
    appendDiagnostics,
    rebuildSession,
    rebuildAllSessions() {
      let count = 0;
      for (const row of eventSourcedIds.all() as { session_id: string }[]) {
        if (rebuildSession(String(row.session_id))) count += 1;
      }
      return count;
    },
    acquireTeacherLock(scope: string, token: string, leaseMs: number) {
      const now = Date.now();
      return acquireTeacherLock.run(scope, token, now + leaseMs, now).changes === 1;
    },
    ownsTeacherLock(scope: string, token: string) {
      return Boolean(ownsTeacherLock.get(scope, token, Date.now()));
    },
    releaseTeacherLock(scope: string, token: string) {
      releaseTeacherLock.run(scope, token);
    },
    hasTeacherLock(prefix: string) {
      return Boolean(activeTeacherLock.get(`${prefix}%`, Date.now()));
    },
    transaction<T>(write: () => T): T {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = write();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}
