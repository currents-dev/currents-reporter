import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { warn } from '@logger';
import { getProgram } from '../../../bin/program';
import { HttpError } from '../../../http/send';
import { watchRun } from '../../../services/watch';

vi.mock('../../../services/watch', () => ({ watchRun: vi.fn() }));

class ExitError extends Error {
  constructor(public code: number | undefined) {
    super(`exit ${code}`);
  }
}

describe('currents watch', () => {
  let order: string[];
  let stderr: string;

  beforeEach(() => {
    order = [];
    stderr = '';
    vi.spyOn(console, 'log').mockImplementation((line) => {
      order.push(`log ${line}`);
    });
    vi.spyOn(console, 'error').mockImplementation((...args) => {
      stderr += args.join(' ');
    });
    // A pipe calls back after the write has been handed to the reader.
    vi.spyOn(process.stdout, 'write').mockImplementation(((
      chunk: string,
      callback?: () => void
    ) => {
      setImmediate(() => {
        order.push(`flushed ${JSON.stringify(chunk)}`);
        callback?.();
      });
      return false;
    }) as never);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      order.push(`exit ${code}`);
      throw new ExitError(code);
    }) as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const watch = async (...args: string[]) => {
    try {
      await getProgram().parseAsync(['watch', 'run1', '--api-key=a', ...args], {
        from: 'user',
      });
    } catch (e) {
      if (!(e instanceof ExitError)) throw e;
    }
  };

  it('waits for stdout to take the last lines before it exits', async () => {
    vi.mocked(watchRun).mockImplementation(async (_getKey, _runId, emit) => {
      emit({ type: 'runEnd', status: 'passed' });
      return 'passed';
    });
    await watch();
    expect(order.map((line) => line.replace(/\u001b\[\d+m/g, ''))).toEqual([
      'log ',
      'log Run passed: 0 passed, 0 failed, 0 flaky, 0 skipped',
      'flushed ""',
      'exit 0',
    ]);
  });

  it('waits for stdout when the watch fails', async () => {
    vi.mocked(watchRun).mockImplementation(async (_getKey, _runId, emit) => {
      emit({ type: 'runBegin', totalTests: 1, startedAt: 0 });
      throw new Error('ECONNREFUSED');
    });
    await watch();
    expect(order.slice(-2)).toEqual(['flushed ""', 'exit 1']);
  });

  it.each([
    [[], 0],
    [['--exit-status'], 141],
  ])(
    'exits quietly when the reader of stdout leaves, with %o',
    async (args, exitCode) => {
      const listeners = process.stdout.listenerCount('error');
      vi.mocked(watchRun).mockImplementation(async () => {
        const epipe = Object.assign(new Error('write EPIPE'), {
          code: 'EPIPE',
        });
        expect(() => process.stdout.emit('error', epipe)).toThrow(ExitError);
        return undefined;
      });
      await watch(...args);
      expect(order[0]).toBe(`exit ${exitCode}`);
      expect(stderr).toBe('');
      expect(process.stdout.listenerCount('error')).toBe(listeners);
    }
  );

  it('prints the error the REST API answered', async () => {
    vi.mocked(watchRun).mockRejectedValue(
      new HttpError(
        'Request failed with status code 404',
        'ERR_BAD_REQUEST',
        { method: 'get', url: 'v1/runs/run1' },
        {
          status: 404,
          statusText: 'Not Found',
          headers: {},
          data: { status: 'FAILED', error: 'Run not found' },
        }
      )
    );
    await watch();
    expect(stderr).toContain('404: Run not found');
    expect(order.slice(-1)).toEqual(['exit 1']);
  });

  it.each([
    ['passed', ['--exit-status'], 0],
    ['failed', ['--exit-status'], 1],
    ['cancelled', ['--exit-status'], 1],
    [undefined, ['--exit-status'], 1],
    ['failed', [], 0],
  ] as const)(
    'exits with the status of a %s run with %o',
    async (status, args, exitCode) => {
      vi.mocked(watchRun).mockResolvedValue(status);
      await watch(...args);
      expect(order.slice(-1)).toEqual([`exit ${exitCode}`]);
      expect(stderr).toBe('');
    }
  );

  it('prints the run on stdout and logs on stderr', async () => {
    vi.mocked(watchRun).mockImplementation(
      async (_withApiKey, _runId, emit) => {
        warn('Network request failed. Next attempt is in 3s (1/3).');
        emit({ type: 'runEnd', status: 'passed' });
        return 'passed';
      }
    );
    await watch();
    expect(order).toContain(
      'log Run passed: 0 passed, 0 failed, 0 flaky, 0 skipped'
    );
    expect(order.join('\n')).not.toContain('Next attempt');
    expect(stderr).toContain('Next attempt is in 3s');
  });
});
