import http from 'http';
import type { AddressInfo } from 'net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  eventReader,
  readRunStream,
  RunStreamUnavailable,
  RunStreamRefused,
  RunStreamUnreachable,
  type RunStreamEvent,
} from '../stream';

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  baseUrl: 'https://api.example.test',
}));
vi.mock('undici', async (importOriginal) => ({
  ...(await importOriginal<typeof import('undici')>()),
  fetch: mocks.fetch,
}));
vi.mock('../../../http/httpConfig', () => ({
  requireRestAPIBaseUrl: () => mocks.baseUrl,
}));

const body = (...chunks: string[]) =>
  (async function* () {
    for (const chunk of chunks) yield new TextEncoder().encode(chunk);
  })();

const eventStream = new Headers({ 'content-type': 'text/event-stream' });

// A function that `beforeEach` returns runs after the test, so this returns nothing.
beforeEach(() => {
  mocks.fetch.mockReset();
});

describe('readRunStream', () => {
  it('parses events split across chunks and skips heartbeats', async () => {
    mocks.fetch.mockResolvedValue({
      ok: true,
      status: 200,
      headers: eventStream,
      body: body(
        'event: snapshot\ndata: {"status":"RUNNING","completionState":"IN_PRO',
        'GRESS","records":[]}\n\n: heartbeat\n\n',
        'event: runEnd\ndata: {"status":"PASSED","completionState":"COMPLETE"}\n\n'
      ),
    });
    const events: RunStreamEvent[] = [];
    await readRunStream('key', 'run/1', (e) => events.push(e));
    expect(events).toEqual([
      {
        event: 'snapshot',
        data: {
          status: 'RUNNING',
          completionState: 'IN_PROGRESS',
          records: [],
        },
      },
      {
        event: 'runEnd',
        data: { status: 'PASSED', completionState: 'COMPLETE' },
      },
    ]);
    const [url, init] = mocks.fetch.mock.calls[0];
    expect(String(url)).toBe('https://api.example.test/stream/runs/run%2F1');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer key' });
    expect(init.redirect).toBe('manual');
  });

  it('reads a large snapshot that arrives in many chunks', async () => {
    const records = Array.from({ length: 5_000 }, (_, i) => ({
      recordId: `r${i}`,
      title: ['a test with a long enough title', `${i}`],
      attempts: [{ attempt: 0, status: 'passed', duration: i, done: true }],
    }));
    const text = [
      `event: snapshot\ndata: ${JSON.stringify({ status: 'RUNNING', completionState: 'IN_PROGRESS', records })}\n\n`,
      ': heartbeat\n\n',
      'event: runEnd\ndata: {"status":"PASSED","completionState":"COMPLETE"}\n\n',
    ].join('');
    const chunks: string[] = [];
    for (let i = 0; i < text.length; i += 1_000) {
      chunks.push(text.slice(i, i + 1_000));
    }
    mocks.fetch.mockResolvedValue({
      ok: true,
      status: 200,
      headers: eventStream,
      body: body(...chunks),
    });
    const events: RunStreamEvent[] = [];
    await readRunStream('key', 'run1', (e) => events.push(e));
    expect(events.map((e) => e.event)).toEqual(['snapshot', 'runEnd']);
    expect(events[0].event === 'snapshot' && events[0].data.records).toEqual(
      records
    );
  });

  it.each([
    ['30', 30_000],
    [null, undefined],
  ])(
    'answers 429 with Retry-After %o as unavailable',
    async (retryAfter, ms) => {
      mocks.fetch.mockResolvedValue({
        ok: false,
        status: 429,
        headers: new Headers(retryAfter ? { 'retry-after': retryAfter } : {}),
        body: null,
        text: async () =>
          '{"error":"Too many open run streams. Close a stream or try again later."}',
      });
      const error = await readRunStream('key', 'run1', () => {}).catch(
        (e) => e
      );
      expect(error).toBeInstanceOf(RunStreamUnavailable);
      expect(error.retryAfterMs).toBe(ms);
    }
  );

  it.each([
    [404, RunStreamRefused],
    [401, RunStreamRefused],
    [302, RunStreamRefused],
    [429, RunStreamUnavailable],
    [502, RunStreamUnavailable],
    [503, RunStreamUnavailable],
    [504, RunStreamUnavailable],
    [500, Error],
  ])('answers %d with %o', async (status, type) => {
    mocks.fetch.mockResolvedValue({
      ok: false,
      status,
      headers: new Headers(),
      body: null,
      text: async () => '{"message":"no"}',
    });
    const error = await readRunStream('key', 'run1', () => {}).catch((e) => e);
    expect(error).toBeInstanceOf(type);
    expect(error.constructor).toBe(type);
  });
});

describe('eventReader', () => {
  const text = 'event: a\ndata: 1\n\n: heartbeat\n\n\nevent: b\ndata: 2\n\n';
  const expected = ['event: a\ndata: 1', ': heartbeat', '\nevent: b\ndata: 2'];

  it.each([1, 2, 3, 5, 8, text.length])(
    'finds the same blocks in chunks of %d characters',
    (size) => {
      const blocks: string[] = [];
      const read = eventReader((block) => blocks.push(block));
      for (let i = 0; i < text.length; i += size) {
        read(text.slice(i, i + size));
      }
      read('');
      expect(blocks).toEqual(expected);
    }
  );

  it('keeps an unfinished block until its end arrives', () => {
    const blocks: string[] = [];
    const read = eventReader((block) => blocks.push(block));
    read('event: a\ndata: 1\n');
    expect(blocks).toEqual([]);
    read('\n');
    expect(blocks).toEqual(['event: a\ndata: 1']);
  });
});

