import { debug as _debug } from '@debug';
import { redactSecret, urlForLog } from '@lib';
import { spawn } from 'child_process';
import { escape } from 'lodash';
import { createHash, randomBytes } from 'crypto';
import http from 'http';
import { setTimeout as sleep } from 'timers/promises';
import { AddressInfo, isIP } from 'net';
import { getTimeout } from '../../http/httpConfig';
import {
  getDelay,
  getMaxRetries,
  isRetriableRestError,
  onRetry,
} from '../../http/httpRetry';
import { HttpError, isHttpError, sendRequest } from '../../http/send';
import { OAuthCredentials } from './credentials';

const debug = _debug.extend('auth');

export const CLIENT_ID = 'currents-cli';
/** The scopes the API lists for `currents-cli`; asking for more fails with invalid_scope. */
export const SCOPES = 'openid offline_access projects:read results:read';
export const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;

/** The login was refused, expired or cannot be used; `currents login` fixes it. */
export class OAuthLoginError extends Error {}

/**
 * A token or revoke request that got no answer, or an answer other than an
 * OAuth refusal, such as a 502. `status` is undefined when there was no
 * answer. Not an HttpError: callers report those as errors of their own
 * request.
 */
export class OAuthEndpointError extends Error {
  constructor(
    message: string,
    public status: number | undefined,
    public code: string | undefined
  ) {
    super(message);
  }
}

export type AuthServerMetadata = {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  revocation_endpoint?: string;
  authorization_response_iss_parameter_supported?: boolean;
};

type TokenResponse = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
};

/**
 * Server text without control characters, so that it cannot move the cursor
 * or rewrite earlier lines of the terminal. Line breaks and tabs stay.
 */
export const printable = (text: string) =>
  text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');

/** Retried like a GET of the REST client. The token and revoke POSTs are not. */
async function getJson<T>(url: string): Promise<T> {
  for (let retry = 0; ; retry++) {
    try {
      const res = await sendRequest<T>({
        method: 'GET',
        url,
        timeout: getTimeout(),
        followRedirects: false,
      });
      return res.data;
    } catch (e) {
      if (retry >= getMaxRetries() || !isRetriableRestError(e as Error)) {
        throw e;
      }
      onRetry(retry + 1, e as HttpError, {
        method: 'GET',
        url: urlForLog(url),
      });
      await sleep(getDelay(retry + 1, e as HttpError));
    }
  }
}

/**
 * Posts a form and returns the JSON answer. The error names only the
 * `error` and `error_description` of the answer: the HttpError holds the form,
 * which carries a token.
 */
async function postForm<T>(
  url: string,
  form: Record<string, string>,
  secrets: string[]
) {
  try {
    const res = await sendRequest<T>({
      method: 'POST',
      url,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form).toString(),
      timeout: getTimeout(),
      followRedirects: false,
    });
    return res.data;
  } catch (e) {
    const { error, error_description } =
      (isHttpError(e) && e.response?.data) || {};
    const status = isHttpError(e) ? e.status : undefined;
    const detail = [error, error_description].filter(Boolean).join(' ');
    let message = status
      ? `${new URL(url).pathname} answered HTTP ${status}${detail ? `: ${detail}` : ''}`
      : `${new URL(url).pathname} failed: ${isHttpError(e) ? e.code : (e as Error).message}`;
    message = printable(secrets.reduce(redactSecret, message));
    // A refused code or refresh token: the login was revoked or has expired.
    // The Currents API answers a refresh token it does not know with
    // `invalid_token`.
    throw error === 'invalid_grant' || error === 'invalid_token'
      ? new OAuthLoginError(message)
      : new OAuthEndpointError(
          message,
          status,
          isHttpError(e) ? e.code : undefined
        );
  }
}

const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/**
 * Whether `host` is the API host, a subdomain of it, or a host in the domain
 * above it, as id.currents.dev for api.currents.dev. The domain above counts
 * only when it still has two labels: for currents.internal it would be
 * `internal`. There is no public suffix list, so for api.example.co.uk any
 * host in co.uk passes.
 */
