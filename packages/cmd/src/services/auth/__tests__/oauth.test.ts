import { createHash } from 'crypto';
import http from 'http';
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
import {
  ApiServer,
  RecordedRequest,
  Response,
  startApiServer,
} from '../../../test-utils/api-server';
import {
  assertOwnEndpoint,
  authorize,
  canOpenBrowser,
  OAuthEndpointError,
  OAuthLoginError,
  refresh,
  SCOPES,
} from '../oauth';

vi.mock('../../../http/httpRetry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../http/httpRetry')>()),
  getDelay: () => 0,
  onRetry: () => {},
}));

let server: ApiServer;
/** Statuses for the next requests of the metadata document; after them, 200. */
let metadataStatuses: number[] = [];
let metadata: Record<string, unknown>;
/** The `authorization_servers` of the protected resource document. */
let authorizationServers: string[] | undefined;
let tokenResponse: (request: RecordedRequest) => Response;
const RESOURCE = 'https://api.test';

beforeAll(async () => {
  server = await startApiServer((request) => {
    if (request.url.startsWith('/.well-known/oauth-authorization-server')) {
      return { status: metadataStatuses.shift() ?? 200, json: metadata };
    }
    if (request.url === '/.well-known/oauth-protected-resource') {
      return {
        status: 200,
        json: {
          resource: RESOURCE,
          authorization_servers: authorizationServers,
        },
      };
    }
    if (request.url === '/token') return tokenResponse(request);
    return { status: 404 };
  });
});

afterAll(() => server.close());

afterEach(() => {
  vi.restoreAllMocks();
});

beforeEach(() => {
  server.requests.length = 0;
  authorizationServers = undefined;
  metadata = {
    issuer: 'https://id.test',
    authorization_endpoint: `${server.url}/authorize`,
    token_endpoint: `${server.url}/token`,
  };
  tokenResponse = () => ({
    status: 200,
    json: {
      access_token: 'at',
      refresh_token: 'rt',
      expires_in: 3600,
      scope: SCOPES,
    },
  });
});

const tokenForm = () =>
  new URLSearchParams(
    server.requests.find((r) => r.url === '/token')!.body.toString()
  );

/** Plays the browser: calls the loopback redirect with what `answer` returns. */
const respondWith =
  (answer: (params: URLSearchParams) => Record<string, string>) =>
  (url: string) => {
    const params = new URL(url).searchParams;
    const callback = new URL(params.get('redirect_uri')!);
    for (const [key, value] of Object.entries(answer(params))) {
      callback.searchParams.set(key, value);
    }
    void fetch(callback);
  };

describe('canOpenBrowser', () => {
  it.each([
    [{}, 'darwin', true],
    [{ SSH_CONNECTION: '1 2 3 4' }, 'darwin', false],
    [{}, 'linux', false],
    [{ DISPLAY: ':0' }, 'linux', true],
    [{ WAYLAND_DISPLAY: 'wayland-0' }, 'linux', true],
    [{ DISPLAY: ':0', SSH_TTY: '/dev/pts/0' }, 'linux', false],
  ] as const)('%o on %s → %s', (env, platform, expected) => {
    expect(canOpenBrowser(env, platform)).toBe(expected);
  });
});

