import { debug as _debug } from '@debug';
import { removeAuthFromUrl } from '@lib';
import { info, success, warn } from '@logger';
import readline from 'readline';
import { setTimeout as sleep } from 'timers/promises';
import { getAuthHeaders, toApiError } from '../../api';
import { ClientType, getClient } from '../../http/client';
import { sharedConfigKeys } from '../../config/keys';
import { requireRestAPIBaseUrl } from '../../http/httpConfig';
import { isHttpError } from '../../http/send';
import { printable } from '../../lib/printable';
import {
  assertCredentialsWritable,
  deleteCredentials,
  describeCredentialsLocation,
  OAuthCredentials,
  readCredentials,
  SavedCredentials,
  writeCredentials,
} from './credentials';
import {
  authorize,
  canOpenBrowser,
  OAuthLoginError,
  openBrowser,
  refresh,
  revoke,
} from './oauth';

const debug = _debug.extend('auth');

const REFRESH_MARGIN_MS = 60 * 1000;
const REFUSED_REFRESH_RETRY_MS = 1000;

const getApiUrl = () => requireRestAPIBaseUrl().replace(/\/+$/, '');

const REFUSED_LOGIN =
  'The API refused the stored login: it was revoked or has expired. Run "currents login" again.';

/**
 * For an error of a request made with the stored login. A 401 before the
 * access token expires means the login was revoked on the server, for example
 * from the dashboard or by `currents logout` on another machine.
 */
export function explainRefusedLogin(e: unknown) {
  return (e as { status?: unknown } | null)?.status === 401
    ? new Error(REFUSED_LOGIN)
    : e;
}

/**
 * Null when the stored login is for another REST API: the token of one
 * installation is not sent to another.
 */
async function readLoginForRestApi() {
  const credentials = await readCredentials();
  if (!credentials) {
    return null;
  }
  const storedOrigin = new URL(credentials.apiUrl).origin;
  const restOrigin = new URL(requireRestAPIBaseUrl()).origin;
  if (storedOrigin !== restOrigin) {
    warn(
      `The stored login is for ${storedOrigin}, not ${restOrigin}. Run "currents login" to replace it with a login for ${restOrigin}.`
    );
    return null;
  }
  return credentials;
}

const expiresSoon = (credentials: OAuthCredentials) =>
  credentials.expiresAt - Date.now() <= REFRESH_MARGIN_MS;

/**
 * The refresh rotates the refresh token on the server. If the new one is not
 * saved, the next command sends the old one, and Better Auth answers by
 * deleting every `currents-cli` token of the user.
 */
async function refreshAndStore(credentials: OAuthCredentials) {
  await assertCredentialsWritable();
  const refreshed = await refresh(credentials);
  try {
    await writeCredentials(refreshed);
  } catch (e) {
    // Without the old token in the file, the next command cannot send it.
    const deleted = await deleteCredentials().then(
      () => true,
      () => false
    );
    warn(
      `Could not save the refreshed login: ${(e as Error).message}. ${
        deleted
          ? 'Run "currents login" again before the next command.'
          : `Delete ${describeCredentialsLocation()} and run "currents login" again before the next command: the login in it no longer works, and using it logs out every currents-cli login of your user.`
      }`
    );
  }
  return refreshed;
}

/** Refreshes `credentials`, and tries once more when the API refuses it. */
async function refreshLogin(
  credentials: OAuthCredentials
): Promise<OAuthCredentials | null> {
  let refused: OAuthLoginError;
  try {
    return await refreshAndStore(credentials);
  } catch (e) {
    if (!(e instanceof OAuthLoginError)) throw e;
    refused = e;
  }
  if (credentials.refreshToken) {
    // When another command refreshed the same token a moment earlier, the API
    // refuses this refresh until it has stored the answer it repeats for the
    // same token, which takes milliseconds. By then that command may also
    // have stored the new login.
    await sleep(REFUSED_REFRESH_RETRY_MS);
    const current = await readLoginForRestApi();
    if (current?.refreshToken !== credentials.refreshToken) {
      return current;
    }
    try {
      return await refreshAndStore(credentials);
    } catch (e) {
      if (!(e instanceof OAuthLoginError)) throw e;
      refused = e;
    }
  }
  // Every later command would send the refused token again, and Better Auth
  // answers a rotated one by deleting every `currents-cli` token of the user.
  const stored = await readCredentials().catch(() => null);
  if (stored && stored.refreshToken === credentials.refreshToken) {
    await deleteCredentials().catch(() => {});
  }
  throw new OAuthLoginError(
    `The stored login has expired or was revoked (${refused.message}). Run "currents login" again.`
  );
}

/**
 * The stored login for the REST API in use, refreshed when its access token
 * expires within a minute. Null when there is no login for that API.
 */
export async function getLoginCredentials(): Promise<OAuthCredentials | null> {
  const credentials = await readLoginForRestApi();
  return credentials && expiresSoon(credentials)
    ? refreshLogin(credentials)
    : credentials;
}

/**
 * Runs `request` with the access token of the stored login. On a 401 it
 * refreshes the login and runs `request` once more: the API checks the expiry
 * by its own clock, and the clock here can run behind, as in a VM after
 * sleep. A second 401 means the login was revoked.
 */
export async function withLoginRefreshOn401<T>(
  accessToken: string,
  request: (accessToken: string) => Promise<T>
): Promise<T> {
  try {
    return await request(accessToken);
  } catch (e) {
    if ((e as { status?: unknown } | null)?.status !== 401) throw e;
    debug('The API refused the stored login, refreshing it');
  }
  const stored = await readLoginForRestApi();
  const refreshed = stored && (await refreshLogin(stored));
  if (!refreshed) {
    throw new Error(REFUSED_LOGIN);
  }
  try {
    return await request(refreshed.accessToken);
  } catch (e) {
    throw explainRefusedLogin(e);
  }
}

