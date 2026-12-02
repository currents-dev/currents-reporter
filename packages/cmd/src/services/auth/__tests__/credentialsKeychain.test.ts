import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleLogin, handleLogout } from '..';
import {
  assertCredentialsWritable,
  deleteCredentials,
  getCredentialsPath,
  OAuthCredentials,
  readCredentials,
  writeCredentials,
} from '../credentials';
import { getKeychain, Keychain, KeychainUnavailableError } from '../keychain';
import { authorize } from '../oauth';

vi.mock('../keychain', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../keychain')>()),
  getKeychain: vi.fn(),
}));

vi.mock('../oauth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../oauth')>()),
  authorize: vi.fn(),
  canOpenBrowser: () => false,
}));

/** An in-memory keychain; `unavailable` makes every call fail. */
let items: Map<string, string>;
let unavailable: string | undefined;
const fakeKeychain: Keychain = {
  name: 'the test keychain',
  get: async (account) => {
    if (unavailable) throw new KeychainUnavailableError(unavailable);
    return items.get(account) ?? null;
  },
  set: async (account, secret) => {
    if (unavailable) throw new KeychainUnavailableError(unavailable);
    items.set(account, secret);
  },
  delete: async (account) => {
    if (unavailable) throw new KeychainUnavailableError(unavailable);
    items.delete(account);
  },
};

const login = (accessToken: string): OAuthCredentials => ({
  apiUrl: 'https://api.example.test',
  accessToken,
  refreshToken: `${accessToken}-rt`,
  expiresAt: Date.now() + 3600_000,
});

const writeFileLogin = (credentials: OAuthCredentials) =>
  fs.writeJson(getCredentialsPath(), { login: credentials });

let configDir: string;

beforeEach(async () => {
  configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'currents-keychain-'));
  vi.stubEnv('CURRENTS_CONFIG_DIR', configDir);
  vi.stubEnv('CURRENTS_CREDENTIALS_STORE', undefined);
  items = new Map();
  unavailable = undefined;
  vi.mocked(getKeychain).mockReturnValue(fakeKeychain);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await fs.remove(configDir);
});

describe('with a keychain', () => {
  it('saves the login in the keychain, named after the file path', async () => {
    expect(await writeCredentials(login('a'))).toEqual({
      location: 'the test keychain',
    });

    expect([...items.keys()]).toEqual([getCredentialsPath()]);
    expect(await fs.pathExists(getCredentialsPath())).toBe(false);
    expect(await readCredentials()).toMatchObject({ accessToken: 'a' });
  });

  it('reads a login saved in the file before, and moves it on the next save', async () => {
    await writeFileLogin(login('old'));

    expect(await readCredentials()).toMatchObject({ accessToken: 'old' });

    await writeCredentials(login('refreshed'));
    expect(await fs.pathExists(getCredentialsPath())).toBe(false);
    expect(await readCredentials()).toMatchObject({ accessToken: 'refreshed' });
  });

  it('prefers the keychain to the file', async () => {
    await writeCredentials(login('keychain'));
    await writeFileLogin(login('file'));

    expect(await readCredentials()).toMatchObject({ accessToken: 'keychain' });
  });

  it('saves the login in the file when the keychain fails, and removes the keychain copy', async () => {
    await writeCredentials(login('old'));
    const set = vi
      .spyOn(fakeKeychain, 'set')
      .mockRejectedValue(new KeychainUnavailableError('locked'));

    expect(await writeCredentials(login('new'))).toEqual({
      location: getCredentialsPath(),
      fileReason: 'the test keychain could not be used (locked)',
    });
    expect(set).toHaveBeenCalled();
    expect(items.size).toBe(0);
    expect((await fs.stat(getCredentialsPath())).mode & 0o777).toBe(0o600);
    expect(await readCredentials()).toMatchObject({ accessToken: 'new' });
  });

  it('reads the file when the keychain cannot be used', async () => {
    await writeFileLogin(login('file'));
    unavailable = 'no D-Bus';

    expect(await readCredentials()).toMatchObject({ accessToken: 'file' });
  });

  it('deletes the login from the keychain and the file', async () => {
    await writeCredentials(login('a'));
    await writeFileLogin(login('b'));

    await deleteCredentials();

    expect(items.size).toBe(0);
    expect(await fs.pathExists(getCredentialsPath())).toBe(false);
  });

  it('does not need a writable directory', async () => {
    const file = path.join(configDir, 'file');
    await fs.writeFile(file, '');
    vi.stubEnv('CURRENTS_CONFIG_DIR', path.join(file, 'currents'));

    await expect(assertCredentialsWritable()).resolves.toBeUndefined();
    unavailable = 'no D-Bus';
    await expect(assertCredentialsWritable()).rejects.toThrow(
      /is not writable \(ENOTDIR\)/
    );
  });
});

