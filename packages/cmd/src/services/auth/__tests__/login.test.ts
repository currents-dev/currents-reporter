import { constants as fsConstants } from 'fs';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { getProgram } from '../../../bin/program';
import { resolveApiKey } from '../../../commands/api/request';
import { ApiServer, startApiServer } from '../../../test-utils/api-server';
import { getLoginCredentials, handleLogout, handleWhoami } from '..';
import { OAuthLoginError } from '../oauth';
import {
  deleteCredentials,
  getCredentialsPath,
  OAuthCredentials,
  readCredentials,
  writeCredentials,
} from '../credentials';

// Root, as in the CI container, can write to any directory whatever its mode.
let denyWrite = false;
vi.mock('fs/promises', async (importOriginal) => {
  const fsPromises = await importOriginal<typeof import('fs/promises')>();
  return {
    ...fsPromises,
    access: (file: string, mode?: number) =>
      denyWrite && mode === fsConstants.W_OK
        ? Promise.reject(Object.assign(new Error('EACCES'), { code: 'EACCES' }))
        : fsPromises.access(file, mode),
  };
});

vi.mock('../../../http/httpRetry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../http/httpRetry')>()),
  getMaxRetries: () => 0,
}));

class ExitError extends Error {
  constructor(public code: number | undefined) {
    super(`exit ${code}`);
  }
}

let server: ApiServer;
let configDir: string;
let tokenStatus: number;
let revokeStatus: number;
/** Statuses for the next token requests; after them, tokenStatus. */
let tokenStatuses: number[];
/** Runs when the token endpoint refuses a request. */
let onTokenRefused: () => void;
/** Runs when the token endpoint issues tokens. */
let onTokenIssued: () => void;
/** The access token the token endpoint issues; the API refuses `revoked-at`. */
let issuedAccessToken: string;

beforeAll(async () => {
  server = await startApiServer((request) => {
    if (request.url === '/.well-known/oauth-authorization-server') {
      return {
        status: 200,
        json: {
          issuer: server.url,
          authorization_endpoint: `${server.url}/authorize`,
          token_endpoint: `${server.url}/token`,
          revocation_endpoint: `${server.url}/revoke`,
        },
      };
    }
    if (request.url === '/.well-known/oauth-protected-resource') {
      return { status: 200, json: { resource: server.url } };
    }
    if (request.url === '/token') {
      const status = tokenStatuses.shift() ?? tokenStatus;
      if (status === 200) onTokenIssued();
      else onTokenRefused();
      return status === 200
        ? {
            status: 200,
            json: { access_token: issuedAccessToken, refresh_token: 'new-rt' },
          }
        : { status, json: { error: 'invalid_grant' } };
    }
    if (request.url === '/revoke') return { status: revokeStatus, body: '' };
    if (request.url === '/v1/me/organizations') {
      return request.headers.authorization === 'Bearer revoked-at'
        ? { status: 401, json: { status: 'FAILED', error: 'Unauthorized' } }
        : {
            status: 200,
            json: {
              status: 'OK',
              data: [
                { orgId: 'o2', name: 'Other', role: 'member', current: false },
                { orgId: 'o1', name: 'Acme', role: 'admin', current: true },
              ],
            },
          };
    }
    if (request.headers.authorization === 'Bearer revoked-at') {
      return { status: 401, json: { status: 'FAILED', error: 'Unauthorized' } };
    }
    return { status: 200, json: { status: 'OK', data: {} } };
  });
  // The REST client reads the base URL once, when it is first used.
  process.env.CURRENTS_REST_API_URL = server.url;
});

afterAll(async () => {
  delete process.env.CURRENTS_REST_API_URL;
  await server.close();
});

beforeEach(async () => {
  configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'currents-login-'));
  vi.stubEnv('CURRENTS_CONFIG_DIR', configDir);
  vi.stubEnv('CURRENTS_API_KEY', undefined);
  vi.stubEnv('CURRENTS_DEBUG', undefined);
  server.requests.length = 0;
  tokenStatus = 200;
  revokeStatus = 200;
  tokenStatuses = [];
  onTokenRefused = () => {};
  onTokenIssued = () => {};
  issuedAccessToken = 'new-at';
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await fs.remove(configDir);
});

