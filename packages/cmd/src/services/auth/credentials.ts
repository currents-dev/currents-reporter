import { randomBytes } from 'crypto';
import { constants } from 'fs';
import { access, mkdir, readFile, rename, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';
import { getKeychain, KeychainUnavailableError } from './keychain';

/** The tokens of `currents login`. */
export type OAuthCredentials = {
  /** The REST API the tokens are for. */
  apiUrl: string;
  accessToken: string;
  refreshToken?: string;
  /** Epoch milliseconds. */
  expiresAt: number;
  scope?: string;
};

type CredentialsFile = { login?: OAuthCredentials };

/**
 * An empty or relative value is ignored, as the XDG Base Directory spec does
 * for XDG_CONFIG_HOME: a relative one would give each working directory its
 * own login.
 */
const absoluteDirFromEnv = (name: string) => {
  const dir = process.env[name];
  return dir && path.isAbsolute(dir) ? dir : undefined;
};

export const getCredentialsPath = () =>
  path.join(
    absoluteDirFromEnv('CURRENTS_CONFIG_DIR') ??
      path.join(
        absoluteDirFromEnv('XDG_CONFIG_HOME') ??
          path.join(os.homedir(), '.config'),
        'currents'
      ),
    'credentials.json'
  );

const isLogin = (
  login: Partial<OAuthCredentials> | undefined
): login is OAuthCredentials =>
  typeof login?.apiUrl === 'string' &&
  URL.canParse(login.apiUrl) &&
  typeof login.accessToken === 'string' &&
  typeof login.expiresAt === 'number';

export class CredentialsReadError extends Error {}

/** Null when there is no file, or it does not hold a login. */
async function readCredentialsFile(): Promise<OAuthCredentials | null> {
  const file = getCredentialsPath();
  let content: string;
  try {
    content = await readFile(file, 'utf-8');
  } catch (e) {
    const { code, message } = e as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return null;
    }
    throw new CredentialsReadError(
      `Could not read the login in ${file}: ${code ?? message}`
    );
  }
  return parseLogin(content);
}

function parseLogin(content: string) {
  let login: Partial<OAuthCredentials> | undefined;
  try {
    login = (JSON.parse(content) as CredentialsFile | null)?.login;
  } catch {
    return null;
  }
  return isLogin(login) ? login : null;
}

/**
 * CURRENTS_CREDENTIALS_STORE=file stores the login in the file also when the
 * OS has a keychain.
 */
const getKeychainInUse = () =>
  process.env.CURRENTS_CREDENTIALS_STORE === 'file' ? null : getKeychain();

/**
 * The keychain item of a login is named after the path of credentials.json,
 * so that each CURRENTS_CONFIG_DIR keeps its own login, as with the file.
 */
const getKeychainAccount = getCredentialsPath;

// Base64, because `security -i` reads quoted words and macOS prints a secret
// with non-ASCII characters in hex.
const encodeLogin = (login: OAuthCredentials) =>
  Buffer.from(JSON.stringify({ login } satisfies CredentialsFile)).toString(
    'base64'
  );
const decodeLogin = (secret: string) =>
  parseLogin(Buffer.from(secret, 'base64').toString('utf-8'));

/**
 * The login from the keychain, or else from credentials.json: a login saved
 * before the CLI used the keychain, or when the keychain could not be used.
 * Null when there is none.
 */
export async function readCredentials(): Promise<OAuthCredentials | null> {
  const keychain = getKeychainInUse();
  if (keychain) {
    try {
      const secret = await keychain.get(getKeychainAccount());
      if (secret !== null) {
        return decodeLogin(secret);
      }
    } catch (e) {
      if (!(e instanceof KeychainUnavailableError)) throw e;
    }
  }
  return readCredentialsFile();
}

export type SavedCredentials = {
  /** Where the login is, e.g. "the macOS Keychain" or a path. */
  location: string;
  /** Why the login is in credentials.json though the OS may have a keychain. */
  fileReason?: string;
};

