import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getClient } from '../../../http/client';
import type { TerminalRunEvent } from '../events';
import { runEndStatus, watchRun, type WithApiKey } from '../index';
import type { TestRecord } from '../records';
import {
  readRunStream,
  RunStreamRefused,
  type RunStreamEvent,
} from '../stream';

vi.mock('../stream', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../stream')>()),
  readRunStream: vi.fn(),
}));
vi.mock('../../../http/client', () => ({
  ClientType: { REST_API: 'restApi' },
  getClient: vi.fn(),
}));

const restRun = {
  data: {
    data: {
      createdAt: '2026-11-25T00:00:00.000Z',
      groups: [{ tests: { total: 2 } }, { tests: { total: 1 } }],
    },
  },
};

const record = (recordId: string, done: boolean): TestRecord => ({
  recordId,
  machineId: 'm',
  project: null,
  spec: 'a.spec.ts',
  title: [recordId],
  done,
  flaky: false,
  attempts: [
    { attempt: 0, parallelIndex: 0, status: 'passed', duration: 1, done },
  ],
});

const running = { status: 'RUNNING', completionState: 'IN_PROGRESS' };

/** Each call of `readRunStream` sends the next list of events, then closes. */
const streams = (...connections: (RunStreamEvent[] | Error)[]) =>
  vi.mocked(readRunStream).mockImplementation(async (_key, _run, onEvent) => {
    const next = connections.shift();
    if (!next) throw new Error('no more connections');
    if (next instanceof Error) throw next;
    next.forEach(onEvent);
  });

const request = vi.fn();
const noSleep = () => Promise.resolve();
const keyed =
  (getApiKey: () => Promise<string>): WithApiKey =>
  (request) =>
    getApiKey().then(request);
const getKey = keyed(() => Promise.resolve('key'));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getClient).mockReturnValue({ request } as any);
  request.mockResolvedValue(restRun);
});