describe('without a keychain', () => {
  it('saves the login in the file and says why', async () => {
    vi.mocked(getKeychain).mockReturnValue(null);

    expect(await writeCredentials(login('a'))).toEqual({
      location: getCredentialsPath(),
      fileReason: 'this OS has no keychain the CLI supports',
    });
    expect(await readCredentials()).toMatchObject({ accessToken: 'a' });
  });

  it('uses only the file with CURRENTS_CREDENTIALS_STORE=file', async () => {
    vi.stubEnv('CURRENTS_CREDENTIALS_STORE', 'file');
    const get = vi.spyOn(fakeKeychain, 'get');

    expect(await writeCredentials(login('a'))).toEqual({
      location: getCredentialsPath(),
    });
    expect(await readCredentials()).toMatchObject({ accessToken: 'a' });
    await deleteCredentials();
    expect(get).not.toHaveBeenCalled();
    expect(items.size).toBe(0);
  });
});

describe('currents login', () => {
  beforeEach(() => {
    vi.stubEnv('CURRENTS_REST_API_URL', 'https://api.example.test');
    vi.mocked(authorize).mockResolvedValue(login('new'));
  });

  const output = async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await handleLogin({ browser: false });
    return log.mock.calls.flat().join('\n');
  };

  it('says where it saved the login', async () => {
    expect(await output()).toContain('Credentials saved to the test keychain');
  });

  it('warns when this OS has no keychain', async () => {
    vi.mocked(getKeychain).mockReturnValue(null);

    expect(await output()).toContain(
      `Saved the login in ${getCredentialsPath()}, because this OS has no keychain the CLI supports. Programs that run as your user can read it.`
    );
  });

  it('warns when the keychain cannot be used', async () => {
    unavailable = 'secret-tool is not installed';

    expect(await output()).toContain(
      `Saved the login in ${getCredentialsPath()}, because the test keychain could not be used (secret-tool is not installed).`
    );
  });

  it('does not warn with CURRENTS_CREDENTIALS_STORE=file', async () => {
    vi.stubEnv('CURRENTS_CREDENTIALS_STORE', 'file');

    expect(await output()).toContain(
      `Credentials saved to ${getCredentialsPath()}`
    );
  });
});

describe('cleanup failures', () => {
  it('fails the save when credentials.json cannot be deleted after a keychain save', async () => {
    await writeFileLogin(login('old'));
    vi.spyOn(fakeKeychain, 'set').mockImplementation(
      async (account, secret) => {
        items.set(account, secret);
        // A directory in place of the file: `rm` without `recursive` fails.
        await fs.remove(getCredentialsPath());
        await fs.mkdir(path.join(getCredentialsPath(), 'x'), {
          recursive: true,
        });
      }
    );

    await expect(writeCredentials(login('new'))).rejects.toThrow();
  });

  it('fails the save when the old keychain login cannot be deleted', async () => {
    await writeCredentials(login('old'));
    vi.spyOn(fakeKeychain, 'set').mockRejectedValue(
      new KeychainUnavailableError('read-only')
    );
    vi.spyOn(fakeKeychain, 'delete').mockRejectedValue(
      new KeychainUnavailableError('read-only')
    );

    await expect(writeCredentials(login('new'))).rejects.toThrow(
      'Could not delete the previous login from the test keychain'
    );
    expect(await fs.pathExists(getCredentialsPath())).toBe(false);
  });

  it('says on logout when the keychain could not be checked', async () => {
    unavailable = 'no desktop session to unlock it';
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    await handleLogout();

    const output = log.mock.calls.flat().join('\n');
    expect(output).toContain('Not logged in.');
    expect(output).toContain(
      'A login can remain in the keychain: the test keychain could not be used (no desktop session to unlock it).'
    );
  });
});