function isApiHostOrDomain(apiHost: string, host: string) {
  if (host === apiHost || host.endsWith(`.${apiHost}`)) {
    return true;
  }
  if (isIP(apiHost.replace(/^\[|\]$/g, ''))) {
    return false;
  }
  const parent = apiHost.split('.').slice(1);
  return (
    parent.length >= 2 &&
    (host === parent.join('.') || host.endsWith(`.${parent.join('.')}`))
  );
}

/**
 * The endpoints the server advertises must be on the API host or its domain,
 * on any port, over HTTPS unless the API URL itself is HTTP. On a loopback
 * address they must be on the API's own origin. This keeps the refresh token
 * on the servers of the installation it came from. A `.env` that sets the
 * API URL itself still points `login` wherever it likes.
 */
export function assertOwnEndpoint(
  apiUrl: string,
  endpoint: string,
  name: string
) {
  const api = new URL(apiUrl);
  const url = new URL(endpoint);
  const allowed = LOOPBACK_HOSTS.includes(api.hostname)
    ? url.origin === api.origin
    : (url.protocol === 'https:' ||
        (url.protocol === 'http:' && api.protocol === 'http:')) &&
      isApiHostOrDomain(api.hostname, url.hostname);
  if (!allowed) {
    throw new Error(
      `${api.origin} advertised ${name} at ${printable(url.origin)}, which is not on the API's host or its domain`
    );
  }
}

const notSupported = (apiUrl: string, path: string) =>
  new Error(
    `${new URL(apiUrl).origin} does not support "currents login": it has no OAuth metadata at ${path}`
  );

/** A 404 means the server has no such document, as on an older version. */
async function getMetadata<T>(apiUrl: string, path: string) {
  try {
    return await getJson<T | undefined>(`${apiUrl}${path}`);
  } catch (e) {
    if (isHttpError(e) && e.status === 404) {
      throw notSupported(apiUrl, path);
    }
    throw e;
  }
}

/**
 * The RFC 8414 document of `issuer`, which must name `issuer` itself. The
 * well-known segment goes between the host and the path of the issuer.
 */
async function getIssuerMetadata(apiUrl: string, issuer: string) {
  assertOwnEndpoint(apiUrl, issuer, 'its authorization server');
  const { origin, pathname } = new URL(issuer);
  const path = `/.well-known/oauth-authorization-server${pathname === '/' ? '' : pathname}`;
  const metadata = await getMetadata<AuthServerMetadata>(origin, path);
  if (metadata && metadata.issuer !== issuer) {
    throw new Error(
      `${origin}${path} names issuer ${printable(String(metadata.issuer))}, not ${issuer}`
    );
  }
  return metadata;
}

/**
 * The `resource` of the RFC 9728 document of the API, which every authorize
 * and token request carries, and the RFC 8414 document of the authorization
 * server it names; the sign-in runs on that server. On the API host, the
 * browser can still hold a session cookie of an account the dashboard has
 * since signed out of. A server whose document names no authorization server
 * is asked for its own RFC 8414 document.
 */
export async function discover(apiUrl: string) {
  const resourcePath = '/.well-known/oauth-protected-resource';
  const protectedResource = await getMetadata<{
    resource?: unknown;
    authorization_servers?: unknown;
  }>(apiUrl, resourcePath);
  const resource = protectedResource?.resource;
  if (typeof resource !== 'string') {
    throw notSupported(apiUrl, resourcePath);
  }
  const [issuer] = Array.isArray(protectedResource?.authorization_servers)
    ? protectedResource.authorization_servers
    : [];
  const metadataPath = '/.well-known/oauth-authorization-server';
  const metadata =
    typeof issuer === 'string'
      ? await getIssuerMetadata(apiUrl, issuer)
      : await getMetadata<AuthServerMetadata>(apiUrl, metadataPath);
  if (
    typeof metadata?.authorization_endpoint !== 'string' ||
    typeof metadata.token_endpoint !== 'string'
  ) {
    throw notSupported(
      typeof issuer === 'string' ? issuer : apiUrl,
      metadataPath
    );
  }
  assertOwnEndpoint(
    apiUrl,
    metadata.authorization_endpoint,
    'authorization_endpoint'
  );
  assertOwnEndpoint(apiUrl, metadata.token_endpoint, 'token_endpoint');
  if (metadata.revocation_endpoint) {
    assertOwnEndpoint(
      apiUrl,
      metadata.revocation_endpoint,
      'revocation_endpoint'
    );
  }
  return { metadata, resource };
}

