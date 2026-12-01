import type {
  StepHook,
  TerminalErrorDetail,
  TerminalRunEvent,
  TestEndStatus,
} from './events';

type RecordError = {
  message?: string | null;
  snippet?: string | null;
  location?: { file: string; line: number } | null;
};

/** An attempt of a test record as `GET /stream/runs/:runId` sends it. */
export type TestRecordAttempt = {
  attempt: number;
  parallelIndex: number | null;
  status: 'passed' | 'failed' | 'timedOut' | 'skipped' | 'interrupted';
  duration: number;
  done: boolean;
  error?: RecordError | null;
  lastStep?: {
    id: string;
    done: boolean;
    title: string;
    category: string | null;
    /** The hook or fixture the step runs in; older servers do not send it. */
    hook?: StepHook | null;
    duration: number;
    startTime?: string | null;
    error?: RecordError | null;
  } | null;
};

/**
 * A test record as `GET /stream/runs/:runId` sends it, with the fields `watch`
 * reads (`toStreamRecord` in the API's `runStream/records.ts`).
 */
export type TestRecord = {
  recordId: string;
  machineId: string;
  project: string | null;
  spec: string;
  title: string[];
  /**
   * The result of the test once it is done: `passed`, `failed`, `pending`
   * (skipped) or `skipped` (interrupted). Unlike the status of an attempt, it
   * counts a test marked with `test.fail()` that failed as passed.
   */
  state?: string;
  done: boolean;
  flaky: boolean;
  attempts: TestRecordAttempt[];
};

type Seen = {
  begun: Set<number>;
  ended: Set<number>;
  step?: string;
  /** When `step` started, in milliseconds since the epoch. */
  stepStartedAt?: number;
  endedSteps: Set<string>;
  /** The last attempt was reported with the result of the done record. */
  doneEnded?: boolean;
};

/**
 * Turns successive snapshots of test records into events. A record can be
 * fetched many times while it runs and arrives whole each time, so this keeps
 * what was already reported per record and emits only the difference.
 */
export class RecordEvents {
  private seen = new Map<string, Seen>();

  next(record: TestRecord): TerminalRunEvent[] {
    const testId = record.recordId;
    let seen = this.seen.get(testId);
    if (!seen) {
      seen = { begun: new Set(), ended: new Set(), endedSteps: new Set() };
      this.seen.set(testId, seen);
    }
    const events: TerminalRunEvent[] = [];
    const attempts = [...record.attempts].sort((a, b) => a.attempt - b.attempt);
    const last = attempts[attempts.length - 1];

    for (const attempt of attempts) {
      const retry = attempt.attempt;
      if (!seen.begun.has(retry)) {
        seen.begun.add(retry);
        events.push({
          type: 'testBegin',
          testId,
          title: record.title,
          file: record.spec,
          project: record.project || undefined,
          worker:
            attempt.parallelIndex === null
              ? record.machineId
              : `${record.machineId}/${attempt.parallelIndex}`,
          retry,
        });
      }
      if (seen.ended.has(retry)) continue;

      events.push(...lastStepEvents(testId, attempt, seen));

      if (attempt.done) {
        seen.ended.add(retry);
        const final = record.done && attempt === last;
        seen.doneEnded ||= final;
        events.push(testEnd(testId, attempt, final ? record : undefined));
      }
    }

    // The record can be marked done after its last attempt was reported, so
    // the result of the record was not known then.
    if (record.done && last?.done && !seen.doneEnded) {
      seen.doneEnded = true;
      if (recordStatus(record, last) !== toTestEndStatus(last.status)) {
        events.push(testEnd(testId, last, record));
      }
    }
    return events;
  }
}

