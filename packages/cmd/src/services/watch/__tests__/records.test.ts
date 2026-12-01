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
  lastStep: null,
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

const step = (id: string, done = false) => ({
  id,
  done,
  title: `step ${id}`,
  category: 'pw:api',
  duration: 30,
});

describe('RecordEvents', () => {
  it('begins a test once and follows its current step', () => {
    const events = new RecordEvents();
    expect(
      events.next(record({ attempts: [attempt({ lastStep: step('s1') })] }))
    ).toEqual([
      {
        type: 'testBegin',
        testId: 'r1',
        title: ['auth', 'logs in'],
        file: 'login.spec.ts',
        project: 'chromium',
        worker: 'm1/1',
        retry: 0,
      },
      {
        type: 'stepBegin',
        testId: 'r1',
        stepId: 's1',
        title: 'step s1',
        category: 'pw:api',
      },
    ]);
    expect(
      events.next(record({ attempts: [attempt({ lastStep: step('s1') })] }))
    ).toEqual([]);
    expect(
      events.next(record({ attempts: [attempt({ lastStep: step('s2') })] }))
    ).toEqual([
      { type: 'stepEnd', testId: 'r1', stepId: 's1', durationMs: 0 },
      {
        type: 'stepBegin',
        testId: 'r1',
        stepId: 's2',
        title: 'step s2',
        category: 'pw:api',
      },
    ]);
    expect(
      events.next(
        record({
          done: true,
          attempts: [attempt({ done: true, lastStep: step('s2', true) })],
        })
      )
    ).toEqual([
      { type: 'stepEnd', testId: 'r1', stepId: 's2', durationMs: 30 },
      {
        type: 'testEnd',
        testId: 'r1',
        status: 'passed',
        durationMs: 1200,
        retry: 0,
        error: undefined,
      },
    ]);
    expect(
      events.next(record({ done: true, attempts: [attempt({ done: true })] }))
    ).toEqual([]);
  });

  it('reports a step that began and ended between two reads once', () => {
    const events = new RecordEvents();
    const error = {
      message: 'Error: wrong total',
      location: { file: 'tests/cart.spec.ts', line: 22 },
    };
    const missed = record({
      attempts: [attempt({ lastStep: { ...step('s1', true), error } })],
    });
    expect(events.next(missed)).toEqual([
      {
        type: 'testBegin',
        testId: 'r1',
        title: ['auth', 'logs in'],
        file: 'login.spec.ts',
        project: 'chromium',
        worker: 'm1/1',
        retry: 0,
      },
      {
        type: 'stepBegin',
        testId: 'r1',
        stepId: 's1',
        title: 'step s1',
        category: 'pw:api',
      },
      {
        type: 'stepEnd',
        testId: 'r1',
        stepId: 's1',
        durationMs: 30,
        error: 'Error: wrong total',
        errorDetail: { location: error.location },
      },
    ]);
    expect(events.next(missed)).toEqual([]);
  });

  it.each([
    [undefined, ['testBegin', 'testEnd']],
    [{ message: 'boom' }, ['testBegin', 'stepBegin', 'stepEnd', 'testEnd']],
  ])(
    'reports the missed last step of a done attempt with error %o as %o',
    (error, types) => {
      const out = new RecordEvents().next(
        record({
          done: true,
          attempts: [
            attempt({
              done: true,
              status: error ? 'failed' : 'passed',
              lastStep: { ...step('s1', true), error },
            }),
          ],
        })
      );
      expect(out.map((e) => e.type)).toEqual(types);
    }
  );

  it('ignores an older record whose step has ended', () => {
    const events = new RecordEvents();
    const withStep = (lastStep: TestRecordAttempt['lastStep']) =>
      record({ attempts: [attempt({ lastStep })] });
    events.next(withStep(step('s1')));
    events.next(withStep(step('s2')));
    expect(events.next(withStep(step('s1')))).toEqual([]);
    expect(events.next(withStep(step('s1', true)))).toEqual([]);
    expect(
      events.next(withStep({ ...step('s2', true), error: { message: 'boom' } }))
    ).toEqual([
      {
        type: 'stepEnd',
        testId: 'r1',
        stepId: 's2',
        durationMs: 30,
        error: 'boom',
      },
    ]);
  });

  it('ignores an older record whose step started before the open one', () => {
    const events = new RecordEvents();
    const withStep = (lastStep: TestRecordAttempt['lastStep']) =>
      record({ attempts: [attempt({ lastStep })] });
    const at = (second: number) =>
      `2026-12-01T00:00:${String(second).padStart(2, '0')}.000Z`;
    events.next(withStep({ ...step('s2'), startTime: at(5) }));
    expect(events.next(withStep({ ...step('s0'), startTime: at(1) }))).toEqual(
      []
    );
    expect(events.next(withStep(null))).toEqual([]);
    expect(
      events.next(
        withStep({
          ...step('s2', true),
          startTime: at(5),
          error: { message: 'boom' },
        })
      )
    ).toEqual([
      {
        type: 'stepEnd',
        testId: 'r1',
        stepId: 's2',
        durationMs: 30,
        error: 'boom',
      },
    ]);
  });

  it('ends a step with its error', () => {
    const events = new RecordEvents();
    events.next(record({ attempts: [attempt({ lastStep: step('s1') })] }));
    const error = {
      message: 'Error: wrong total',
      snippet: '> 22 |   expect(total).toBe(2);',
      location: { file: 'tests/cart.spec.ts', line: 22 },
    };
    expect(
      events.next(
        record({
          attempts: [attempt({ lastStep: { ...step('s1', true), error } })],
        })
      )
    ).toEqual([
      {
        type: 'stepEnd',
        testId: 'r1',
        stepId: 's1',
        durationMs: 30,
        error: 'Error: wrong total',
        errorDetail: { location: error.location, snippet: error.snippet },
      },
    ]);
  });

  it('reads a missing parallel index and step category', () => {
    const out = new RecordEvents().next(
      record({
        attempts: [
          attempt({
            parallelIndex: null,
            lastStep: { ...step('s1'), category: null },
          }),
        ],
      })
    );
    expect(out[0]).toMatchObject({ type: 'testBegin', worker: 'm1' });
    expect(out[1]).toEqual({
      type: 'stepBegin',
      testId: 'r1',
      stepId: 's1',
      title: 'step s1',
      category: undefined,
    });
  });

  it.each([
    ['beforeEach', 'beforeEach'],
    [null, undefined],
    [undefined, undefined],
  ] as const)(
    'passes on hook %o of a step as %o and keeps its category',
    (hook, expected) => {
      const lastStep = { ...step('g1'), title: 'Navigate to "/"', hook };
      const event = new RecordEvents().next(
        record({ attempts: [attempt({ lastStep })] })
      )[1];
      expect(event).toEqual({
        type: 'stepBegin',
        testId: 'r1',
        stepId: 'g1',
        title: 'Navigate to "/"',
        category: 'pw:api',
        hook: expected,
      });
    }
  );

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