const login = (overrides: Partial<OAuthCredentials> = {}) =>
  writeCredentials({
    apiUrl: server.url,
    accessToken: 'stored-at',
    refreshToken: 'stored-rt',
    expiresAt: Date.now() + 3600_000,
    scope: 'openid offline_access projects:read results:read',
    ...overrides,
  });

describe('credentials', () => {
  it('writes the file readable by the owner only', async () => {
    await login();

    expect(getCredentialsPath()).toBe(path.join(configDir, 'credentials.json'));
    expect((await fs.stat(getCredentialsPath())).mode & 0o777).toBe(0o600);
    expect(await readCredentials()).toMatchObject({ accessToken: 'stored-at' });
  });

  it('keeps the mode when an existing file is replaced', async () => {
    await fs.writeFile(getCredentialsPath(), '{}', { mode: 0o644 });
    await login();

    expect((await fs.stat(getCredentialsPath())).mode & 0o777).toBe(0o600);
  });

  it('replaces the file in one step and leaves no temporary file', async () => {
    await login();
    await login({ accessToken: 'second-at' });

    expect(await fs.readdir(configDir)).toEqual(['credentials.json']);
    expect(await readCredentials()).toMatchObject({ accessToken: 'second-at' });
  });

  it('keeps the mode of an existing directory', async () => {
    await fs.chmod(configDir, 0o755);
    await login();

    expect((await fs.stat(configDir)).mode & 0o777).toBe(0o755);
    expect((await fs.stat(getCredentialsPath())).mode & 0o777).toBe(0o600);
  });

  it('creates the directory readable by the owner only', async () => {
    vi.stubEnv('CURRENTS_CONFIG_DIR', path.join(configDir, 'new'));
    await login();

    expect((await fs.stat(path.join(configDir, 'new'))).mode & 0o777).toBe(
      0o700
    );
  });

  it('uses XDG_CONFIG_HOME when it is absolute', () => {
    vi.stubEnv('CURRENTS_CONFIG_DIR', undefined);
    vi.stubEnv('XDG_CONFIG_HOME', '/xdg');
    expect(getCredentialsPath()).toBe('/xdg/currents/credentials.json');
    vi.stubEnv('XDG_CONFIG_HOME', 'relative');
    expect(getCredentialsPath()).toBe(
      path.join(os.homedir(), '.config', 'currents', 'credentials.json')
    );
  });

  it('ignores an empty or relative CURRENTS_CONFIG_DIR', () => {
    vi.stubEnv('XDG_CONFIG_HOME', '/xdg');
    vi.stubEnv('CURRENTS_CONFIG_DIR', '');
    expect(getCredentialsPath()).toBe('/xdg/currents/credentials.json');
    vi.stubEnv('CURRENTS_CONFIG_DIR', '.currents');
    expect(getCredentialsPath()).toBe('/xdg/currents/credentials.json');
  });

  it('reports a file that cannot be read instead of reading no login', async () => {
    await fs.mkdir(getCredentialsPath());

    await expect(readCredentials()).rejects.toThrow(
      `Could not read the login in ${getCredentialsPath()}: EISDIR`
    );
  });

  it('reads no login from a file without the fields of a login', async () => {
    for (const login of [
      {},
      { apiUrl: 'not a url', accessToken: 'at', expiresAt: 1 },
      { apiUrl: server.url, expiresAt: 1 },
      { apiUrl: server.url, accessToken: 'at' },
    ]) {
      await fs.writeJson(getCredentialsPath(), { login });
      expect(await readCredentials()).toBeNull();
    }
    await fs.writeJson(getCredentialsPath(), null);
    expect(await readCredentials()).toBeNull();
  });

  it('reads no login from a missing or broken file', async () => {
    expect(await readCredentials()).toBeNull();
    vi.stubEnv('CURRENTS_CONFIG_DIR', path.join(configDir, 'file'));
    await fs.writeFile(path.join(configDir, 'file'), '');
    expect(await readCredentials()).toBeNull();
    vi.stubEnv('CURRENTS_CONFIG_DIR', configDir);
    await fs.writeFile(getCredentialsPath(), 'not json');
    expect(await readCredentials()).toBeNull();
    await deleteCredentials();
    expect(await fs.pathExists(getCredentialsPath())).toBe(false);
  });
});

