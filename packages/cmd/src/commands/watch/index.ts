import { Command } from '@commander-js/extra-typings';
import { toApiError } from '../../api';
import { missingKeyHints, sharedConfigKeys } from '../../config/keys';
import { watchRun, type WithApiKey } from '../../services/watch';
import { createLinePrinter } from '../../services/watch/print';
import {
  explainRefusedLogin,
  withLoginRefreshOn401,
} from '../../services/auth';
import { OAuthLoginError } from '../../services/auth/oauth';
import { resolveApiKey } from '../api/request';
import { apiKeyOption, debugOption } from '../options';
import { commandHandler, printLogsToStderr, writeStdout } from '../utils';

/**
 * Beta: registered hidden until the terminal view is ready. Takes a personal
 * access token, an organization API key or the `currents login` token, and
 * needs an API that serves `GET /stream/runs/:runId`.
 */
export const getWatchCommand = () => {
  const command = new Command()
    .name('watch')
    .summary('Follow a run while it runs')
    .description(
      'Print the tests of a run as they finish, from any machine, until the run ends'
    )
    .argument('<run-id>', 'the ID of the run')
    .addOption(apiKeyOption('(required without `currents login`)'))
    .option(
      '--exit-status',
      'exit with 1 when the run does not pass: it failed, was cancelled, timed out, or has no stored status'
    )
    .addOption(debugOption())
    .action((runId, options) =>
      commandHandler(async (opts) => {
        // The lines of the run go to stdout; logs, such as a retried
        // request, go to stderr.
        const printLine = console.log.bind(console);
        printLogsToStderr();
        let fromLogin = false;
        const withApiKey: WithApiKey = async (request) => {
          const resolved = await resolveApiKey(
            opts.apiKey,
            command.getOptionValueSource('apiKey')
          );
          fromLogin = resolved.fromLogin;
          if (!resolved.apiKey) {
            throw new Error(
              `An API key is required: pass ${sharedConfigKeys.apiKey.cli} or set ${sharedConfigKeys.apiKey.env}; ${missingKeyHints.apiKey}`
            );
          }
          if (!resolved.fromLogin) return request(resolved.apiKey);
          let calls = 0;
          let refusedAfterRefresh = false;
          try {
            return await withLoginRefreshOn401(resolved.apiKey, (token) => {
              const afterRefresh = ++calls > 1;
              return request(token).catch((e) => {
                refusedAfterRefresh =
                  afterRefresh && (e as { status?: unknown }).status === 401;
                throw e;
              });
            });
          } catch (e) {
            // A 401 after the refresh: withLoginRefreshOn401 replaces it with
            // an Error that watchRun would retry. A refresh that fails on the
            // network is retried.
            throw refusedAfterRefresh
              ? new OAuthLoginError((e as Error).message)
              : e;
          }
        };
        // The reader of a pipe left, as `| head` does after its lines:
        // nothing more can be printed. With --exit-status the result of the
        // run is not known yet, so the exit code is not 0: 141 is what a
        // process stopped by SIGPIPE returns in a shell.
        const exitOnClosedStdout = (e: NodeJS.ErrnoException) => {
          if (e.code !== 'EPIPE') throw e;
          process.exit(opts.exitStatus ? 141 : 0);
        };
        process.stdout.on('error', exitOnClosedStdout);
        try {
          const status = await watchRun(
            withApiKey,
            runId,
            createLinePrinter(printLine)
          );
          return opts.exitStatus && status !== 'passed' ? 1 : 0;
        } catch (e) {
          // toApiError drops `status`, which explainRefusedLogin reads, so
          // explainRefusedLogin runs first.
          throw toApiError(fromLogin ? explainRefusedLogin(e) : e);
        } finally {
          await writeStdout('').catch(() => {});
          process.stdout.off('error', exitOnClosedStdout);
        }
      }, options)
    );
  return command;
};