/**
 * The replaced login is not revoked. If its refresh token was already rotated,
 * for example when the response to a refresh was lost, Better Auth answers a
 * revocation of it by deleting every `currents-cli` token of the user: the new
 * login and the logins on other machines. The replaced refresh token expires
 * on its own.
 */
export async function handleLogin({
  browser,
  timeoutSeconds,
}: {
  browser: boolean;
  timeoutSeconds?: number;
}) {
  const apiUrl = getApiUrl();
  // Before the browser opens: tokens the server issued and the CLI cannot
  // save would stay valid on the server.
  await assertCredentialsWritable();
  const previous = await readCredentials().catch(() => null);
  if (previous && new URL(previous.apiUrl).origin !== new URL(apiUrl).origin) {
    warn(
      `This replaces the stored login for ${new URL(previous.apiUrl).origin} with one for ${new URL(apiUrl).origin}.`
    );
  }
  const useBrowser = browser && canOpenBrowser();
  let saved: SavedCredentials;
  // Over SSH, or when the browser cannot be opened here, the browser runs on
  // another machine and cannot reach the listener on 127.0.0.1, so the person
  // pastes the address instead.
  const prompt = process.stdin.isTTY
    ? readline.createInterface({ input: process.stdin })
    : undefined;
  const pasteHint = prompt
    ? '\nIf the browser is on another machine, the page it shows after the approval does not load. Copy the address of that page and paste it here.'
    : '';
  try {
    const credentials = await authorize({
      apiUrl,
      timeoutMs: timeoutSeconds ? timeoutSeconds * 1000 : undefined,
      onPastedLine:
        prompt &&
        ((accept) =>
          prompt.on('line', (line) => {
            if (line.trim() && !accept(line)) {
              warn(
                'That is not the address of the page shown after approving this login. Paste it again.'
              );
            }
          })),
      onUrl: (url) => {
        info(
          `${useBrowser ? 'Opening' : 'Open'} this link to log in to Currents:\n\n  ${printable(url)}\n\nWaiting for approval in the browser…${pasteHint}`
        );
        if (useBrowser) {
          openBrowser(url, (e) =>
            warn(
              `Could not open a browser (${e.message}). Open the link above yourself.`
            )
          );
        }
      },
    });
    saved = await writeCredentials(credentials);
  } finally {
    prompt?.close();
  }
  success(`Logged in to ${removeAuthFromUrl(apiUrl)}`);
  if (saved.fileReason) {
    warn(
      `Saved the login in ${saved.location}, because ${saved.fileReason}. Programs that run as your user can read it.`
    );
  } else {
    info(`Credentials saved to ${saved.location}`);
  }
  warnIfApiKeySet();
}

/** A project .env often sets CURRENTS_API_KEY, which wins over the login. */
function warnIfApiKeySet() {
  const { env } = sharedConfigKeys.apiKey;
  if (process.env[env]?.trim()) {
    warn(
      `${env} is set: \`currents api\` and \`currents run get\` use it instead of this login.`
    );
  }
}

/**
 * Revokes the stored refresh token, so that a copy of the login stops
 * working. If that token was already rotated (a refresh whose response was
 * lost), Better Auth answers by deleting every `currents-cli` token of the
 * user, also on other machines. The CLI cannot tell: a public client cannot
 * introspect a token.
 *
 * The login is deleted also when the revocation fails. Keeping it for a retry
 * would send a token the server may have revoked already, with the same
 * result.
 */
export async function handleLogout() {
  const credentials = await readCredentials();
  if (!credentials) {
    // A file that is not JSON can still hold a token.
    const keychainError = await deleteCredentials();
    info('Not logged in.');
    warnIfKeychainNotChecked(keychainError);
    return;
  }
  let revoked = false;
  try {
    revoked = await revoke(credentials);
  } catch (e) {
    warn(`Could not revoke the login on the server: ${(e as Error).message}`);
  }
  const keychainError = await deleteCredentials();
  success('Logged out.');
  if (!revoked) {
    info('The login was not revoked on the server; it expires on its own.');
  }
  warnIfKeychainNotChecked(keychainError);
}

function warnIfKeychainNotChecked(keychainError: string | undefined) {
  if (keychainError) {
    warn(
      `A login can remain in the keychain: ${keychainError}. Run "currents logout" again where the keychain can be used, e.g. in a desktop session.`
    );
  }
}

type Organization = {
  orgId: string;
  name: string | null;
  role: string;
  current: boolean;
};

async function getOrganizations(accessToken: string) {
  const res = await getClient(ClientType.REST_API).request<{
    data: Organization[];
  }>({
    method: 'GET',
    url: 'v1/me/organizations',
    headers: getAuthHeaders({ apiKey: accessToken }),
  });
  return res.data.data;
}

export async function handleWhoami() {
  const credentials = await getLoginCredentials();
  if (!credentials) {
    throw new Error(
      `Not logged in to ${removeAuthFromUrl(getApiUrl())}. Run "currents login" first.`
    );
  }
  let organizations: Organization[];
  try {
    organizations = await withLoginRefreshOn401(
      credentials.accessToken,
      getOrganizations
    );
  } catch (e) {
    throw isHttpError(e) ? toApiError(e) : e;
  }
  const org = organizations.find((o) => o.current);
  const lines = [
    `API:          ${removeAuthFromUrl(credentials.apiUrl)}`,
    `Organization: ${org ? `${org.name ?? '(no name)'} (${org.orgId}), ${org.role}` : '(unknown)'}`,
    `Scopes:       ${credentials.scope ?? '(unknown)'}`,
  ];
  lines.forEach((line) => info(printable(line)));
  warnIfApiKeySet();
}
