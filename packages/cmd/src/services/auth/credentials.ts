import { randomBytes } from 'crypto';
import { constants } from 'fs';
import {
  access,
  chmod,
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'fs/promises';
import os from 'os';
import path from 'path';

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
export async function readCredentials(): Promise<OAuthCredentials | null> {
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
  let login: Partial<OAuthCredentials> | undefined;
  try {
    login = (JSON.parse(content) as CredentialsFile | null)?.login;
  } catch {
    return null;
  }
  return isLogin(login) ? login : null;
}

/**
 * Written to a temporary file and renamed over the old one, so a command
 * reading the file at the same time sees the old login or the new one, never
 * part of either.
 */
export async function writeCredentials(login: OAuthCredentials) {
  const file = getCredentialsPath();
  const dir = path.dirname(file);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  // `mode` applies only to the directories `mkdir` creates. A directory of
  // another user, such as a shared volume, keeps its mode: chmod would fail.
  if ((await stat(dir)).uid === process.getuid?.()) {
    await chmod(dir, 0o700);
  }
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

/**
 * Creates the directory of credentials.json, and throws when the file cannot
 * be replaced there, as when the directory is mounted read-only.
 */
export async function assertCredentialsWritable() {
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

export async function deleteCredentials() {
  await rm(getCredentialsPath(), { force: true });
}