/**
 * False over SSH and on Linux without a display, where `xdg-open` would fail
 * or open a browser the person cannot see.
 */
export function canOpenBrowser(env = process.env, platform = process.platform) {
  if (env.SSH_CONNECTION || env.SSH_TTY) {
    return false;
  }
  if (platform === 'darwin' || platform === 'win32') {
    return true;
  }
  return Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
}

/** `onError` runs when the opener cannot be started, as without `xdg-open`. */
export function openBrowser(url: string, onError: (e: Error) => void) {
  const command =
    process.platform === 'darwin'
      ? 'open'
      : process.platform === 'win32'
        ? 'explorer'
        : 'xdg-open';
  try {
    spawn(command, [url], { detached: true, stdio: 'ignore' })
      .on('error', onError)
      .unref();
  } catch (e) {
    onError(e as Error);
  }
}

const page = (title: string, body: string) =>
  `<!doctype html><html><head><title>${title}</title></head><body style="font-family:system-ui;padding:48px;text-align:center"><h2>${title}</h2><p>${body}</p></body></html>`;

/**
 * Listens on 127.0.0.1 (not `localhost`: the provider ignores the port only for
 * loopback IPs) and resolves with the query of the first /callback request
 * that carries `state`.
 */
async function startLoopback(state: string) {
  let resolveQuery: (query: URLSearchParams) => void;
  const received = new Promise<URLSearchParams>((resolve) => {
    resolveQuery = resolve;
  });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== '/callback') {
      res.writeHead(404).end();
      return;
    }
    // Any page the browser visits can request this port. Only the response to
    // our own authorization request, which carries its state, ends the wait.
    if (url.searchParams.get('state') !== state) {
      res.writeHead(400).end();
      return;
    }
    const failed = url.searchParams.get('error');
    res
      .writeHead(200, { 'Content-Type': 'text/html' })
      .end(
        failed
          ? page(
              'Currents CLI was not authorized',
              `${escape(failed)}. You can close this tab.`
            )
          : page(
              'Currents CLI received the approval',
              'Return to your terminal to see whether the login succeeded. You can close this tab.'
            )
      );
    resolveQuery(url.searchParams);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', (e) =>
      reject(
        new Error(
          `Could not listen on 127.0.0.1 for the answer of the browser: ${e.message}`
        )
      )
    );
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  return {
    redirectUri: `http://127.0.0.1:${port}/callback`,
    received,
    close: () => server.close(),
  };
}

function toCredentials(
  apiUrl: string,
  tokens: TokenResponse,
  previous?: OAuthCredentials
): OAuthCredentials {
  if (!tokens.access_token) {
    throw new Error('The token response has no access token');
  }
  return {
    apiUrl,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token ?? previous?.refreshToken,
    expiresAt: Date.now() + (tokens.expires_in ?? 3600) * 1000,
    scope: tokens.scope ?? previous?.scope,
  };
}

/**
 * The query of `text` when it is the address of the redirect back to
 * `redirectUri` for this login. The sign-in and consent pages carry the same
 * `state` in their address, but no `code` or `error`.
 */
function pastedQuery(text: string, redirectUri: string, state: string) {
  const address = text.trim();
  if (!URL.canParse(address)) return undefined;
  const url = new URL(address);
  const query = url.searchParams;
  return url.pathname === new URL(redirectUri).pathname &&
    query.get('state') === state &&
    (query.has('code') || query.has('error'))
    ? query
    : undefined;
}

