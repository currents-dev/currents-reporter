import { EventEmitter } from 'events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  KeychainUnavailableError,
  macosKeychain,
  secretServiceKeychain,
} from '../keychain';

type Call = { command: string; args: string[]; input?: string };
type Answer =
  | { code: number; stdout?: string; stderr?: string }
  | { error: NodeJS.ErrnoException };

const calls: Call[] = [];
let answers: Answer[] = [];

vi.mock('child_process', () => ({
  spawn: (command: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      stdin: Object.assign(new EventEmitter(), {
        end: (input?: string) => {
          calls.push({ command, args, input });
          const answer = answers.shift() ?? { code: 0 };
          setImmediate(() => {
            if ('error' in answer) {
              child.emit('error', answer.error);
              return;
            }
            if (answer.stdout) child.stdout.emit('data', answer.stdout);
            if (answer.stderr) child.stderr.emit('data', answer.stderr);
            child.emit('close', answer.code);
          });
        },
      }),
    });
    return child;
  },
}));

afterEach(() => {
  calls.length = 0;
  answers = [];
  vi.unstubAllEnvs();
});

describe('macOS Keychain', () => {
  it('reads the item of the account', async () => {
    answers = [{ code: 0, stdout: 'secret\n' }];

    expect(await macosKeychain.get('/home/me/credentials.json')).toBe('secret');
    expect(calls[0].args).toEqual([
      'find-generic-password',
      '-s',
      'currents-cli',
      '-a',
      '/home/me/credentials.json',
      '-w',
    ]);
  });

  it('returns null when there is no item', async () => {
    answers = [{ code: 44, stderr: 'could not be found' }];

    expect(await macosKeychain.get('a')).toBeNull();
  });

  it('cannot be used when security fails', async () => {
    answers = [{ code: 36, stderr: 'User interaction is not allowed.' }];

    await expect(macosKeychain.get('a')).rejects.toThrow(
      new KeychainUnavailableError(
        'security failed (User interaction is not allowed.)'
      )
    );
  });

  it('passes the secret on stdin, not in the arguments', async () => {
    answers = [{ code: 0 }, { code: 0, stdout: 'c2VjcmV0\n' }];

    await macosKeychain.set('/a b/credentials.json', 'c2VjcmV0');

    expect(calls[0]).toEqual({
      command: '/usr/bin/security',
      args: ['-i'],
      input:
        "add-generic-password -U -s currents-cli -a '/a b/credentials.json' -w 'c2VjcmV0'\n",
    });
  });

  it('cannot be used when the item reads back different', async () => {
    // `security -i` exits with 0 when the command in it fails.
    answers = [{ code: 0 }, { code: 0, stdout: 'old\n' }];

    await expect(macosKeychain.set('a', 'new')).rejects.toBeInstanceOf(
      KeychainUnavailableError
    );
  });

  it('cannot store an account with a quote, or a line too long', async () => {
    await expect(macosKeychain.set("/it's/x", 's')).rejects.toBeInstanceOf(
      KeychainUnavailableError
    );
    await expect(macosKeychain.set('a', 'x'.repeat(4096))).rejects.toThrow(
      'too long'
    );
    expect(calls).toEqual([]);
  });

  it('deletes the item, also when there is none', async () => {
    answers = [{ code: 0 }, { code: 44 }];

    await macosKeychain.delete('a');
    await macosKeychain.delete('a');

    expect(calls[0].args).toEqual([
      'delete-generic-password',
      '-s',
      'currents-cli',
      '-a',
      'a',
    ]);
  });
});

describe('Secret Service keyring', () => {
  beforeEach(() => {
    vi.stubEnv('DISPLAY', ':0');
    vi.stubEnv('WAYLAND_DISPLAY', undefined);
  });

  it('cannot be used without a display, which an unlock prompt needs', async () => {
    vi.stubEnv('DISPLAY', undefined);

    await expect(secretServiceKeychain.get('a')).rejects.toThrow(
      new KeychainUnavailableError('no desktop session to unlock it')
    );
    expect(calls).toEqual([]);
  });

  it('reads the item of the account', async () => {
    answers = [{ code: 0, stdout: 'secret' }];

    expect(await secretServiceKeychain.get('a')).toBe('secret');
    expect(calls[0]).toMatchObject({
      command: 'secret-tool',
      args: ['lookup', 'service', 'currents-cli', 'account', 'a'],
    });
  });

  it('returns null when there is no item', async () => {
    answers = [{ code: 1 }];

    expect(await secretServiceKeychain.get('a')).toBeNull();
  });

  it('cannot be used without a Secret Service', async () => {
    answers = [
      { code: 1, stderr: 'Cannot autolaunch D-Bus without X11 $DISPLAY' },
    ];

    await expect(secretServiceKeychain.get('a')).rejects.toBeInstanceOf(
      KeychainUnavailableError
    );
  });

  it('cannot be used when secret-tool is not installed', async () => {
    answers = [
      { error: Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }) },
    ];

    await expect(secretServiceKeychain.get('a')).rejects.toThrow(
      new KeychainUnavailableError('secret-tool is not installed')
    );
  });

  it('passes the secret on stdin', async () => {
    await secretServiceKeychain.set('a', 'secret');

    expect(calls[0]).toEqual({
      command: 'secret-tool',
      args: [
        'store',
        '--label',
        'Currents CLI login',
        'service',
        'currents-cli',
        'account',
        'a',
      ],
      input: 'secret',
    });
  });

  it('cannot be used when storing fails', async () => {
    answers = [
      { code: 1, stderr: 'Cannot create an item in a locked collection' },
    ];

    await expect(secretServiceKeychain.set('a', 's')).rejects.toBeInstanceOf(
      KeychainUnavailableError
    );
  });
});
