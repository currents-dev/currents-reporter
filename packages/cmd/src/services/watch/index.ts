import { getAuthHeaders } from '../../api/auth';
import { ClientType, getClient } from '../../http/client';
import type { RunEndStatus, TerminalRunEvent } from './events';
import { RecordEvents } from './records';
import { readRunStream, type StreamRun } from './stream';

/** The wait before reconnecting to a stream the server closed. */
const RECONNECT_DELAY_MS = 1_000;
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
  while (!ended) {
    let received = false;
    const openedAt = Date.now();
    await withApiKey((apiKey) =>
      readRunStream(apiKey, runId, (message) => {
        received = true;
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
    if (Date.now() - openedAt < MIN_STREAM_MS) {
      throw new Error('The run stream closed before the run ended');
    }
    await sleep(RECONNECT_DELAY_MS);
  }
  emit({ type: 'runEnd', status: endStatus });
  return endStatus;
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
