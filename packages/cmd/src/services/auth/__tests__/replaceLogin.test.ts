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
import { authorize, revoke } from '../oauth';

vi.mock('../oauth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../oauth')>()),
  authorize: vi.fn(),
  revoke: vi.fn(),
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

it('reads a pasted address from the terminal when it opens no browser', async () => {
  const isTTY = process.stdin.isTTY;
  process.stdin.isTTY = true;
  let pasted: string | undefined;
  vi.mocked(authorize).mockImplementation(async ({ pastedRedirect }) => {
    process.stdin.emit('data', '\nhttp://127.0.0.1:1/callback?code=c\n');
    pasted = await pastedRedirect;
    return credentials('new');
  });

  try {
    await handleLogin({ browser: false });
  } finally {
    process.stdin.isTTY = isTTY;
  }

  expect(pasted).toBe('http://127.0.0.1:1/callback?code=c');
});