describe('getLoginCredentials', () => {
  it('returns a login that is not about to expire without a request', async () => {
    await login();

    expect(await getLoginCredentials()).toMatchObject({
      accessToken: 'stored-at',
    });
    expect(server.requests).toEqual([]);
  });

  it('refreshes a login that expires within a minute and stores the new tokens', async () => {
    await login({ expiresAt: Date.now() + 30_000 });

    expect(await getLoginCredentials()).toMatchObject({
      accessToken: 'new-at',
      refreshToken: 'new-rt',
    });
    expect(await readCredentials()).toMatchObject({
      accessToken: 'new-at',
      refreshToken: 'new-rt',
    });
    expect((await fs.stat(getCredentialsPath())).mode & 0o777).toBe(0o600);
  });

  it('does not refresh when the refreshed login could not be saved', async () => {
    await login({ expiresAt: 0 });
    denyWrite = true;

    try {
      await expect(getLoginCredentials()).rejects.toThrow(
        `${configDir} is not writable`
      );
    } finally {
      denyWrite = false;
    }
    expect(server.requests.some((r) => r.url === '/token')).toBe(false);
  });

  it('uses the refreshed login and says so when saving it fails', async () => {
    await login({ expiresAt: 0 });
    onTokenIssued = () => {
      fs.removeSync(getCredentialsPath());
      fs.mkdirSync(path.join(getCredentialsPath(), 'blocked'), {
        recursive: true,
      });
    };
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    expect(await getLoginCredentials()).toMatchObject({
      accessToken: 'new-at',
    });
    const output = log.mock.calls.flat().join('\n');
    expect(output).toContain('Could not save the refreshed login');
    expect(output).toContain(`Delete ${getCredentialsPath()}`);
  });

  it('asks to log in again when the refresh token is refused twice', async () => {
    tokenStatus = 400;
    await login({ expiresAt: 0 });

    const error = await getLoginCredentials().catch((e) => e);

    expect(error).toBeInstanceOf(OAuthLoginError);
    expect(error.message).toMatch(/Run "currents login" again/);
    expect(server.requests.filter((r) => r.url === '/token')).toHaveLength(2);
    // The next command must not send the refused refresh token again.
    expect(await fs.pathExists(getCredentialsPath())).toBe(false);
  });

  it('does not wait to try again when there is no refresh token', async () => {
    await login({ expiresAt: 0, refreshToken: undefined });
    const started = Date.now();

    await expect(getLoginCredentials()).rejects.toBeInstanceOf(OAuthLoginError);
    expect(Date.now() - started).toBeLessThan(500);
    expect(server.requests.some((r) => r.url === '/token')).toBe(false);
  });

  it('refreshes again once when the first refresh is refused', async () => {
    tokenStatuses = [400];
    await login({ expiresAt: 0 });

    expect(await getLoginCredentials()).toMatchObject({
      accessToken: 'new-at',
    });
    expect(server.requests.filter((r) => r.url === '/token')).toHaveLength(2);
  });

  it('uses the login another command stored after its own refresh was refused', async () => {
    tokenStatuses = [400];
    onTokenRefused = () =>
      void login({ accessToken: 'other-at', refreshToken: 'other-rt' });
    await login({ expiresAt: 0 });

    expect(await getLoginCredentials()).toMatchObject({
      accessToken: 'other-at',
    });
    expect(server.requests.filter((r) => r.url === '/token')).toHaveLength(1);
  });

  it('names CURRENTS_REST_API_URL when it is not a URL', async () => {
    await login();
    vi.stubEnv('CURRENTS_REST_API_URL', 'api.example.test');

    await expect(getLoginCredentials()).rejects.toThrow(
      /CURRENTS_REST_API_URL is not an http or https URL/
    );
  });

  it('does not use a login of another REST API, and says so', async () => {
    await login({ apiUrl: 'https://api.currents.dev', expiresAt: 0 });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    expect(await getLoginCredentials()).toBeNull();
    expect(server.requests).toEqual([]);
    const origin = new URL(server.url).origin;
    expect(log.mock.calls.flat().join('\n')).toContain(
      `The stored login is for https://api.currents.dev, not ${origin}. Run "currents login" to replace it with a login for ${origin}.`
    );
  });
});