describe('readRunStream without a connection', () => {
  const fetchFailed = (cause: object) =>
    Object.assign(new TypeError('fetch failed'), { cause });

  it.each([
    [
      { message: 'getaddrinfo ENOTFOUND api.example.test', code: 'ENOTFOUND' },
      'getaddrinfo ENOTFOUND api.example.test',
    ],
    [{ message: '', code: 'ECONNREFUSED' }, 'ECONNREFUSED'],
  ])('names the reason of %o', async (cause, reason) => {
    mocks.fetch.mockRejectedValue(fetchFailed(cause));
    const error = await readRunStream('key', 'run1', () => {}).catch((e) => e);
    expect(error).toBeInstanceOf(RunStreamUnreachable);
    expect(error.message).toBe(`Could not reach the run stream: ${reason}`);
  });
});

describe('readRunStream against a server', () => {
  let server: http.Server;
  let handler: http.RequestListener;

  beforeEach(async () => {
    const undici = await vi.importActual<typeof import('undici')>('undici');
    mocks.fetch.mockImplementation(undici.fetch);
    server = http.createServer((req, res) => handler(req, res));
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve)
    );
    mocks.baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  const startStream = (res: http.ServerResponse) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(
      'event: snapshot\ndata: {"status":"RUNNING","completionState":"IN_PROGRESS","records":[]}\n\n'
    );
  };

  it('leaves out a user and password in the REST API URL', async () => {
    const authorization: (string | undefined)[] = [];
    handler = (req, res) => {
      authorization.push(req.headers.authorization);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(
        'event: runEnd\ndata: {"status":"PASSED","completionState":"COMPLETE"}\n\n'
      );
    };
    mocks.baseUrl = mocks.baseUrl.replace('://', '://user:secret@');
    const events: RunStreamEvent[] = [];
    await readRunStream('key', 'run1', (e) => events.push(e));
    expect(events.map((e) => e.event)).toEqual(['runEnd']);
    expect(authorization).toEqual(['Bearer key']);
  });

  it('fails when the server sends nothing for the idle timeout', async () => {
    handler = (_req, res) => startStream(res);
    const events: RunStreamEvent[] = [];
    await expect(
      readRunStream('key', 'run1', (e) => events.push(e), 300)
    ).rejects.toThrow('The run stream sent nothing for 0.3 seconds');
    expect(events.map((e) => e.event)).toEqual(['snapshot']);
  });

  it('fails when the server does not answer within the idle timeout', async () => {
    handler = () => {};
    const error = await readRunStream('key', 'run1', () => {}, 300).catch(
      (e) => e
    );
    expect(error).toBeInstanceOf(RunStreamUnreachable);
    expect(error.message).toBe('The run stream sent nothing for 0.3 seconds');
  });

  it('keeps a stream open while heartbeats arrive', async () => {
    handler = (_req, res) => {
      startStream(res);
      const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 50);
      setTimeout(() => {
        clearInterval(heartbeat);
        res.end(
          'event: runEnd\ndata: {"status":"PASSED","completionState":"COMPLETE"}\n\n'
        );
      }, 1_000);
    };
    const events: RunStreamEvent[] = [];
    await readRunStream('key', 'run1', (e) => events.push(e), 300);
    expect(events.map((e) => e.event)).toEqual(['snapshot', 'runEnd']);
  });

  it('names the reason when the connection closes during the stream', async () => {
    handler = (_req, res) => {
      startStream(res);
      setTimeout(() => res.socket?.destroy(), 50);
    };
    const events: RunStreamEvent[] = [];
    await expect(
      readRunStream('key', 'run1', (e) => events.push(e))
    ).rejects.toThrow('The run stream failed: other side closed');
    expect(events.map((e) => e.event)).toEqual(['snapshot']);
  });

  it('refuses a 2xx answer that is not an event stream', async () => {
    handler = (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html>app</html>');
    };
    const error = await readRunStream('key', 'run1', () => {}).catch((e) => e);
    expect(error).toBeInstanceOf(RunStreamRefused);
    expect(error.message).toBe(
      `${mocks.baseUrl} answered the run stream with text/html, not an event stream. Check CURRENTS_REST_API_URL.`
    );
  });

  it('refuses a redirect instead of sending the key to its address', async () => {
    const requests: string[] = [];
    handler = (req, res) => {
      requests.push(req.url ?? '');
      res.writeHead(301, { Location: 'https://elsewhere.example.test/' });
      res.end();
    };
    const error = await readRunStream('key', 'run1', () => {}).catch((e) => e);
    expect(error).toBeInstanceOf(RunStreamRefused);
    expect(error.message).toBe(
      'Currents answered 301 to the run stream, redirecting to https://elsewhere.example.test/'
    );
    expect(requests).toEqual(['/stream/runs/run1']);
  });

  it('prints an error page without escape sequences, shortened', async () => {
    handler = (_req, res) => {
      res.writeHead(400);
      res.end(`\u001b]52;c;aGVsbG8=\u0007\u001b[31mbad${'x'.repeat(600)}`);
    };
    const error = await readRunStream('key', 'run1', () => {}).catch((e) => e);
    expect(error.message).toBe(
      `Currents answered 400 to the run stream: bad${'x'.repeat(497)}…`
    );
  });
});
