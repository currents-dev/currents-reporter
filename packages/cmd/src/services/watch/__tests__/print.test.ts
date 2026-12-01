import { describe, expect, it, vi } from 'vitest';
import { createLinePrinter } from '../print';
import { RecordEvents, type TestRecord } from '../records';

vi.mock('@logger', () => {
  const plain = (s: string) => s;
  return { dim: plain, green: plain, red: plain, yellow: plain };
});

describe('createLinePrinter', () => {
  it('prints finished tests and a summary that counts the last result', () => {
    const lines: string[] = [];
    const print = createLinePrinter((line) => lines.push(line));
    print({ type: 'runBegin', totalTests: 2, startedAt: 0 });
    print({
      type: 'testBegin',
      testId: 'a',
      title: ['auth', 'logs in'],
      file: 'login.spec.ts',
      project: 'chromium',
      worker: 'm/0',
      retry: 0,
    });
    print({
      type: 'testEnd',
      testId: 'a',
      status: 'failed',
      durationMs: 1200,
      retry: 0,
      error: '\nExpected 1\nReceived 2',
    });
    print({
      type: 'testBegin',
      testId: 'a',
      title: ['auth', 'logs in'],
      file: 'login.spec.ts',
      project: 'chromium',
      worker: 'm/1',
      retry: 1,
    });
    print({
      type: 'testEnd',
      testId: 'a',
      status: 'flaky',
      durationMs: 900,
      retry: 1,
    });
    print({
      type: 'testBegin',
      testId: 'b',
      title: ['pays'],
      file: 'cart.spec.ts',
      worker: 'm/0',
      retry: 0,
    });
    print({
      type: 'testEnd',
      testId: 'b',
      status: 'passed',
      durationMs: 50,
      retry: 0,
    });
    print({ type: 'runEnd', status: 'passed' });
    expect(lines).toEqual([
      'Watching 2 tests',
      '▸ [chromium] login.spec.ts › auth › logs in',
      '✗ [chromium] login.spec.ts › auth › logs in 1.2s',
      '      Expected 1',
      '      Received 2',
      '▸ [chromium] login.spec.ts › auth › logs in (retry 1)',
      '~ [chromium] login.spec.ts › auth › logs in (retry 1) 0.9s',
      '▸ cart.spec.ts › pays',
      '✓ cart.spec.ts › pays 0.1s',
      '',
      'Run passed: 1 passed, 0 failed, 1 flaky, 0 skipped',
    ]);
  });

  it('prints steps as they begin, skips setup, and prints an error once', () => {
    const lines: string[] = [];
    const print = createLinePrinter((line) => lines.push(line), '/repo');
    print({
      type: 'testBegin',
      testId: 'a',
      title: ['checkout'],
      file: 'cart.spec.ts',
      worker: 'm/0',
      retry: 0,
    });
    print({
      type: 'stepBegin',
      testId: 'a',
      stepId: 'hook',
      title: 'Before Hooks',
      category: 'hook',
    });
    print({
      type: 'stepBegin',
      testId: 'a',
      stepId: 'fixture',
      title: 'page',
      category: 'fixture',
      parentStepId: 'hook',
    });
    print({ type: 'stepEnd', testId: 'a', stepId: 'hook', durationMs: 5 });
    print({
      type: 'stepBegin',
      testId: 'a',
      stepId: 'total',
      title: 'check the total',
      category: 'test.step',
    });
    print({
      type: 'stepBegin',
      testId: 'a',
      stepId: 'expect',
      title: 'toBe',
      category: 'expect',
      parentStepId: 'total',
    });
    const error = 'Error: wrong total\nExpected: 2';
    const errorDetail = {
      location: { file: '/repo/tests/cart.spec.ts', line: 22 },
      snippet: '> 22 |   expect(total).toBe(2);',
    };
    print({
      type: 'stepEnd',
      testId: 'a',
      stepId: 'expect',
      durationMs: 1,
      error,
      errorDetail,
    });
    print({
      type: 'stepEnd',
      testId: 'a',
      stepId: 'total',
      durationMs: 1000,
      error,
      errorDetail,
    });
    print({
      type: 'testEnd',
      testId: 'a',
      status: 'failed',
      durationMs: 1200,
      retry: 0,
      error,
      errorDetail,
    });
    expect(lines).toEqual([
      '▸ cart.spec.ts › checkout',
      '  checkout › check the total',
      '  checkout ›   toBe',
      '  checkout ›   ✗ toBe 0.0s',
      '      Error: wrong total',
      '      Expected: 2',
      '      at tests/cart.spec.ts:22',
      '      > 22 |   expect(total).toBe(2);',
      '  checkout › ✗ check the total 1.0s',
      '✗ cart.spec.ts › checkout 1.2s',
    ]);
  });

  it('removes escape sequences from server text and keeps the error readable', () => {
    const lines: string[] = [];
    const print = createLinePrinter((line) => lines.push(line), '/repo');
    print({
      type: 'testBegin',
      testId: 'a',
      title: ['pays\u001b[2K\u001b[1A'],
      file: 'cart.spec.ts\u001b]52;c;aGVsbG8=\u0007',
      project: '\u001b[31mchromium',
      worker: 'm/0',
      retry: 0,
    });
    print({
      type: 'stepBegin',
      testId: 'a',
      stepId: 's',
      title: 'click\r',
      category: 'pw:api',
    });
    print({
      type: 'testEnd',
      testId: 'a',
      status: 'failed',
      durationMs: 100,
      retry: 0,
      error:
        'Error: \u001b[2mexpect(\u001b[22m\u001b[31mreceived\u001b[39m\u001b[2m).\u001b[22mtoBe\nExpected: \u001b[32m2\u001b[39m',
      errorDetail: {
        location: { file: 'tests/cart\u001b[1A.spec.ts', line: 3 },
        snippet: '\u001b[31m>\u001b[39m 3 | expect(total).toBe(2);',
      },
    });
    expect(lines).toEqual([
      '▸ [chromium] cart.spec.ts › pays',
      '  [chromium] pays › click',
      '✗ [chromium] cart.spec.ts › pays 0.1s',
      '      Error: expect(received).toBe',
      '      Expected: 2',
      '      at tests/cart.spec.ts:3',
      '      > 3 | expect(total).toBe(2);',
    ]);
  });

  it('prints an attempt reported again once, and counts its last result', () => {
    const lines: string[] = [];
    const print = createLinePrinter((line) => lines.push(line));
    print({
      type: 'testBegin',
      testId: 'a',
      title: ['pays'],
      file: 'cart.spec.ts',
      worker: 'm/0',
      retry: 1,
    });
    print({
      type: 'testEnd',
      testId: 'a',
      status: 'passed',
      durationMs: 100,
      retry: 1,
    });
    print({
      type: 'testEnd',
      testId: 'a',
      status: 'flaky',
      durationMs: 100,
      retry: 1,
    });
    print({ type: 'runEnd', status: 'passed' });
    expect(lines).toEqual([
      '▸ cart.spec.ts › pays (retry 1)',
      '✓ cart.spec.ts › pays (retry 1) 0.1s',
      '',
      'Run passed: 0 passed, 0 failed, 1 flaky, 0 skipped',
    ]);
  });

  it('prints a run without a status as ended', () => {
    const lines: string[] = [];
    const print = createLinePrinter((line) => lines.push(line));
    print({ type: 'runEnd' });
    expect(lines).toEqual([
      '',
      'Run ended: 0 passed, 0 failed, 0 flaky, 0 skipped',
    ]);
  });

  it('prints the location of an error from another machine as stored', () => {
    const lines: string[] = [];
    const print = createLinePrinter(
      (line) => lines.push(line),
      '/Users/me/repo'
    );
    print({
      type: 'testBegin',
      testId: 'a',
      title: ['pays'],
      file: 'cart.spec.ts',
      worker: 'm/0',
      retry: 0,
    });
    print({
      type: 'testEnd',
      testId: 'a',
      status: 'failed',
      durationMs: 100,
      retry: 0,
      error: 'Error: wrong total',
      errorDetail: {
        location: {
          file: '/home/runner/work/repo/repo/tests/cart.spec.ts',
          line: 22,
        },
      },
    });
    expect(lines.slice(-1)).toEqual([
      '      at /home/runner/work/repo/repo/tests/cart.spec.ts:22',
    ]);
  });

  it('starts step lines with the project of the test', () => {
    const lines: string[] = [];
    const print = createLinePrinter((line) => lines.push(line));
    for (const project of ['chromium', 'firefox']) {
      print({
        type: 'testBegin',
        testId: project,
        title: ['logs in'],
        file: 'login.spec.ts',
        project,
        worker: 'm/0',
        retry: 0,
      });
      print({
        type: 'stepBegin',
        testId: project,
        stepId: `${project}-s1`,
        title: 'click',
        category: 'pw:api',
      });
    }
    expect(lines).toEqual([
      '▸ [chromium] login.spec.ts › logs in',
      '  [chromium] logs in › click',
      '▸ [firefox] login.spec.ts › logs in',
      '  [firefox] logs in › click',
    ]);
  });

  it('says when a run with tests sent no test results', () => {
    const lines: string[] = [];
    const print = createLinePrinter((line) => lines.push(line));
    print({ type: 'runBegin', totalTests: 12, startedAt: 0 });
    print({ type: 'runEnd', status: 'failed' });
    expect(lines).toEqual([
      'Watching 12 tests',
      '',
      'Run failed. No test results were found for this run.',
    ]);
  });

  it('prints a failed step only when its attempt fails', () => {
    const lines: string[] = [];
    const print = createLinePrinter((line) => lines.push(line));
    for (const [retry, status] of [
      [0, 'failed'],
      [1, 'passed'],
    ] as const) {
      print({
        type: 'testBegin',
        testId: 'a',
        title: ['polls'],
        file: 'poll.spec.ts',
        worker: 'm/0',
        retry,
      });
      print({
        type: 'stepBegin',
        testId: 'a',
        stepId: `s${retry}`,
        title: 'toHaveText',
        category: 'expect',
      });
      print({
        type: 'stepEnd',
        testId: 'a',
        stepId: `s${retry}`,
        durationMs: 500,
        error: 'Error: timed out',
      });
      print({ type: 'testEnd', testId: 'a', status, durationMs: 900, retry });
    }
    expect(lines).toEqual([
      '▸ poll.spec.ts › polls',
      '  polls › toHaveText',
      '  polls › ✗ toHaveText 0.5s',
      '      Error: timed out',
      '✗ poll.spec.ts › polls 0.9s',
      '▸ poll.spec.ts › polls (retry 1)',
      '  polls (retry 1) › toHaveText',
      '✓ poll.spec.ts › polls (retry 1) 0.9s',
    ]);
  });

  it.each([
    ['beforeEach', ['▸ login.spec.ts › logs in']],
    [null, ['▸ login.spec.ts › logs in', '  logs in › Navigate to "/"']],
    [undefined, ['▸ login.spec.ts › logs in', '  logs in › Navigate to "/"']],
  ] as const)('prints a stream step in hook %o as %o', (hook, expected) => {
    const lines: string[] = [];
    const print = createLinePrinter((line) => lines.push(line));
    const record: TestRecord = {
      recordId: 'r1',
      machineId: 'm1',
      project: null,
      spec: 'login.spec.ts',
      title: ['logs in'],
      done: false,
      flaky: false,
      attempts: [
        {
          attempt: 0,
          parallelIndex: 0,
          status: 'passed',
          duration: 0,
          done: false,
          lastStep: {
            id: 's1',
            done: false,
            title: 'Navigate to "/"',
            category: 'pw:api',
            duration: 0,
            ...(hook === undefined ? {} : { hook }),
          },
        },
      ],
    };
    new RecordEvents().next(record).forEach(print);
    expect(lines).toEqual(expected);
  });

  it.each([
    ['passed', 'Run passed'],
    ['failed', 'Run failed'],
    ['cancelled', 'Run cancelled'],
    ['timedOut', 'Run timed out'],
  ] as const)('names a %s run "%s"', (status, label) => {
    const lines: string[] = [];
    createLinePrinter((line) => lines.push(line))({ type: 'runEnd', status });
    expect(lines[1]).toBe(`${label}: 0 passed, 0 failed, 0 flaky, 0 skipped`);
  });

  it('leaves out a count of 0 tests and says nothing of missing results', () => {
    const lines: string[] = [];
    const print = createLinePrinter((line) => lines.push(line));
    print({ type: 'runBegin', totalTests: 0, startedAt: 0 });
    print({ type: 'runEnd', status: 'passed' });
    expect(lines).toEqual([
      'Watching the run',
      '',
      'Run passed: 0 passed, 0 failed, 0 flaky, 0 skipped',
    ]);
  });

  it('prints no error for a skipped test', () => {
    const lines: string[] = [];
    const print = createLinePrinter((line) => lines.push(line));
    print({
      type: 'testBegin',
      testId: 'a',
      title: ['pays'],
      file: 'cart.spec.ts',
      worker: 'm/0',
      retry: 0,
    });
    print({
      type: 'testEnd',
      testId: 'a',
      status: 'skipped',
      durationMs: 100,
      retry: 0,
      error: 'Error: quarantined failure',
    });
    print({ type: 'runEnd', status: 'passed' });
    expect(lines).toEqual([
      '▸ cart.spec.ts › pays',
      '- cart.spec.ts › pays 0.1s',
      '',
      'Run passed: 0 passed, 0 failed, 0 flaky, 1 skipped',
    ]);
  });

  it('prints the error of a step that ended between two reads when its test fails', () => {
    const lines: string[] = [];
    const print = createLinePrinter((line) => lines.push(line), '/repo');
    const events = new RecordEvents();
    const base: TestRecord = {
      recordId: 'r1',
      machineId: 'm1',
      project: null,
      spec: 'cart.spec.ts',
      title: ['pays'],
      done: false,
      flaky: false,
      attempts: [],
    };
    const attempt = {
      attempt: 0,
      parallelIndex: 0,
      status: 'failed' as const,
      duration: 1200,
      done: false,
      lastStep: {
        id: 's1',
        done: true,
        title: 'toHaveText',
        category: 'expect',
        duration: 500,
        error: {
          message: 'Error: wrong total',
          location: { file: 'tests/cart.spec.ts', line: 22 },
        },
      },
    };
    events.next({ ...base, attempts: [attempt] }).forEach(print);
    events
      .next({
        ...base,
        done: true,
        state: 'failed',
        attempts: [
          { ...attempt, done: true, error: { message: 'Error: wrong total' } },
        ],
      })
      .forEach(print);
    expect(lines).toEqual([
      '▸ cart.spec.ts › pays',
      '  pays › toHaveText',
      '  pays › ✗ toHaveText 0.5s',
      '      Error: wrong total',
      '      at tests/cart.spec.ts:22',
      '✗ cart.spec.ts › pays 1.2s',
    ]);
  });

  it('prints the location and snippet of an error with no message', () => {
    const lines: string[] = [];
    const print = createLinePrinter((line) => lines.push(line), '/repo');
    print({
      type: 'testBegin',
      testId: 'a',
      title: ['pays'],
      file: 'cart.spec.ts',
      worker: 'm/0',
      retry: 0,
    });
    print({
      type: 'testEnd',
      testId: 'a',
      status: 'failed',
      durationMs: 100,
      retry: 0,
      errorDetail: {
        location: { file: 'tests/cart.spec.ts', line: 22 },
        snippet: '> 22 |   expect(total).toBe(2);',
      },
    });
    expect(lines).toEqual([
      '▸ cart.spec.ts › pays',
      '✗ cart.spec.ts › pays 0.1s',
      '      at tests/cart.spec.ts:22',
      '      > 22 |   expect(total).toBe(2);',
    ]);
  });
});