/** Loopback authorization code flow with PKCE (RFC 8252, RFC 7636). */
export async function authorize({
  apiUrl,
  onUrl,
  timeoutMs = LOGIN_TIMEOUT_MS,
  onPastedLine,
}: {
  apiUrl: string;
  /** Prints the link, or opens it in the browser. */
  onUrl: (url: string) => void;
  timeoutMs?: number;
  /**
   * Registers a listener for the lines the person pastes. A line is accepted
   * when it is the address the browser was sent to after approving this
   * login; the listener returns false for any other line.
   */
  onPastedLine?: (listener: (line: string) => boolean) => void;
}): Promise<OAuthCredentials> {
  const { metadata, resource } = await discover(apiUrl);
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const state = randomBytes(16).toString('base64url');
  const loopback = await startLoopback(state);

  try {
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: CLIENT_ID,
      redirect_uri: loopback.redirectUri,
      scope: SCOPES,
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      resource,
    });
    const url = `${metadata.authorization_endpoint}?${params}`;
    const pasted = new Promise<URLSearchParams>((resolve) =>
      onPastedLine?.((line) => {
        const query = pastedQuery(line, loopback.redirectUri, state);
        // An address cut short when copied can lose `iss`, the last parameter.
        if (
          query &&
          !query.has('iss') &&
          metadata.authorization_response_iss_parameter_supported
        ) {
          return false;
        }
        if (query) resolve(query);
        return !!query;
      })
    );
    onUrl(url);

    let timer: NodeJS.Timeout | undefined;
    const query = await Promise.race([
      loopback.received,
      pasted,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                'Timed out waiting for approval in the browser. Run "currents login" again.'
              )
            ),
          timeoutMs
        );
      }),
    ]).finally(() => clearTimeout(timer));

    // RFC 9207: a response from another issuer is a mix-up attack, and a
    // server that says it sends `iss` must send it.
    const iss = query.get('iss');
    if (iss !== null && iss !== metadata.issuer) {
      throw new Error(
        `The authorization response came from issuer ${printable(iss)}`
      );
    }
    if (
      iss === null &&
      metadata.authorization_response_iss_parameter_supported
    ) {
      throw new Error(
        `The authorization response has no issuer, which ${printable(metadata.issuer)} sends with every response`
      );
    }
    const error = query.get('error');
    if (error) {
      throw new Error(
        printable(
          `Authorization refused: ${error} ${query.get('error_description') ?? ''}`.trim()
        )
      );
    }
    const code = query.get('code');
    if (!code) {
      throw new Error('The authorization response has no code');
    }

    const tokens = await postForm<TokenResponse>(
      metadata.token_endpoint,
      {
        grant_type: 'authorization_code',
        client_id: CLIENT_ID,
        code,
        redirect_uri: loopback.redirectUri,
        code_verifier: verifier,
        resource,
      },
      [code, verifier]
    );
    return toCredentials(apiUrl, tokens);
  } finally {
    loopback.close();
  }
}

export async function refresh(
  credentials: OAuthCredentials
): Promise<OAuthCredentials> {
  if (!credentials.refreshToken) {
    throw new OAuthLoginError('The login has expired');
  }
  const { metadata, resource } = await discover(credentials.apiUrl);
  const tokens = await postForm<TokenResponse>(
    metadata.token_endpoint,
    {
      grant_type: 'refresh_token',
      client_id: CLIENT_ID,
      refresh_token: credentials.refreshToken,
      resource,
    },
    [credentials.refreshToken]
  );
  return toCredentials(credentials.apiUrl, tokens, credentials);
}

/** False when the server has no revocation endpoint or there is no refresh token. */
export async function revoke(credentials: OAuthCredentials) {
  const { metadata } = await discover(credentials.apiUrl);
  if (!metadata.revocation_endpoint || !credentials.refreshToken) {
    return false;
  }
  await postForm(
    metadata.revocation_endpoint,
    {
      client_id: CLIENT_ID,
      token: credentials.refreshToken,
      token_type_hint: 'refresh_token',
    },
    [credentials.refreshToken]
  );
  return true;
}