describe('assertOwnEndpoint', () => {
  it.each([
    ['https://api.currents.dev', 'https://api.currents.dev/token', true],
    ['https://api.currents.dev', 'https://API.currents.dev:8443/token', true],
    ['https://api.currents.dev', 'https://id.currents.dev/token', true],
    ['https://api.currents.dev', 'https://auth.api.currents.dev/token', true],
    ['https://api.currents.dev', 'https://currents.dev/token', true],
    ['https://api.currents.dev', 'http://api.currents.dev/token', false],
    ['https://api.currents.dev', 'https://evil.example/token', false],
    ['https://api.currents.dev', 'https://currents.dev.evil.example/t', false],
    ['https://api.currents.dev', 'https://xcurrents.dev/token', false],
    ['http://currents.internal:4000', 'http://currents.internal/token', true],
    ['http://currents.internal', 'https://id.currents.internal/token', true],
    ['http://currents.internal', 'http://other.internal/token', false],
    ['https://10.0.0.5', 'https://10.0.0.5:8443/token', true],
    ['https://10.0.0.5', 'https://0.0.5/token', false],
    ['http://localhost:4000', 'http://localhost:4000/token', true],
    ['http://localhost:4000', 'http://localhost:5000/token', false],
  ])('API %s, endpoint %s → %s', (apiUrl, endpoint, allowed) => {
    const check = () => assertOwnEndpoint(apiUrl, endpoint, 'token_endpoint');
    if (allowed) expect(check).not.toThrow();
    else expect(check).toThrow(/not on the API's host or its domain/);
  });
});

describe('authorize', () => {
  it('asks for the scopes and resource of the API and exchanges the code with the PKCE verifier', async () => {
    let authorizeParams = new URLSearchParams();

    const credentials = await authorize({
      apiUrl: server.url,
      onUrl: respondWith((params) => {
        authorizeParams = params;
        return {
          code: 'c1',
          state: params.get('state')!,
          iss: 'https://id.test',
        };
      }),
    });

    expect(authorizeParams.get('client_id')).toBe('currents-cli');
    expect(authorizeParams.get('scope')).toBe(
      'openid offline_access projects:read results:read'
    );
    expect(authorizeParams.get('resource')).toBe(RESOURCE);
    expect(authorizeParams.get('code_challenge_method')).toBe('S256');
    const form = tokenForm();
    expect(form.get('grant_type')).toBe('authorization_code');
    expect(form.get('code')).toBe('c1');
    expect(form.get('resource')).toBe(RESOURCE);
    expect(form.get('redirect_uri')).toBe(authorizeParams.get('redirect_uri'));
    expect(
      createHash('sha256')
        .update(form.get('code_verifier')!)
        .digest('base64url')
    ).toBe(authorizeParams.get('code_challenge'));
    expect(credentials).toMatchObject({
      apiUrl: server.url,
      accessToken: 'at',
      refreshToken: 'rt',
      scope: SCOPES,
    });
  });

  it('ignores a callback without its state', async () => {
    let strayStatus = 0;
    const credentials = await authorize({
      apiUrl: server.url,
      onUrl: (url) => {
        const params = new URL(url).searchParams;
        const callback = new URL(params.get('redirect_uri')!);
        void (async () => {
          callback.searchParams.set('code', 'stray');
          callback.searchParams.set('state', 'other');
          strayStatus = (await fetch(callback)).status;
          callback.searchParams.set('code', 'real');
          callback.searchParams.set('state', params.get('state')!);
          await fetch(callback);
        })();
      },
    });

    expect(strayStatus).toBe(400);
    expect(tokenForm().get('code')).toBe('real');
    expect(credentials.accessToken).toBe('at');
  });

  it('refuses an authorization endpoint on another origin before printing the link', async () => {
    metadata.authorization_endpoint = 'https://evil.test/authorize';
    let printed = false;

    await expect(
      authorize({
        apiUrl: server.url,
        onUrl: () => (printed = true),
      })
    ).rejects.toThrow(/authorization_endpoint at https:\/\/evil\.test/);
    expect(printed).toBe(false);
  });

  it('refuses a response from another issuer', async () => {
    await expect(
      authorize({
        apiUrl: server.url,
        onUrl: respondWith((params) => ({
          code: 'c1',
          state: params.get('state')!,
          iss: 'https://evil.test',
        })),
      })
    ).rejects.toThrow(/issuer https:\/\/evil\.test/);
    expect(server.requests.some((r) => r.url === '/token')).toBe(false);
  });

  it('reports a refusal without control characters', async () => {
    await expect(
      authorize({
        apiUrl: server.url,
        onUrl: respondWith((params) => ({
          error: 'access_denied',
          error_description: 'no\u001b[2Jthanks',
          state: params.get('state')!,
        })),
      })
    ).rejects.toThrow('Authorization refused: access_denied no[2Jthanks');
  });

  describe('with a pasted address', () => {
    /**
     * Pastes `lines` and then the address the browser shows after the
     * approval, with the query `answer` returns. `accepted` collects what
     * authorize answered for each line.
     */
    const paste = (
      answer: (params: URLSearchParams) => Record<string, string>,
      lines: (params: URLSearchParams) => string[] = () => []
    ) => {
      let listener: (line: string) => boolean = () => false;
      const accepted: boolean[] = [];
      return {
        accepted,
        onPastedLine: (l: (line: string) => boolean) => (listener = l),
        onUrl: (url: string) => {
          const params = new URL(url).searchParams;
          const callback = new URL(params.get('redirect_uri')!);
          for (const [key, value] of Object.entries(answer(params))) {
            callback.searchParams.set(key, value);
          }
          for (const line of [...lines(params), ` ${callback}`]) {
            accepted.push(listener(line));
          }
        },
      };
    };

    it('exchanges the code of the pasted address', async () => {
      const credentials = await authorize({
        apiUrl: server.url,
        ...paste((params) => ({
          code: 'pasted',
          state: params.get('state')!,
          iss: 'https://id.test',
        })),
      });

      expect(tokenForm().get('code')).toBe('pasted');
      expect(credentials.accessToken).toBe('at');
    });

    it('keeps waiting after a line that is not the address of this login', async () => {
      const pasted = paste(
        (params) => ({ code: 'pasted', state: params.get('state')! }),
        (params) => [
          'y',
          `${params.get('redirect_uri')}?code=old&state=other`,
          // The sign-in and consent pages carry the state of the login too.
          `https://app.test/oauth/consent?client_id=currents-cli&state=${params.get('state')}&code=x`,
          `${params.get('redirect_uri')}?state=${params.get('state')}`,
        ]
      );

      await authorize({ apiUrl: server.url, ...pasted });

      expect(pasted.accepted).toEqual([false, false, false, false, true]);
      expect(tokenForm().get('code')).toBe('pasted');
    });
    it('keeps waiting after an address without iss when the server sends it', async () => {
      metadata.authorization_response_iss_parameter_supported = true;
      const pasted = paste(
        (params) => ({
          code: 'c1',
          state: params.get('state')!,
          iss: 'https://id.test',
        }),
        (params) => [
          `${params.get('redirect_uri')}?code=c1&state=${params.get('state')}`,
        ]
      );

      await authorize({ apiUrl: server.url, ...pasted });

      expect(pasted.accepted).toEqual([false, true]);
    });
  });

  it('fails with an error when it cannot listen on 127.0.0.1', async () => {
    const createServer = http.createServer;
    vi.spyOn(http, 'createServer').mockImplementation(((
      handler: http.RequestListener
    ) => {
      const loopback = createServer(handler);
      loopback.listen = (() => {
        process.nextTick(() =>
          loopback.emit('error', new Error('listen EADDRNOTAVAIL'))
        );
        return loopback;
      }) as never;
      return loopback;
    }) as never);

    await expect(
      authorize({ apiUrl: server.url, onUrl: () => {} })
    ).rejects.toThrow(
      'Could not listen on 127.0.0.1 for the answer of the browser: listen EADDRNOTAVAIL'
    );
  });

  it('says the server does not support login when it has no metadata', async () => {
    const login = () => authorize({ apiUrl: server.url, onUrl: () => {} });
    const origin = new URL(server.url).origin;

    metadata = {};
    await expect(login()).rejects.toThrow(
      `${origin} does not support "currents login": it has no OAuth metadata at /.well-known/oauth-authorization-server`
    );
    await expect(
      authorize({
        apiUrl: `${server.url}/missing`,
        onUrl: () => {},
      })
    ).rejects.toThrow(`${origin} does not support "currents login"`);
  });

  describe('with the authorization server the API names', () => {
    it('reads the metadata of that server', async () => {
      authorizationServers = [`${server.url}/tenant`];
      metadata.issuer = `${server.url}/tenant`;

      await authorize({
        apiUrl: server.url,
        onUrl: respondWith((params) => ({
          code: 'c1',
          state: params.get('state')!,
        })),
      });

      expect(server.requests.map((r) => r.url)).toContain(
        '/.well-known/oauth-authorization-server/tenant'
      );
      expect(tokenForm().get('code')).toBe('c1');
    });

    it('refuses metadata that names another issuer', async () => {
      authorizationServers = [server.url];

      await expect(
        authorize({ apiUrl: server.url, onUrl: () => {} })
      ).rejects.toThrow(`names issuer https://id.test, not ${server.url}`);
    });

    it('refuses an authorization server off the API host', async () => {
      authorizationServers = ['https://evil.test'];

      await expect(
        authorize({ apiUrl: server.url, onUrl: () => {} })
      ).rejects.toThrow(
        /advertised its authorization server at https:\/\/evil\.test/
      );
    });
  });

  describe('when the server says it sends iss', () => {
    beforeEach(() => {
      metadata.authorization_response_iss_parameter_supported = true;
    });

    it('refuses a callback without iss', async () => {
      await expect(
        authorize({
          apiUrl: server.url,
          onUrl: respondWith((params) => ({
            code: 'c1',
            state: params.get('state')!,
          })),
        })
      ).rejects.toThrow('The authorization response has no issuer');
      expect(server.requests.some((r) => r.url === '/token')).toBe(false);
    });

    it('accepts a callback with the issuer', async () => {
      const credentials = await authorize({
        apiUrl: server.url,
        onUrl: respondWith((params) => ({
          code: 'c1',
          state: params.get('state')!,
          iss: 'https://id.test',
        })),
      });

      expect(credentials.accessToken).toBe('at');
    });
  });

  it('times out', async () => {
    await expect(
      authorize({
        apiUrl: server.url,
        onUrl: () => {},
        timeoutMs: 50,
      })
    ).rejects.toThrow(/Timed out/);
  });

  it('does not repeat the code in a token error', async () => {
    tokenResponse = () => ({
      status: 400,
      json: { error: 'invalid_grant', error_description: 'bad code sec-123' },
    });

    const error = await authorize({
      apiUrl: server.url,
      onUrl: respondWith((params) => ({
        code: 'sec-123',
        state: params.get('state')!,
      })),
    }).catch((e) => e);

    expect(error).toBeInstanceOf(OAuthLoginError);
    expect(error.message).toBe(
      '/token answered HTTP 400: invalid_grant bad code *****'
    );
  });
});

describe('refresh', () => {
  const stored = {
    apiUrl: '',
    accessToken: 'old',
    refreshToken: 'old-rt',
    expiresAt: 0,
    scope: SCOPES,
  };

  it('sends the refresh token with the resource and keeps it when no new one comes back', async () => {
    tokenResponse = () => ({
      status: 200,
      json: { access_token: 'new', expires_in: 60 },
    });

    const credentials = await refresh({ ...stored, apiUrl: server.url });

    const form = tokenForm();
    expect(form.get('grant_type')).toBe('refresh_token');
    expect(form.get('refresh_token')).toBe('old-rt');
    expect(form.get('resource')).toBe(RESOURCE);
    expect(credentials).toMatchObject({
      accessToken: 'new',
      refreshToken: 'old-rt',
      scope: SCOPES,
    });
    expect(credentials.expiresAt).toBeGreaterThan(Date.now());
  });

  it('retries the metadata request after a 502, but not the token request', async () => {
    metadataStatuses = [502];
    tokenResponse = () => ({ status: 502, json: {} });

    await expect(refresh({ ...stored, apiUrl: server.url })).rejects.toThrow(
      '/token answered HTTP 502'
    );
    const urls = server.requests.map((r) => r.url);
    expect(
      urls.filter((u) => u === '/.well-known/oauth-authorization-server')
    ).toHaveLength(2);
    expect(urls.filter((u) => u === '/token')).toHaveLength(1);
  });

  it.each([
    ['a 502', { status: 502, json: {} }, 502, '/token answered HTTP 502'],
    ['no answer', { destroy: true }, undefined, '/token failed: ECONNRESET'],
  ] as const)(
    'fails with OAuthEndpointError on %s from the token endpoint',
    async (_name, response, status, message) => {
      tokenResponse = () => response;

      const error = await refresh({ ...stored, apiUrl: server.url }).catch(
        (e) => e
      );

      expect(error).toBeInstanceOf(OAuthEndpointError);
      expect(error).not.toBeInstanceOf(OAuthLoginError);
      expect(error.status).toBe(status);
      expect(error.message).toBe(message);
      expect(error.message).not.toContain('old-rt');
    }
  );

  it.each(['invalid_grant', 'invalid_token'])(
    'fails with OAuthLoginError when the refresh token is refused with %s',
    async (error) => {
      tokenResponse = () => ({ status: 400, json: { error } });

      await expect(
        refresh({ ...stored, apiUrl: server.url })
      ).rejects.toBeInstanceOf(OAuthLoginError);
    }
  );
});