function lastStepEvents(
  testId: string,
  attempt: TestRecordAttempt,
  seen: Seen
): TerminalRunEvent[] {
  const events: TerminalRunEvent[] = [];
  // Records carry only the latest step, so a step in between two fetches
  // is never reported. Older servers do not send `hook`, so a step inside a
  // hook or fixture prints as a step of the test.
  const step = attempt.lastStep;
  // A record older than one already read, as when a reconnect reads another
  // copy of the database: its step has ended, it started before the open
  // step, or the attempt has no step yet.
  if (step && seen.endedSteps.has(step.id)) return events;
  if (
    seen.step &&
    !attempt.done &&
    (!step ||
      (step.startTime &&
        seen.stepStartedAt !== undefined &&
        Date.parse(step.startTime) < seen.stepStartedAt))
  ) {
    return events;
  }
  const open = step && !step.done && !attempt.done ? step : undefined;
  if (seen.step && seen.step !== open?.id) {
    const ended = step?.id === seen.step ? step : undefined;
    events.push(stepEnd(testId, seen.step, ended));
    seen.endedSteps.add(seen.step);
    seen.step = undefined;
  }
  if (open && seen.step !== open.id) {
    seen.step = open.id;
    seen.stepStartedAt = open.startTime
      ? Date.parse(open.startTime)
      : undefined;
    events.push(stepBegin(testId, open));
  }
  // A step that began and ended between two reads. Of a done attempt, only a
  // step with an error is reported: otherwise the first snapshot of a run
  // under way prints the last step of every finished test.
  if (
    step &&
    !open &&
    !seen.endedSteps.has(step.id) &&
    (!attempt.done || step.error)
  ) {
    events.push(stepBegin(testId, step), stepEnd(testId, step.id, step));
    seen.endedSteps.add(step.id);
  }
  return events;
}

type LastStep = NonNullable<TestRecordAttempt['lastStep']>;

function stepBegin(testId: string, step: LastStep): TerminalRunEvent {
  return {
    type: 'stepBegin',
    testId,
    stepId: step.id,
    title: step.title,
    category: step.category ?? undefined,
    hook: step.hook ?? undefined,
  };
}

/** `step` is the record's step when it is the one that ended. */
function stepEnd(
  testId: string,
  stepId: string,
  step: LastStep | undefined
): TerminalRunEvent {
  return {
    type: 'stepEnd',
    testId,
    stepId,
    durationMs: step?.duration ?? 0,
    error: step?.error?.message ?? undefined,
    errorDetail: errorDetail(step?.error),
  };
}

function errorDetail(
  error: RecordError | null | undefined
): TerminalErrorDetail | undefined {
  if (!error?.location && !error?.snippet) return undefined;
  return {
    location: error.location ?? undefined,
    snippet: error.snippet ?? undefined,
  };
}

/**
 * `doneRecord` is the record when `attempt` is its last attempt and the
 * record is done: the result is then the record's.
 */
function testEnd(
  testId: string,
  attempt: TestRecordAttempt,
  doneRecord?: TestRecord
): TerminalRunEvent {
  const status = doneRecord
    ? recordStatus(doneRecord, attempt)
    : toTestEndStatus(attempt.status);
  return {
    type: 'testEnd',
    testId,
    status,
    durationMs: attempt.duration,
    retry: attempt.attempt,
    error:
      attempt.error?.message ??
      (attempt.status === 'interrupted'
        ? 'Interrupted'
        : status === 'failed' && attempt.status === 'passed'
          ? 'Expected to fail, but passed'
          : undefined),
    errorDetail: errorDetail(attempt.error),
  };
}

/**
 * The result of a done record, reported on its last attempt. A test marked
 * with `test.fail()` fails when its attempt passes, and passes when it fails.
 */
function recordStatus(
  record: TestRecord,
  last: TestRecordAttempt
): TestEndStatus {
  if (record.flaky) return 'flaky';
  // A test that a Currents action quarantined or skipped after it failed:
  // `currents run upload` stores it as pending and keeps the failed attempt.
  if (record.state === 'pending') return 'skipped';
  const status = toTestEndStatus(last.status);
  if (record.state === 'passed' && status === 'failed') return 'passed';
  if (record.state === 'failed' && status === 'passed') return 'failed';
  return status;
}

/**
 * The events have no interrupted status. An interrupted test did not finish,
 * so it is reported as failed, with "Interrupted" when it has no error.
 */
function toTestEndStatus(status: TestRecordAttempt['status']): TestEndStatus {
  return status === 'interrupted' ? 'failed' : status;
}