/**
 * Saves the login in the keychain, and in credentials.json when the keychain
 * cannot be used.
 *
 * After a refresh, a stale copy of the login anywhere holds a rotated refresh
 * token, which a later command could send. So a login saved in the keychain
 * deletes credentials.json, and one saved in the file deletes the keychain
 * item.
 */
export async function writeCredentials(
  login: OAuthCredentials
): Promise<SavedCredentials> {
  const keychain = getKeychainInUse();
  if (!keychain) {
    await writeCredentialsFile(login);
    return {
      location: getCredentialsPath(),
      fileReason:
        process.env.CURRENTS_CREDENTIALS_STORE === 'file'
          ? undefined
          : 'this OS has no keychain the CLI supports',
    };
  }
  let fileReason: string;
  try {
    await keychain.set(getKeychainAccount(), encodeLogin(login));
    await rm(getCredentialsPath(), { force: true });
    return { location: keychain.name };
  } catch (e) {
    if (!(e instanceof KeychainUnavailableError)) throw e;
    fileReason = `${keychain.name} could not be used (${e.message})`;
  }
  await writeCredentialsFile(login);
  // A keychain that cannot be read either does not matter: readCredentials
  // then reads the file.
  await keychain.delete(getKeychainAccount()).catch(() => {});
  if ((await keychain.get(getKeychainAccount()).catch(() => null)) !== null) {
    await rm(getCredentialsPath(), { force: true });
    throw new Error(
      `Could not delete the previous login from ${keychain.name}, which commands would use instead of the new one`
    );
  }
  return { location: getCredentialsPath(), fileReason };
}

/**
 * Written to a temporary file and renamed over the old one, so a command
 * reading the file at the same time sees the old login or the new one, never
 * part of either.
 */
async function writeCredentialsFile(login: OAuthCredentials) {
  const file = getCredentialsPath();
  const dir = path.dirname(file);
  // `mode` applies only to the directories `mkdir` creates. An existing one,
  // such as a directory shared with a team, keeps its mode; the file is 0600.
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const content: CredentialsFile = { login };
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(content, null, 2), {
      mode: 0o600,
      flag: 'wx',
    });
    await rename(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

/** Where a login can be, for a message that asks to delete it. */
export function describeCredentialsLocation() {
  const keychain = getKeychainInUse();
  return keychain
    ? `${getCredentialsPath()} and the "currents-cli" item in ${keychain.name}`
    : getCredentialsPath();
}

/**
 * Throws when the login cannot be saved: the keychain cannot be used and
 * credentials.json cannot be replaced, as when its directory is mounted
 * read-only. Creates the directory of credentials.json.
 */
export async function assertCredentialsWritable() {
  const keychain = getKeychainInUse();
  if (keychain) {
    try {
      await keychain.get(getKeychainAccount());
      return;
    } catch (e) {
      if (!(e instanceof KeychainUnavailableError)) throw e;
    }
  }
  const dir = path.dirname(getCredentialsPath());
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await access(dir, constants.W_OK);
  } catch (e) {
    throw new Error(
      `${dir} is not writable (${(e as NodeJS.ErrnoException).code}), so the login cannot be saved in it. Make it writable, or use an API key.`
    );
  }
}

/**
 * Deletes the login from the keychain and from credentials.json. Returns why
 * the keychain could not be used, as over SSH: a login can remain in it.
 */
export async function deleteCredentials(): Promise<string | undefined> {
  const keychain = getKeychainInUse();
  let keychainError: string | undefined;
  if (keychain) {
    await keychain.delete(getKeychainAccount()).catch((e) => {
      if (!(e instanceof KeychainUnavailableError)) throw e;
      keychainError = `${keychain.name} could not be used (${e.message})`;
    });
  }
  await rm(getCredentialsPath(), { force: true });
  return keychainError;
}
