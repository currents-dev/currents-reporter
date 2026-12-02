import { spawn } from 'child_process';

/** The service name of the keychain items, the same for every login. */
const SERVICE = 'currents-cli';

/**
 * Long enough for the person to answer a macOS prompt, such as the one that
 * unlocks a locked keychain.
 */
const TIMEOUT_MS = 60 * 1000;

/**
 * The longest line, newline included, that `security -i` reads whole. A
 * longer line is split and the item is not saved.
 */
const MAX_SECURITY_LINE = 4095;

/** The keychain cannot be used: the login is stored in a file instead. */
export class KeychainUnavailableError extends Error {}

/** Secrets of the OS keychain, one per account. */
export type Keychain = {
  /** Shown to the person, e.g. "Saved the login in the macOS Keychain". */
  name: string;
  /** Null when the keychain has no item for `account`. */
  get(account: string): Promise<string | null>;
  set(account: string, secret: string): Promise<void>;
  /** Does nothing when the keychain has no item for `account`. */
  delete(account: string): Promise<void>;
};

type RunResult = { code: number | null; stdout: string; stderr: string };

function run(
  command: string,
  args: string[],
  input?: string
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { timeout: TIMEOUT_MS });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', (e: NodeJS.ErrnoException) =>
      reject(
        new KeychainUnavailableError(
          e.code === 'ENOENT' ? `${command} is not installed` : e.message
        )
      )
    );
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

const failed = (command: string, { code, stderr }: RunResult) =>
  new KeychainUnavailableError(
    `${command} failed (${stderr.trim() || `exit code ${code}`})`
  );

/** The exit code of `security` when the keychain has no such item. */
const SECURITY_ITEM_NOT_FOUND = 44;

/**
 * Uses the `security` tool, not a native module: the keychain then lets
 * `/usr/bin/security` read the item, so a new Node.js binary, e.g. after an
 * upgrade, does not make macOS ask for access again.
 */
export const macosKeychain: Keychain = {
  name: 'the macOS Keychain',
  async get(account) {
    const result = await run('/usr/bin/security', [
      'find-generic-password',
      '-s',
      SERVICE,
      '-a',
      account,
      '-w',
    ]);
    if (result.code === SECURITY_ITEM_NOT_FOUND) return null;
    if (result.code !== 0) throw failed('security', result);
    return result.stdout.replace(/\n$/, '');
  },
  async set(account, secret) {
    // Through stdin, because `ps` shows the arguments of a process to every
    // user of the machine. `security -i` reads quoted words like a shell.
    if (/['\n]/.test(account) || /['\n]/.test(secret)) {
      throw new KeychainUnavailableError(
        'The path of the login cannot be used as a keychain account'
      );
    }
    const line = `add-generic-password -U -s ${SERVICE} -a '${account}' -w '${secret}'\n`;
    if (Buffer.byteLength(line) > MAX_SECURITY_LINE) {
      throw new KeychainUnavailableError(
        'The login is too long for the macOS Keychain'
      );
    }
    const result = await run('/usr/bin/security', ['-i'], line);
    // `security -i` exits with 0 also when the command in it fails.
    if (result.code !== 0 || (await macosKeychain.get(account)) !== secret) {
      throw failed('security', result);
    }
  },
  async delete(account) {
    const result = await run('/usr/bin/security', [
      'delete-generic-password',
      '-s',
      SERVICE,
      '-a',
      account,
    ]);
    if (result.code !== 0 && result.code !== SECURITY_ITEM_NOT_FOUND) {
      throw failed('security', result);
    }
  },
};

/**
 * Without a display, as over SSH, an unlock prompt of the keyring cannot be
 * shown, and `secret-tool` waits for it until the timeout.
 */
function runSecretTool(args: string[], input?: string) {
  const env = process.env;
  if (!env.DISPLAY && !env.WAYLAND_DISPLAY) {
    return Promise.reject(
      new KeychainUnavailableError('no desktop session to unlock it')
    );
  }
  return run('secret-tool', args, input);
}

/**
 * `secret-tool` (libsecret) talks to the Secret Service of the desktop, e.g.
 * GNOME Keyring or KWallet. Without a desktop session, as over SSH or in a
 * container, the login is stored in a file.
 */
export const secretServiceKeychain: Keychain = {
  name: 'the Secret Service keyring',
  async get(account) {
    const result = await runSecretTool([
      'lookup',
      'service',
      SERVICE,
      'account',
      account,
    ]);
    // A missing item: exit code 1 and nothing on stderr.
    if (result.code === 1 && !result.stderr.trim()) return null;
    if (result.code !== 0) throw failed('secret-tool', result);
    return result.stdout.replace(/\n$/, '');
  },
  async set(account, secret) {
    const result = await runSecretTool(
      [
        'store',
        '--label',
        'Currents CLI login',
        'service',
        SERVICE,
        'account',
        account,
      ],
      secret
    );
    if (result.code !== 0) throw failed('secret-tool', result);
  },
  async delete(account) {
    const result = await runSecretTool([
      'clear',
      'service',
      SERVICE,
      'account',
      account,
    ]);
    if (result.code !== 0 && !(result.code === 1 && !result.stderr.trim())) {
      throw failed('secret-tool', result);
    }
  },
};

/** Null when this OS has no keychain the CLI supports, e.g. on Windows. */
export function getKeychain(): Keychain | null {
  if (process.platform === 'darwin') return macosKeychain;
  if (process.platform === 'linux') return secretServiceKeychain;
  return null;
}
