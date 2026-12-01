import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getClient } from '../../../http/client';
import { OAuthEndpointError, OAuthLoginError } from '../../auth/oauth';
import type { TerminalRunEvent } from '../events';
import { runEndStatus, watchRun, type WithApiKey } from '../index';
import type { TestRecord } from '../records';
import {
  readRunStream,
  RunStreamUnavailable,
  RunStreamRefused,
  RunStreamUnreachable,
  type RunStreamEvent,
} from '../stream';
import { HttpError } from '../../../http/send';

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

  it('reconnects when the server closes the stream, and reports nothing twice', async () => {
    streams(
      [
        {
          event: 'snapshot',
          data: { ...running, records: [record('a', true)] },
        },
      ],
      new Error('socket hang up'),
      [
        {
          event: 'snapshot',
          data: { ...running, records: [record('a', true), record('b', true)] },
        },
        {
          event: 'runEnd',
          data: { status: 'FAILED', completionState: 'CANCELED' },
        },
      ]
    );
    const events: TerminalRunEvent[] = [];
    await watchRun(getKey, 'run1', (e) => events.push(e), noSleep);
    expect(readRunStream).toHaveBeenCalledTimes(3);
    expect(events.filter((e) => e.type === 'testEnd')).toHaveLength(2);
    expect(events[events.length - 1]).toEqual({
      type: 'runEnd',
      status: 'cancelled',
    });
  });

  it('says on stderr once that the stream was lost, and when it is back', async () => {
    const stderr: string[] = [];
    const error = vi
      .spyOn(console, 'error')
      .mockImplementation((...args) => stderr.push(args.join(' ')));
    try {
      streams(new Error('socket hang up'), new Error('ECONNRESET'), [
        {
          event: 'runEnd',
          data: { status: 'PASSED', completionState: 'COMPLETE' },
        },
      ]);
      await watchRun(getKey, 'run1', () => {}, noSleep);
    } finally {
      error.mockRestore();
    }
    expect(stderr.map((line) => line.replace(/\u001b\[\d+m/g, ''))).toEqual([
      ' WARNING  Lost the run stream (socket hang up), reconnecting…',
      'Reconnected to the run stream',
    ]);
  });

  it('asks for the API key again before each connection', async () => {
    streams(new Error('socket hang up'), [
      {
        event: 'runEnd',
        data: { status: 'PASSED', completionState: 'COMPLETE' },
      },
    ]);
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

  it('gives up after failed connections in a row', async () => {
    vi.mocked(readRunStream).mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(watchRun(getKey, 'run1', () => {}, noSleep)).rejects.toThrow(
      'ECONNREFUSED'
    );
    expect(readRunStream).toHaveBeenCalledTimes(5);
  });

  it('backs off and gives up when 2xx streams close with no events', async () => {
    streams([], [], [], [], []);
    const sleep = vi.fn((_ms: number) => Promise.resolve());
    await expect(watchRun(getKey, 'run1', () => {}, sleep)).rejects.toThrow(
      'The run stream closed with no events'
    );
    expect(readRunStream).toHaveBeenCalledTimes(5);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([
      2_000, 4_000, 8_000, 15_000,
    ]);
  });

  it('does not retry a refused login', async () => {
    streams([{ event: 'snapshot', data: { ...running, records: [] } }]);
    const keys = [
      () => Promise.resolve('key'),
      () => Promise.resolve('key'),
      () => Promise.reject(new OAuthLoginError('The login was revoked')),
    ];
    await expect(
      watchRun(
        keyed(() => keys.shift()!()),
        'run1',
        () => {},
        noSleep
      )
    ).rejects.toThrow('The login was revoked');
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

  it('retries when the API key cannot be read for another reason', async () => {
    streams([
      {
        event: 'runEnd',
        data: { status: 'PASSED', completionState: 'COMPLETE' },
      },
    ]);
    const keys = [
      () => Promise.resolve('key'),
      () => Promise.reject(new Error('getaddrinfo ENOTFOUND')),
      () => Promise.resolve('key'),
    ];
    const events: TerminalRunEvent[] = [];
    await watchRun(
      keyed(() => keys.shift()!()),
      'run1',
      (e) => events.push(e),
      noSleep
    );
    expect(events[events.length - 1]).toEqual({
      type: 'runEnd',
      status: 'passed',
    });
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

  it('gives up when streams close soon after their snapshot', async () => {
    const snapshot: RunStreamEvent = {
      event: 'snapshot',
      data: { ...running, records: [] },
    };
    streams([snapshot], [snapshot], [snapshot], [snapshot], [snapshot]);
    await expect(watchRun(getKey, 'run1', () => {}, noSleep)).rejects.toThrow(
      'The run stream closed before the run ended'
    );
    expect(readRunStream).toHaveBeenCalledTimes(5);
  });

  it('waits a second before it reconnects to a stream the server closed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const longStream = async (onEvent: (e: RunStreamEvent) => void) => {
        onEvent({ event: 'snapshot', data: { ...running, records: [] } });
        vi.setSystemTime(Date.now() + 240_000);
      };
      vi.mocked(readRunStream).mockImplementation(
        async (_key, _run, onEvent) => {
          if (vi.mocked(readRunStream).mock.calls.length > 6) {
            onEvent({
              event: 'runEnd',
              data: { status: 'PASSED', completionState: 'COMPLETE' },
            });
            return;
          }
          await longStream(onEvent);
        }
      );
      const sleep = vi.fn((_ms: number) => Promise.resolve());
      await watchRun(getKey, 'run1', () => {}, sleep);
      expect(readRunStream).toHaveBeenCalledTimes(7);
      expect(sleep.mock.calls.map(([ms]) => ms)).toEqual(Array(6).fill(1_000));
    } finally {
      vi.useRealTimers();
    }
  });

  describe('when no request gets an answer', () => {
    // `sleep` moves the clock instead of waiting.
    const clockSleep = vi.fn(async (ms: number) => {
      vi.setSystemTime(Date.now() + ms);
    });
    const unreachable = new RunStreamUnreachable(
      'Could not reach the run stream: getaddrinfo ENOTFOUND api.example.test'
    );

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      clockSleep.mockClear();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('keeps trying for 5 minutes, 15 seconds apart at most', async () => {
      vi.mocked(readRunStream).mockRejectedValue(unreachable);
      const start = Date.now();
      await expect(
        watchRun(getKey, 'run1', () => {}, clockSleep)
      ).rejects.toThrow(unreachable.message);
      const delays = clockSleep.mock.calls.map(([ms]) => ms);
      expect(delays.slice(0, 4)).toEqual([2_000, 4_000, 8_000, 15_000]);
      expect(Math.max(...delays)).toBe(15_000);
      expect(Date.now() - start).toBeGreaterThanOrEqual(5 * 60_000);
      expect(Date.now() - start).toBeLessThan(5 * 60_000 + 15_000);
    });

    it('keeps trying for 5 minutes while the server has too many streams', async () => {
      vi.mocked(readRunStream).mockRejectedValue(
        new RunStreamUnavailable(
          'Currents answered 429 to the run stream',
          undefined
        )
      );
      const start = Date.now();
      await expect(
        watchRun(getKey, 'run1', () => {}, clockSleep)
      ).rejects.toThrow('429');
      expect(vi.mocked(readRunStream).mock.calls.length).toBeGreaterThan(5);
      expect(Date.now() - start).toBeGreaterThanOrEqual(5 * 60_000);
    });

    it('outlasts a deploy that answers 503 for a minute', async () => {
      streams(
        ...Array(8).fill(
          new RunStreamUnavailable(
            'Currents answered 503 to the run stream',
            undefined
          )
        ),
        [
          {
            event: 'runEnd',
            data: { status: 'PASSED', completionState: 'COMPLETE' },
          },
        ]
      );
      expect(await watchRun(getKey, 'run1', () => {}, clockSleep)).toBe(
        'passed'
      );
      expect(readRunStream).toHaveBeenCalledTimes(9);
    });

    it('waits as long as Retry-After asks, up to a minute', async () => {
      streams(
        new RunStreamUnavailable('429', 30_000),
        new RunStreamUnavailable('429', 3_600_000),
        [
          {
            event: 'runEnd',
            data: { status: 'PASSED', completionState: 'COMPLETE' },
          },
        ]
      );
      await watchRun(getKey, 'run1', () => {}, clockSleep);
      expect(clockSleep.mock.calls.map(([ms]) => ms)).toEqual([30_000, 60_000]);
    });

    it('gives an outage after an answered failure its own 5 minutes', async () => {
      const outage = (minutes: number) =>
        Array(Math.ceil((minutes * 60_000) / 15_000)).fill(unreachable);
      streams(
        ...outage(4),
        new Error('Currents answered 500 to the run stream'),
        ...outage(4),
        [
          {
            event: 'runEnd',
            data: { status: 'PASSED', completionState: 'COMPLETE' },
          },
        ]
      );
      expect(await watchRun(getKey, 'run1', () => {}, clockSleep)).toBe(
        'passed'
      );
    });

    it('goes on when the network comes back', async () => {
      streams(...Array(10).fill(unreachable), [
        {
          event: 'runEnd',
          data: { status: 'PASSED', completionState: 'COMPLETE' },
        },
      ]);
      const events: TerminalRunEvent[] = [];
      await watchRun(getKey, 'run1', (e) => events.push(e), clockSleep);
      expect(readRunStream).toHaveBeenCalledTimes(11);
      expect(events[events.length - 1]).toEqual({
        type: 'runEnd',
        status: 'passed',
      });
    });

    it('keeps trying when a token refresh gets no answer', async () => {
      streams([
        {
          event: 'runEnd',
          data: { status: 'PASSED', completionState: 'COMPLETE' },
        },
      ]);
      const noAnswer = new HttpError('getaddrinfo ENOTFOUND', 'ENOTFOUND', {
        method: 'get',
        url: 'https://api.example.test/.well-known/oauth-authorization-server',
      });
      let calls = 0;
      const getApiKey = () =>
        ++calls === 1 || calls > 8
          ? Promise.resolve('key')
          : Promise.reject(noAnswer);
      await watchRun(keyed(getApiKey), 'run1', () => {}, clockSleep);
      expect(calls).toBe(9);
    });

    it.each([
      [
        'no answer to the token request',
        new OAuthEndpointError(
          '/api/auth/oauth2/token failed: ETIMEDOUT',
          undefined,
          'ETIMEDOUT'
        ),
      ],
      [
        'a 502 to the token request',
        new OAuthEndpointError(
          '/api/auth/oauth2/token answered HTTP 502',
          502,
          'ERR_BAD_RESPONSE'
        ),
      ],
      [
        'a 429 to the token request',
        new OAuthEndpointError(
          '/api/auth/oauth2/token answered HTTP 429',
          429,
          'ERR_BAD_REQUEST'
        ),
      ],
      [
        'a 503 to discovery',
        new HttpError(
          'Request failed with status code 503',
          'ERR_BAD_RESPONSE',
          {
            method: 'get',
            url: 'https://api.example.test/.well-known/oauth-authorization-server',
          },
          {
            status: 503,
            statusText: 'Service Unavailable',
            headers: {},
            data: {},
          }
        ),
      ],
    ])(
      'keeps trying when a token refresh fails with %s',
      async (_name, error) => {
        streams([
          {
            event: 'runEnd',
            data: { status: 'PASSED', completionState: 'COMPLETE' },
          },
        ]);
        let calls = 0;
        const getApiKey = () =>
          ++calls === 1 || calls > 8
            ? Promise.resolve('key')
            : Promise.reject(error);
        await watchRun(keyed(getApiKey), 'run1', () => {}, clockSleep);
        expect(calls).toBe(9);
      }
    );
  });

  it.each([
    [
      'a 400 to the token request',
      new OAuthEndpointError(
        '/api/auth/oauth2/token answered HTTP 400: invalid_request',
        400,
        'ERR_BAD_REQUEST'
      ),
    ],
    [
      'a 404 to discovery',
      new HttpError(
        'Request failed with status code 404',
        'ERR_BAD_REQUEST',
        {
          method: 'get',
          url: 'https://api.example.test/.well-known/oauth-authorization-server',
        },
        { status: 404, statusText: 'Not Found', headers: {}, data: {} }
      ),
    ],
  ])('counts %s toward the failed connections', async (_name, refused) => {
    let calls = 0;
    const getApiKey = () =>
      ++calls === 1 ? Promise.resolve('key') : Promise.reject(refused);
    await expect(
      watchRun(keyed(getApiKey), 'run1', () => {}, noSleep)
    ).rejects.toBe(refused);
    expect(calls).toBe(6);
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
