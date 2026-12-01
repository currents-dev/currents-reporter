import { debug as _debug } from '@debug';
import { fetch } from 'undici';
import { getAuthHeaders } from '../../api/auth';
import { requireRestAPIBaseUrl } from '../../http/httpConfig';
import { getDispatcher } from '../../http/proxy';
import { terminalText } from '../../lib/printable';
import type { TestRecord } from './records';

const debug = _debug.extend('watch');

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

/**
 * Opens the event stream of a run and passes each event to `onEvent`.
 * Resolves when the server closes the stream: after `runEnd`, or when the
 * stream reaches its time limit and the client is expected to reconnect.
 */
export async function readRunStream(
  apiKey: string,
  runId: string,
  onEvent: (event: RunStreamEvent) => void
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

  const res = await fetch(url, {
    headers: { Accept: 'text/event-stream', ...getAuthHeaders({ apiKey }) },
    dispatcher: getDispatcher(url.toString()),
    // The request carries the key: a redirect is refused, not followed.
    redirect: 'manual',
  });
  if (!res.ok || !res.body) {
    const message = errorBody(await res.text().catch(() => ''));
    const location = res.headers.get('location');
    const error = `Currents answered ${res.status} to the run stream${location ? `, redirecting to ${terminalText(location)}` : ''}${message ? `: ${message}` : ''}`;
    // 429 is the server's limit on open streams, and 5xx a passing failure.
    throw res.status === 429 || res.status >= 500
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
  for await (const chunk of res.body) {
    readText(decoder.decode(chunk, { stream: true }));
  }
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