describe('resolveApiKey', () => {
  it('uses --api-key or CURRENTS_API_KEY over the login', async () => {
    await login();

    expect(await resolveApiKey('flag-key', 'cli')).toEqual({
      apiKey: 'flag-key',
      fromLogin: false,
    });
    expect(await resolveApiKey('env-key', 'env')).toEqual({
      apiKey: 'env-key',
      fromLogin: false,
    });
  });

  it('uses the login when no key is set, or the variable is blank', async () => {
    await login();

    expect(await resolveApiKey(undefined, undefined)).toEqual({
      apiKey: 'stored-at',
      fromLogin: true,
    });
    expect(await resolveApiKey(' ', 'env')).toEqual({
      apiKey: 'stored-at',
      fromLogin: true,
    });
  });

  it('still refuses a blank --api-key', async () => {
    await login();

    await expect(resolveApiKey('', 'cli')).rejects.toThrow(/is blank/);
  });

  it('names the API key options when the login cannot be read', async () => {
    await fs.mkdir(getCredentialsPath());

    await expect(resolveApiKey(undefined, undefined)).rejects.toThrow(
      'EISDIR. Fix its permissions, or pass --api-key or set CURRENTS_API_KEY; in CI, run `currents ci auth get-api-token`'
    );
  });

  it('is undefined without a login', async () => {
    expect(await resolveApiKey(undefined, undefined)).toEqual({
      apiKey: undefined,
      fromLogin: false,
    });
  });
});