describe('watchRun', () => {
  it('reports the records of a run and ends with its status', async () => {
    streams([
      {
        event: 'snapshot',
        data: { ...running, records: [record('a', false)] },
      },
      { event: 'records', data: { records: [record('a', true)] } },
      {
        event: 'runEnd',
        data: { status: 'FAILED', completionState: 'COMPLETE' },
      },
    ]);
    const events: TerminalRunEvent[] = [];
    expect(await watchRun(getKey, 'run1', (e) => events.push(e), noSleep)).toBe(
      'failed'
    );
    expect(events.map((e) => e.type)).toEqual([
      'runBegin',
      'testBegin',
      'testEnd',
      'runEnd',
    ]);
    expect(events[0]).toMatchObject({ totalTests: 3 });
    expect(events[3]).toEqual({ type: 'runEnd', status: 'failed' });
    expect(request.mock.calls[0][0]).toMatchObject({
      url: 'v1/runs/run1',
      params: { include_specs: false },
    });
    expect(vi.mocked(readRunStream).mock.calls[0].slice(0, 2)).toEqual([
      'key',
      'run1',
    ]);
  });

  describe('with streams the server closes after 4 minutes', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    /** Each call of `readRunStream` sends the next list of events over 4 minutes. */
    const longStreams = (...connections: RunStreamEvent[][]) =>
      vi
        .mocked(readRunStream)
        .mockImplementation(async (_key, _run, onEvent) => {
          (connections.shift() ?? []).forEach(onEvent);
          vi.setSystemTime(Date.now() + 240_000);
        });

    it('reconnects a second later, and reports nothing twice', async () => {
      longStreams(
        [
          {
            event: 'snapshot',
            data: { ...running, records: [record('a', true)] },
          },
        ],
        [
          {
            event: 'snapshot',
            data: {
              ...running,
              records: [record('a', true), record('b', true)],
            },
          },
          {
            event: 'runEnd',
            data: { status: 'FAILED', completionState: 'CANCELED' },
          },
        ]
      );
      const sleep = vi.fn((_ms: number) => Promise.resolve());
      const events: TerminalRunEvent[] = [];
      await watchRun(getKey, 'run1', (e) => events.push(e), sleep);
      expect(readRunStream).toHaveBeenCalledTimes(2);
      expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([1_000]);
      expect(events.filter((e) => e.type === 'testEnd')).toHaveLength(2);
      expect(events[events.length - 1]).toEqual({
        type: 'runEnd',
        status: 'cancelled',
      });
    });

    it('asks for the API key again before each connection', async () => {
      longStreams(
        [{ event: 'snapshot', data: { ...running, records: [] } }],
        [
          {
            event: 'runEnd',
            data: { status: 'PASSED', completionState: 'COMPLETE' },
          },
        ]
      );
      const keys = ['key-1', 'key-2', 'key-3'];
      await watchRun(
        keyed(() => Promise.resolve(keys.shift()!)),
        'run1',
        () => {},
        noSleep
      );
      expect(request.mock.calls[0][0].headers).toEqual({
        Authorization: 'Bearer key-1',
      });
      expect(vi.mocked(readRunStream).mock.calls.map((c) => c[0])).toEqual([
        'key-2',
        'key-3',
      ]);
    });
  });

  it('ends with the error of a failed connection', async () => {
    vi.mocked(readRunStream).mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(watchRun(getKey, 'run1', () => {}, noSleep)).rejects.toThrow(
      'ECONNREFUSED'
    );
    expect(readRunStream).toHaveBeenCalledTimes(1);
  });

  it('ends when a stream closes with no events', async () => {
    streams([]);
    await expect(watchRun(getKey, 'run1', () => {}, noSleep)).rejects.toThrow(
      'The run stream closed with no events'
    );
    expect(readRunStream).toHaveBeenCalledTimes(1);
  });

  it('ends when a stream closes soon after its snapshot', async () => {
    streams([{ event: 'snapshot', data: { ...running, records: [] } }]);
    await expect(watchRun(getKey, 'run1', () => {}, noSleep)).rejects.toThrow(
      'The run stream closed before the run ended'
    );
    expect(readRunStream).toHaveBeenCalledTimes(1);
  });

  it('stops at once when the API key cannot be read before the watch starts', async () => {
    const getApiKey = vi.fn(() =>
      Promise.reject(new Error('CURRENTS_REST_API_URL is required'))
    );
    await expect(
      watchRun(keyed(getApiKey), 'run1', () => {}, noSleep)
    ).rejects.toThrow('CURRENTS_REST_API_URL is required');
    expect(getApiKey).toHaveBeenCalledTimes(1);
    expect(request).not.toHaveBeenCalled();
    expect(readRunStream).not.toHaveBeenCalled();
  });

  it('ends a run that has no stored status without a status', async () => {
    streams([
      {
        event: 'snapshot',
        data: { status: null, completionState: null, records: [] },
      },
      { event: 'runEnd', data: { status: null, completionState: null } },
    ]);
    const events: TerminalRunEvent[] = [];
    await watchRun(getKey, 'run1', (e) => events.push(e), noSleep);
    expect(readRunStream).toHaveBeenCalledTimes(1);
    expect(events[events.length - 1]).toEqual({ type: 'runEnd' });
  });

  it('refuses a Cypress run before it opens the stream', async () => {
    request.mockResolvedValue({
      data: {
        data: {
          ...restRun.data.data,
          meta: { framework: { type: 'cypress', version: '13.0.0' } },
        },
      },
    });
    const events: TerminalRunEvent[] = [];
    await expect(
      watchRun(getKey, 'run1', (e) => events.push(e), noSleep)
    ).rejects.toThrow(
      'currents watch shows Playwright runs and runs from `currents run upload`, and this is a Cypress run'
    );
    expect(events).toEqual([]);
    expect(readRunStream).not.toHaveBeenCalled();
  });

  it('stops right away when the server refuses the stream', async () => {
    vi.mocked(readRunStream).mockRejectedValue(
      new RunStreamRefused('Currents answered 404 to the run stream', 404)
    );
    await expect(watchRun(getKey, 'run1', () => {}, noSleep)).rejects.toThrow(
      '404'
    );
    expect(readRunStream).toHaveBeenCalledTimes(1);
  });
});

describe('runEndStatus', () => {
  it.each([
    ['COMPLETE', 'PASSED', 'passed'],
    ['COMPLETE', 'FAILED', 'failed'],
    ['CANCELED', 'FAILED', 'cancelled'],
    ['TIMEOUT', 'RUNNING', 'timedOut'],
    [null, null, undefined],
  ])('%s %s', (completionState, status, expected) => {
    expect(runEndStatus({ completionState, status })).toBe(expected);
  });
});
