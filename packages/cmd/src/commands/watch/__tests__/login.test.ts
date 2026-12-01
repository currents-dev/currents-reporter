import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getProgram } from '../../../bin/program';
import { HttpError } from '../../../http/send';
import { withLoginRefreshOn401 } from '../../../services/auth';
import { OAuthLoginError } from '../../../services/auth/oauth';
import { watchRun } from '../../../services/watch';
import { resolveApiKey } from '../../api/request';

vi.mock('../../../services/watch', () => ({ watchRun: vi.fn() }));
vi.mock('../../api/request', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/request')>()),
  resolveApiKey: vi.fn(),
}));
// Its contract: on a 401, refresh and run the request once more with the new
// token; an error of that second run goes through explainRefusedLogin.
// `mocks.refreshError` makes the refresh itself fail.
const mocks = vi.hoisted(() => ({ refreshError: undefined as unknown }));
vi.mock('../../../services/auth', async (importOriginal) => {
  const auth = await importOriginal<typeof import('../../../services/auth')>();
  return {
    ...auth,
    withLoginRefreshOn401: vi.fn(
      async <T>(token: string, request: (token: string) => Promise<T>) => {
        try {
          return await request(token);
        } catch (e) {
          if ((e as { status?: number }).status !== 401) throw e;
        }
        if (mocks.refreshError) throw mocks.refreshError;
        return request('refreshed-token').catch((e) => {
          throw auth.explainRefusedLogin(e);
        });
      }
    ),
  };
});

const unauthorized = () => Object.assign(new Error('401'), { status: 401 });

describe('currents watch with the stored login', () => {
  let outcome: { tokens: string[]; result?: string; error?: unknown };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process.stdout, 'write').mockImplementation(((
      _chunk: string,
      callback?: () => void
    ) => {
      callback?.();
      return true;
    }) as never);
    vi.spyOn(process, 'exit').mockImplementation((() => {}) as never);
    vi.mocked(resolveApiKey).mockResolvedValue({
      apiKey: 'stored-token',
      fromLogin: true,
    });
    outcome = { tokens: [] };
    mocks.refreshError = undefined;
  });

  /** Runs watch with a request that answers with `answers`, one per call. */
  const watchWith = async (answers: (string | Error)[]) => {
    vi.mocked(watchRun).mockImplementation(async (withApiKey) => {
      try {
        outcome.result = await withApiKey(async (token) => {
          outcome.tokens.push(token);
          const answer = answers.shift();
          if (answer instanceof Error) throw answer;
          return answer;
        });
      } catch (e) {
        outcome.error = e;
      }
      return 'passed';
    });
    await getProgram().parseAsync(['watch', 'run1'], { from: 'user' });
  };

  it('refreshes the login on a 401 and repeats the request', async () => {
    await watchWith([unauthorized(), 'ok']);
    expect(outcome.tokens).toEqual(['stored-token', 'refreshed-token']);
    expect(outcome.result).toBe('ok');
  });

  it('stops with the refused login message on a 401 after the refresh', async () => {
    await watchWith([unauthorized(), unauthorized()]);
    expect(outcome.error).toBeInstanceOf(OAuthLoginError);
    expect((outcome.error as Error).message).toMatch(/currents login/);
  });

  it('passes on a refresh that got no answer to be retried', async () => {
    const noAnswer = new HttpError('getaddrinfo ENOTFOUND', 'ENOTFOUND', {
      method: 'get',
      url: 'https://api.example.test/.well-known/oauth-authorization-server',
    });
    mocks.refreshError = noAnswer;
    await watchWith([unauthorized()]);
    expect(outcome.tokens).toEqual(['stored-token']);
    expect(outcome.error).toBe(noAnswer);
  });

  it('passes on another error after the refresh to be retried', async () => {
    const reset = new Error('socket hang up');
    await watchWith([unauthorized(), reset]);
    expect(outcome.error).toBe(reset);
  });

  it('sends an API key without the refresh', async () => {
    vi.mocked(resolveApiKey).mockResolvedValue({
      apiKey: 'api-key',
      fromLogin: false,
    });
    const refused = unauthorized();
    await watchWith([refused]);
    expect(outcome.tokens).toEqual(['api-key']);
    expect(outcome.error).toBe(refused);
    expect(withLoginRefreshOn401).not.toHaveBeenCalled();
  });
});
