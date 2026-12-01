import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { handleLogin } from '..';
import {
  OAuthCredentials,
  readCredentials,
  writeCredentials,
} from '../credentials';
import { authorize, canOpenBrowser, openBrowser, revoke } from '../oauth';

vi.mock('../oauth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../oauth')>()),
  authorize: vi.fn(),
  revoke: vi.fn(),
  canOpenBrowser: vi.fn(),
  openBrowser: vi.fn(),
}));

const credentials = (accessToken: string): OAuthCredentials => ({
  apiUrl: 'https://api.example.test',
  accessToken,
  refreshToken: `${accessToken}-rt`,
  expiresAt: Date.now() + 3600_000,
});

let configDir: string;

beforeEach(async () => {
  configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'currents-login-'));
  vi.stubEnv('CURRENTS_CONFIG_DIR', configDir);
  vi.stubEnv('CURRENTS_REST_API_URL', 'https://api.example.test');
  vi.mocked(authorize).mockResolvedValue(credentials('new'));
  vi.mocked(revoke).mockResolvedValue(true);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  await fs.remove(configDir);
});

it('replaces the stored login without revoking it', async () => {
  await writeCredentials(credentials('old'));

  await handleLogin({ browser: false });

  expect(revoke).not.toHaveBeenCalled();
  expect(await readCredentials()).toMatchObject({ accessToken: 'new' });
});

it('does not print the user and password of the REST API URL', async () => {
  vi.stubEnv('CURRENTS_REST_API_URL', 'https://me:secret@api.example.test');
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});

  await handleLogin({ browser: false });

  const output = log.mock.calls.flat().join('\n');
  expect(output).toContain('Logged in to https://api.example.test');
  expect(output).not.toContain('secret');
});

it('reads pasted lines from the terminal when it opens no browser', async () => {
  const isTTY = process.stdin.isTTY;
  process.stdin.isTTY = true;
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const lines: string[] = [];
  vi.mocked(authorize).mockImplementation(async ({ onPastedLine }) => {
    await new Promise<void>((resolve) => {
      onPastedLine?.((line) => {
        lines.push(line);
        if (line === 'right') resolve();
        return line === 'right';
      });
      process.stdin.emit('data', '\nwrong\nright\n');
    });
    return credentials('new');
  });

  try {
    await handleLogin({ browser: false });
  } finally {
    process.stdin.isTTY = isTTY;
  }

  expect(lines).toEqual(['wrong', 'right']);
  expect(log.mock.calls.flat().join('\n')).toContain(
    'That is not the address of the page shown after approving this login'
  );
});

it('says when it replaces a login for another API', async () => {
  await writeCredentials({
    ...credentials('old'),
    apiUrl: 'https://other.example.test',
  });
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});

  await handleLogin({ browser: false });

  expect(log.mock.calls.flat().join('\n')).toContain(
    'This replaces the stored login for https://other.example.test with one for https://api.example.test.'
  );
});

it('says when it cannot open the browser', async () => {
  vi.mocked(canOpenBrowser).mockReturnValue(true);
  vi.mocked(openBrowser).mockImplementation((_url, onError) =>
    onError(new Error('spawn xdg-open ENOENT'))
  );
  vi.mocked(authorize).mockImplementation(async ({ onUrl }) => {
    onUrl('https://api.example.test/authorize');
    return credentials('new');
  });
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});

  await handleLogin({ browser: true });

  const output = log.mock.calls.flat().join('\n');
  expect(openBrowser).toHaveBeenCalledWith(
    'https://api.example.test/authorize',
    expect.any(Function)
  );
  expect(output).toContain(
    'Could not open a browser (spawn xdg-open ENOENT). Open the link above yourself.'
  );
});

it('offers to paste the address also when it opens the browser', async () => {
  const isTTY = process.stdin.isTTY;
  process.stdin.isTTY = true;
  vi.mocked(canOpenBrowser).mockReturnValue(true);
  vi.mocked(authorize).mockImplementation(async ({ onUrl }) => {
    onUrl('https://api.example.test/authorize');
    return credentials('new');
  });
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});

  try {
    await handleLogin({ browser: true });
  } finally {
    process.stdin.isTTY = isTTY;
  }

  expect(openBrowser).toHaveBeenCalled();
  expect(log.mock.calls.flat().join('\n')).toContain(
    'Copy the address of that page and paste it here.'
  );
});

it('fails before opening the browser when the login cannot be saved', async () => {
  const file = path.join(configDir, 'file');
  await fs.writeFile(file, '');
  vi.stubEnv('CURRENTS_CONFIG_DIR', path.join(file, 'currents'));

  await expect(handleLogin({ browser: false })).rejects.toThrow(
    /is not writable \(ENOTDIR\)/
  );
  expect(authorize).not.toHaveBeenCalled();
});

it('says when CURRENTS_API_KEY will be used instead of the login', async () => {
  vi.stubEnv('CURRENTS_API_KEY', 'env-key');
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});

  await handleLogin({ browser: false });

  expect(log.mock.calls.flat().join('\n')).toContain(
    'CURRENTS_API_KEY is set: `currents api` and `currents run get` use it instead of this login.'
  );
});
