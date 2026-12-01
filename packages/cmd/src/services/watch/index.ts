import { debug as _debug } from '@debug';
import { dim, warnOnStderr } from '@logger';
import { getAuthHeaders } from '../../api/auth';
import { ClientType, getClient } from '../../http/client';
import { MAX_RETRY_AFTER_MS } from '../../http/httpRetry';
import { isHttpError } from '../../http/send';
import { OAuthEndpointError, OAuthLoginError } from '../auth/oauth';
import type { RunEndStatus, TerminalRunEvent } from './events';
import { RecordEvents } from './records';
import {
  readRunStream,
  RunStreamUnavailable,
  RunStreamRefused,
  RunStreamUnreachable,
  type StreamRun,
} from './stream';

const debug = _debug.extend('watch');

/** Connections in a row that the server answered but failed, before `watch` gives up. */
const MAX_FAILED_CONNECTIONS = 5;
/**
 * How long `watch` keeps trying when no request gets an answer, so that it
 * outlasts a laptop waking up or a change of Wi-Fi or VPN, or while the server
 * is unavailable (`RunStreamUnavailable`).
 */
const MAX_WAITING_MS = 5 * 60_000;
/**
 * The wait before reconnecting after the n-th failed connection in a row, and
 * after a stream the server closed (n = 0).
 */
const reconnectDelayMs = (failures: number) =>
  Math.min(1_000 * 2 ** failures, 15_000);
/**
 * A stream that closes sooner fails, even when it sent events. The server
 * closes a stream after 4 minutes (`MAX_STREAM_MS` in the API's
 * `runStream.route.ts`); a stream cut after its snapshot would otherwise
 * reconnect, and fetch every record again, without a limit.
 */
const MIN_STREAM_MS = 10_000;

type RestRun = {
  createdAt: string;
  groups: { tests: { total: number } }[];
  /** `type` is `pw`, `cypress`, `jest` or `junit`; none on older runs. */
  meta?: { framework?: { type?: string | null } | null };
};

/**
 * Runs a request with an API key. Called for every request: a run can outlast
 * the one-hour access token of `currents login`.
 */
export type WithApiKey = <T>(
  request: (apiKey: string) => Promise<T>
) => Promise<T>;

/**
 * Follows a run until it ends, passes its events to `emit`, and returns the
 * status the run ended with. The server
 * closes a stream after a few minutes; each new connection starts with a
 * snapshot of every record, of which `RecordEvents` reports only what changed.
 *
 * An error of `withApiKey` is retried like a failed connection, unless it is
 * an `OAuthLoginError`.
 */
export async function watchRun(
  withApiKey: WithApiKey,
  runId: string,
  emit: (event: TerminalRunEvent) => void,
  sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
) {
  const run = await withApiKey((apiKey) => getRestRun(apiKey, runId));
  // The stream sends test records. The Playwright reporter writes them as
  // tests run, and `currents run upload` when it uploads; Cypress runs have
  // none.
  if (run.meta?.framework?.type === 'cypress') {
    throw new Error(
      'currents watch shows Playwright runs and runs from `currents run upload`, and this is a Cypress run'
    );
  }
  emit({
    type: 'runBegin',
    totalTests: run.groups.reduce((sum, g) => sum + g.tests.total, 0),
    startedAt: Date.parse(run.createdAt),
  });

  const records = new RecordEvents();
  let ended = false;
  let endStatus: RunEndStatus | undefined;
  // Failed connections in a row: they set the wait before the next one.
  let failures = 0;
  // Of them, the ones the server answered, other than as unavailable.
  let answeredFailures = 0;
  let waitingSince: number | undefined;
  const resetFailures = () => {
    failures = answeredFailures = 0;
    waitingSince = undefined;
  };
  // A line on stderr said the stream was lost; stdout has only the run.
  let reconnecting = false;
  while (!ended) {
    let received = false;
    const openedAt = Date.now();
    const isLongStream = () => Date.now() - openedAt >= MIN_STREAM_MS;
    try {
      await withApiKey((apiKey) =>
        readRunStream(apiKey, runId, (message) => {
          received = true;
          if (reconnecting) {
            reconnecting = false;
            console.error(dim('Reconnected to the run stream'));
          }
          if (message.event === 'runEnd') {
            ended = true;
            endStatus = runEndStatus(message.data);
          } else if (
            message.event === 'snapshot' ||
            message.event === 'records'
          ) {
            message.data.records.forEach((record) =>
              records.next(record).forEach(emit)
            );
          }
        })
      );
      if (ended) break;
      if (!received) throw new Error('The run stream closed with no events');
      if (!isLongStream()) {
        throw new Error('The run stream closed before the run ended');
      }
      resetFailures();
      await sleep(reconnectDelayMs(0));
    } catch (e) {
      if (e instanceof RunStreamRefused || e instanceof OAuthLoginError) {
        throw e;
      }
      // A stream that delivered events for a while before failing starts the
      // count again.
      if (received && isLongStream()) resetFailures();
      failures += 1;
      if (isUnavailable(e)) {
        waitingSince ??= Date.now();
        if (Date.now() - waitingSince >= MAX_WAITING_MS) throw e;
      } else {
        // The server answered: a later outage gets its own 5 minutes.
        waitingSince = undefined;
        if (++answeredFailures >= MAX_FAILED_CONNECTIONS) throw e;
      }
      debug('Run stream failed, reconnecting: %o', e);
      if (!reconnecting) {
        reconnecting = true;
        warnOnStderr(
          `Lost the run stream (${(e as Error).message}), reconnecting…`
        );
      }
      const retryAfterMs =
        e instanceof RunStreamUnavailable ? e.retryAfterMs : 0;
      await sleep(
        Math.min(
          Math.max(retryAfterMs ?? 0, reconnectDelayMs(failures)),
          MAX_RETRY_AFTER_MS
        )
      );
    }
  }
  emit({ type: 'runEnd', status: endStatus });
  return endStatus;
}

/**
 * The server did not answer, or answered with a status that can change on a
 * retry: 429, or 5xx. A token refresh fails with an HttpError from discovery,
 * or with an OAuthEndpointError from the token request.
 */
function isUnavailable(e: unknown) {
  if (e instanceof RunStreamUnreachable || e instanceof RunStreamUnavailable) {
    return true;
  }
  let status: number | undefined;
  if (isHttpError(e)) status = e.response?.status;
  else if (e instanceof OAuthEndpointError) status = e.status;
  else return false;
  return status === undefined || status === 429 || status >= 500;
}

async function getRestRun(apiKey: string, runId: string) {
  const res = await getClient(ClientType.REST_API).request<{ data: RestRun }>({
    method: 'GET',
    url: `v1/runs/${encodeURIComponent(runId)}`,
    params: { include_specs: false },
    headers: getAuthHeaders({ apiKey }),
  });
  return res.data.data;
}

/**
 * The status `runEnd` reports. The API also sends `runEnd` for a run with no
 * stored status: one recorded before the API stored it, which has ended and
 * has no status to report.
 */
export function runEndStatus(run: StreamRun): RunEndStatus | undefined {
  switch (run.completionState) {
    case 'CANCELED':
      return 'cancelled';
    case 'TIMEOUT':
      return 'timedOut';
    default:
      if (run.status === null) return undefined;
      return run.status === 'PASSED' ? 'passed' : 'failed';
  }
}
