import { debug as _debug } from '@debug';
import { fetch } from 'undici';
import { getAuthHeaders } from '../../api/auth';
import { requireRestAPIBaseUrl } from '../../http/httpConfig';
import { getDispatcher } from '../../http/proxy';
import { parseRetryAfterMs } from '../../http/httpRetry';
import { terminalText } from '../../lib/printable';
import type { TestRecord } from './records';

const debug = _debug.extend('watch');

/**
 * The server sends a heartbeat every 15 seconds (`HEARTBEAT_INTERVAL_MS` in
 * the API's `runStream.route.ts`). A connection that sends nothing for three
 * of them was dropped without being closed, for example when the laptop slept
 * or changed networks.
 */
export const STREAM_IDLE_TIMEOUT_MS = 45_000;

/** The part of an error page that is printed. */
const MAX_ERROR_BODY_CHARS = 500;

export type StreamRun = {
  status: string | null;
  completionState: string | null;
};

/** The events of `GET /stream/runs/:runId`, in the API's `runStream.route.ts`. */
export type RunStreamEvent =
  | { event: 'snapshot'; data: StreamRun & { records: TestRecord[] } }
  | { event: 'records'; data: { records: TestRecord[] } }
  | { event: 'runEnd'; data: StreamRun };

/** A response that retrying the same request will not change. */
export class RunStreamRefused extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

/** The request got no answer: the network or the server is not reachable. */
export class RunStreamUnreachable extends Error {}

/**
 * The server cannot take the stream now. 429: it has as many open streams as
 * it allows (`MAX_STREAMS` and `MAX_STREAMS_PER_ORG` in the API's
 * `runStream.route.ts`), which clears as streams close, within the 4 minutes a
 * stream stays open. 502, 503 and 504: the API is being deployed or restarted.
 */
export class RunStreamUnavailable extends Error {
  constructor(
    message: string,
    readonly retryAfterMs: number | undefined
  ) {
    super(message);
  }
}

/**
 * Opens the event stream of a run and passes each event to `onEvent`.
 * Resolves when the server closes the stream: after `runEnd`, or when the
 * stream reaches its time limit and the client is expected to reconnect.
 * Rejects when the server sends nothing for `idleTimeoutMs`.
 */
export async function readRunStream(
  apiKey: string,
  runId: string,
  onEvent: (event: RunStreamEvent) => void,
  idleTimeoutMs = STREAM_IDLE_TIMEOUT_MS
) {
  const base = requireRestAPIBaseUrl();
  const url = new URL(
    `stream/runs/${encodeURIComponent(runId)}`,
    base.endsWith('/') ? base : `${base}/`
  );
  // fetch refuses a URL with a user and password, and puts the whole URL in
  // its error. The REST client does not send them either.
  url.username = '';
  url.password = '';

  // The dispatcher has no connect, header or body timeouts.
  const controller = new AbortController();
  let idleTimer: NodeJS.Timeout | undefined;
  const restartIdleTimer = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(
      () =>
        controller.abort(
          new Error(
            `The run stream sent nothing for ${idleTimeoutMs / 1000} seconds`
          )
        ),
      idleTimeoutMs
    );
  };

  restartIdleTimer();
  try {
    const res = await fetch(url, {
      headers: { Accept: 'text/event-stream', ...getAuthHeaders({ apiKey }) },
      dispatcher: getDispatcher(url.toString()),
      // The request carries the key: a redirect is refused, not followed.
      redirect: 'manual',
      signal: controller.signal,
    }).catch((e) => {
      throw new RunStreamUnreachable(
        e === controller.signal.reason
          ? (e as Error).message
          : `Could not reach the run stream: ${failureReason(e)}`
      );
    });
    if (!res.ok || !res.body) {
      const message = errorBody(await res.text().catch(() => ''));
      const location = res.headers.get('location');
      const error = `Currents answered ${res.status} to the run stream${location ? `, redirecting to ${terminalText(location)}` : ''}${message ? `: ${message}` : ''}`;
      if ([429, 502, 503, 504].includes(res.status)) {
        throw new RunStreamUnavailable(
          error,
          parseRetryAfterMs(res.headers.get('retry-after') ?? undefined)
        );
      }
      // Another 5xx can be a passing failure.
      throw res.status >= 500
        ? new Error(error)
        : new RunStreamRefused(error, res.status);
    }
    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.toLowerCase().startsWith('text/event-stream')) {
      await res.body.cancel().catch(() => {});
      throw new RunStreamRefused(
        `${url.origin} answered the run stream with ${terminalText(contentType) || 'no content type'}, not an event stream. Check CURRENTS_REST_API_URL.`,
        res.status
      );
    }

    const readText = eventReader((block) => {
      const event = parseEvent(block);
      if (event) onEvent(event);
    });
    const decoder = new TextDecoder();
    try {
      for await (const chunk of res.body) {
        restartIdleTimer();
        readText(decoder.decode(chunk, { stream: true }));
      }
    } catch (e) {
      if (e instanceof TypeError && 'cause' in e) {
        throw new Error(`The run stream failed: ${failureReason(e)}`);
      }
      throw e;
    }
  } finally {
    clearTimeout(idleTimer);
  }
}

/**
 * undici fails with "fetch failed" or "terminated", and keeps the reason, such
 * as `getaddrinfo ENOTFOUND api.currents.dev`, in `cause`. The cause of a
 * refused connection to a host with two addresses has no message, only a code.
 */
function failureReason(e: unknown) {
  const cause = (e as { cause?: { message?: string; code?: string } }).cause;
  return cause?.message || cause?.code || (e as Error).message;
}

function errorBody(text: string) {
  const body = terminalText(text).trim();
  return body.length > MAX_ERROR_BODY_CHARS
    ? `${body.slice(0, MAX_ERROR_BODY_CHARS)}…`
    : body;
}

/**
 * Returns a function that takes the text of the stream as it arrives and
 * passes each block between blank lines to `onBlock`. The text of a block is
 * kept in parts until its end arrives: a snapshot of a large run is several
 * megabytes, and searching or copying all of it again for each chunk takes
 * time that grows with the square of its size.
 */
export function eventReader(onBlock: (block: string) => void) {
  const parts: string[] = [];
  let endsWithNewline = false;
  return (text: string) => {
    let start = 0;
    // The blank line between two blocks can be split between two chunks.
    if (endsWithNewline && text.startsWith('\n')) {
      onBlock(parts.join('').slice(0, -1));
      parts.length = 0;
      start = 1;
    }
    let end: number;
    while ((end = text.indexOf('\n\n', start)) >= 0) {
      parts.push(text.slice(start, end));
      onBlock(parts.join(''));
      parts.length = 0;
      start = end + 2;
    }
    if (start < text.length) {
      parts.push(text.slice(start));
      endsWithNewline = text.endsWith('\n');
    } else if (text.length) {
      endsWithNewline = false;
    }
  };
}

/**
 * One server-sent event. Comment lines, such as the server's heartbeat, have
 * no event and are skipped.
 */
function parseEvent(block: string): RunStreamEvent | undefined {
  let name: string | undefined;
  const data: string[] = [];
  for (const line of block.split('\n')) {
    if (line.startsWith('event:')) name = line.slice(6).trim();
    else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
  }
  if (!name || data.length === 0) return undefined;
  debug('Run stream event: %s', name);
  return { event: name, data: JSON.parse(data.join('\n')) } as RunStreamEvent;
}