describe('commands with the stored login', () => {
  let output: string;

  beforeEach(() => {
    output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      output += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      output += String(chunk);
      return true;
    });
    for (const method of ['log', 'error', 'warn'] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => {
        output += `${args.join(' ')}\n`;
      });
    }
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new ExitError(code);
    }) as never);
  });

  // commandHandler catches the error thrown by the mocked process.exit(0) and
  // exits again with 1, so the first call is the result.
  const run = async (...args: string[]) => {
    try {
      await getProgram().parseAsync(args, { from: 'user' });
    } catch (e) {
      if (!(e instanceof ExitError)) throw e;
    }
    return vi.mocked(process.exit).mock.calls[0]?.[0];
  };

  it('currents api sends the access token of the login', async () => {
    await login();

    expect(await run('api', '/v1/runs/r1')).toBe(0);
    const request = server.requests.find((r) => r.url === '/v1/runs/r1');
    expect(request?.headers.authorization).toBe('Bearer stored-at');
  });

  it('currents api sends CURRENTS_API_KEY over the login', async () => {
    await login();
    vi.stubEnv('CURRENTS_API_KEY', 'env-key');

    expect(await run('api', '/v1/runs/r1')).toBe(0);
    const request = server.requests.find((r) => r.url === '/v1/runs/r1');
    expect(request?.headers.authorization).toBe('Bearer env-key');
  });

  it('refreshes the login and repeats the request when the API answers 401', async () => {
    await login({ accessToken: 'revoked-at' });

    expect(await run('api', '/v1/runs/r1', '-f', 'name=x')).toBe(0);
    const requests = server.requests.filter((r) => r.url === '/v1/runs/r1');
    expect(requests.map((r) => r.headers.authorization)).toEqual([
      'Bearer revoked-at',
      'Bearer new-at',
    ]);
    expect(requests.map((r) => r.body.toString())).toEqual([
      '{"name":"x"}',
      '{"name":"x"}',
    ]);
    expect(output).not.toContain('Unauthorized');
    expect(await readCredentials()).toMatchObject({ accessToken: 'new-at' });
  });

  it('does not refresh the login for a 401 to a request with --header Authorization', async () => {
    await login();

    expect(
      await run('api', '/v1/runs/r1', '-H', 'Authorization: Bearer revoked-at')
    ).toBe(1);
    expect(server.requests.some((r) => r.url === '/token')).toBe(false);
    expect(output).toContain('answered 401');
    expect(await readCredentials()).toMatchObject({ accessToken: 'stored-at' });
  });

  it('currents run get refreshes the login on a 401 without warning about it', async () => {
    await login({ accessToken: 'revoked-at' });

    expect(
      await run('run', 'get', '--project-id', 'p1', '--branch', 'main')
    ).toBe(0);
    const finds = server.requests.filter((r) =>
      r.url.startsWith('/v1/runs/find')
    );
    expect(finds.map((r) => r.headers.authorization)).toEqual([
      'Bearer revoked-at',
      'Bearer new-at',
    ]);
    expect(output).not.toContain('Unauthorized');
  });

  it('asks to log in again when the API refuses the refreshed login too', async () => {
    issuedAccessToken = 'revoked-at';
    await login({ accessToken: 'revoked-at' });

    expect(await run('api', '/v1/runs/r1')).toBe(1);
    expect(output).toMatch(/refused the stored login.*currents login/);
    expect(server.requests.filter((r) => r.url === '/v1/runs/r1')).toHaveLength(
      2
    );
  });

  it('reports a refused CURRENTS_API_KEY as it is', async () => {
    await login();
    vi.stubEnv('CURRENTS_API_KEY', 'revoked-at');

    expect(await run('api', '/v1/runs/r1')).toBe(1);
    expect(output).toContain('answered 401');
    expect(output).not.toContain('currents login');
  });

  it('names currents login when there is no key and no login', async () => {
    expect(await run('api', '/v1/runs/r1')).toBe(1);
    expect(output).toContain('run `currents login`');
  });

  it('currents logout revokes the refresh token and deletes the file', async () => {
    await login();

    await handleLogout();

    const revoke = server.requests.find((r) => r.url === '/revoke');
    expect(new URLSearchParams(revoke?.body.toString()).get('token')).toBe(
      'stored-rt'
    );
    expect(await fs.pathExists(getCredentialsPath())).toBe(false);
    expect(output).not.toContain('stored-rt');
  });

  it('currents logout deletes a file that holds no login', async () => {
    await fs.writeFile(getCredentialsPath(), '{"login": {"refreshTok');

    await handleLogout();

    expect(await fs.pathExists(getCredentialsPath())).toBe(false);
    expect(output).toContain('Not logged in.');
  });

  it('currents logout deletes the file when the revocation fails', async () => {
    await login();
    revokeStatus = 503;

    await handleLogout();

    expect(await fs.pathExists(getCredentialsPath())).toBe(false);
    expect(output).toContain('Could not revoke the login on the server');
    expect(output).toContain('Logged out.');
  });

  it('currents login refuses a --timeout over a day', async () => {
    expect(await run('login', '--timeout', '9999999')).toBe(1);
    expect(output).toContain('at most 86400');
  });

  it('currents whoami does not print the user and password of the API URL', async () => {
    await login({ apiUrl: server.url.replace('://', '://me:secret@') });

    await handleWhoami();

    expect(output).toContain(`API:          ${server.url}`);
    expect(output).not.toContain('secret');
  });

  it('currents whoami shows the organization of the login', async () => {
    await login();

    await handleWhoami();

    expect(output).toContain('Organization: Acme (o1), admin');
    expect(output).toContain(
      'Scopes:       openid offline_access projects:read results:read'
    );
    expect(output).not.toContain('stored-at');
  });

  it('currents whoami says when CURRENTS_API_KEY is used instead of the login', async () => {
    await login();
    vi.stubEnv('CURRENTS_API_KEY', 'env-key');

    await handleWhoami();

    expect(output).toContain('Organization: Acme (o1), admin');
    expect(output).toContain(
      'CURRENTS_API_KEY is set: `currents api` and `currents run get` use it instead of this login.'
    );
  });

  it('currents whoami refreshes the login when the API answers 401', async () => {
    await login({ accessToken: 'revoked-at' });

    await handleWhoami();

    expect(output).toContain('Organization: Acme (o1), admin');
  });

  it('currents whoami asks to log in again when the API refuses the token', async () => {
    issuedAccessToken = 'revoked-at';
    await login({ accessToken: 'revoked-at' });

    await expect(handleWhoami()).rejects.toThrow(
      /refused the stored login.*currents login/
    );
  });
});
