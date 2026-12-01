import { describe, expect, it } from 'vitest';
import {
  RecordEvents,
  type TestRecord,
  type TestRecordAttempt,
} from '../records';

const attempt = (over: Partial<TestRecordAttempt> = {}): TestRecordAttempt => ({
  attempt: 0,
  parallelIndex: 1,
  status: 'passed',
  duration: 1200,
  done: false,
  ...over,
});

const record = (over: Partial<TestRecord> = {}): TestRecord => ({
  recordId: 'r1',
  machineId: 'm1',
  project: 'chromium',
  spec: 'login.spec.ts',
  title: ['auth', 'logs in'],
  done: false,
  flaky: false,
  attempts: [attempt()],
  ...over,
});

describe('RecordEvents', () => {
  it('begins and ends each attempt once', () => {
    const events = new RecordEvents();
    expect(events.next(record())).toEqual([
      {
        type: 'testBegin',
        testId: 'r1',
        title: ['auth', 'logs in'],
        file: 'login.spec.ts',
        project: 'chromium',
        worker: 'm1/1',
        retry: 0,
      },
    ]);
    expect(events.next(record())).toEqual([]);
    const done = record({ done: true, attempts: [attempt({ done: true })] });
    expect(events.next(done)).toEqual([
      {
        type: 'testEnd',
        testId: 'r1',
        status: 'passed',
        durationMs: 1200,
        retry: 0,
        error: undefined,
      },
    ]);
    expect(events.next(done)).toEqual([]);
  });

  it('names the machine alone as the worker without a parallel index', () => {
    const out = new RecordEvents().next(
      record({ attempts: [attempt({ parallelIndex: null })] })
    );
    expect(out[0]).toMatchObject({ type: 'testBegin', worker: 'm1' });
  });

  it('passes on the error, its location and snippet', () => {
    const error = {
      message: 'Error: wrong total',
      snippet: '> 22 |   expect(total).toBe(2);',
      location: { file: 'tests/cart.spec.ts', line: 22 },
    };
    const out = new RecordEvents().next(
      record({
        done: true,
        state: 'failed',
        attempts: [attempt({ done: true, status: 'failed', error })],
      })
    );
    expect(out[1]).toEqual({
      type: 'testEnd',
      testId: 'r1',
      status: 'failed',
      durationMs: 1200,
      retry: 0,
      error: 'Error: wrong total',
      errorDetail: { location: error.location, snippet: error.snippet },
    });
  });

  it('reports each attempt and marks the last one flaky', () => {
    const events = new RecordEvents();
    const failed = attempt({
      done: true,
      status: 'failed',
      error: { message: 'Expected 1\nReceived 2' },
    });
    const retry = attempt({ attempt: 1, parallelIndex: 2, done: true });
    const out = events.next(
      record({ done: true, flaky: true, attempts: [retry, failed] })
    );
    expect(
      out.map((e) => [e.type, 'status' in e ? e.status : undefined])
    ).toEqual([
      ['testBegin', undefined],
      ['testEnd', 'failed'],
      ['testBegin', undefined],
      ['testEnd', 'flaky'],
    ]);
    expect(out[2]).toMatchObject({ worker: 'm1/2', retry: 1 });
  });

  it('corrects the last result when the record is marked flaky later', () => {
    const events = new RecordEvents();
    const failed = attempt({ done: true, status: 'failed' });
    const passed = attempt({ attempt: 1, done: true });
    events.next(record({ attempts: [failed, passed] }));
    expect(
      events.next(
        record({ done: true, flaky: true, attempts: [failed, passed] })
      )
    ).toEqual([
      {
        type: 'testEnd',
        testId: 'r1',
        status: 'flaky',
        durationMs: 1200,
        retry: 1,
        error: undefined,
      },
    ]);
  });

  it('reports a test.fail() test that failed as passed', () => {
    const failed = attempt({
      done: true,
      status: 'failed',
      error: { message: 'Expected 1' },
    });
    const out = new RecordEvents().next(
      record({ done: true, state: 'passed', attempts: [failed] })
    );
    expect(out[1]).toMatchObject({ type: 'testEnd', status: 'passed' });
  });

  it('reports a failed test that an action quarantined as skipped', () => {
    const failed = attempt({
      done: true,
      status: 'failed',
      error: { message: 'Expected 1' },
    });
    const out = new RecordEvents().next(
      record({ done: true, state: 'pending', attempts: [failed] })
    );
    expect(out[1]).toMatchObject({ type: 'testEnd', status: 'skipped' });
  });

  it('reports a test.fail() test that passed as failed', () => {
    const out = new RecordEvents().next(
      record({
        done: true,
        state: 'failed',
        attempts: [attempt({ done: true })],
      })
    );
    expect(out[1]).toMatchObject({
      type: 'testEnd',
      status: 'failed',
      error: 'Expected to fail, but passed',
    });
  });

  it('corrects the last result of a test.fail() test marked done later', () => {
    const events = new RecordEvents();
    const failed = attempt({ done: true, status: 'failed' });
    expect(events.next(record({ attempts: [failed] }))[1]).toMatchObject({
      status: 'failed',
    });
    expect(
      events.next(record({ done: true, state: 'passed', attempts: [failed] }))
    ).toMatchObject([{ type: 'testEnd', status: 'passed', retry: 0 }]);
  });

  it('does not report the last attempt again when the done record agrees', () => {
    const events = new RecordEvents();
    const failed = attempt({ done: true, status: 'failed' });
    events.next(record({ attempts: [failed] }));
    expect(
      events.next(record({ done: true, state: 'failed', attempts: [failed] }))
    ).toEqual([]);
  });

  it('reports an interrupted attempt as failed', () => {
    const out = new RecordEvents().next(
      record({ attempts: [attempt({ done: true, status: 'interrupted' })] })
    );
    expect(out[1]).toMatchObject({ status: 'failed', error: 'Interrupted' });
  });
});
