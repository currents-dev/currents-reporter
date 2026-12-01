import type {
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
      seen = { begun: new Set(), ended: new Set() };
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
