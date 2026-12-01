import { debug } from '@debug';
import { ensurePathExists } from '@lib';
import { writeFile } from 'fs/promises';
import { getRun } from '../../api';
import {
  APICommandConfig,
  APIGetRunCommandConfig,
  getAPIGetRunCommandConfig,
} from '../../config/api';
import { info } from '../../logger';
import { withLoginRefreshOn401 } from '../auth';

/** `withStoredLogin`: the API key is the access token of `currents login`. */
export async function handleGetRun({ withStoredLogin = false } = {}) {
  try {
    const config = getAPIGetRunCommandConfig();
    if (!config) {
      throw new Error('Config is missing!');
    }

    const params = config.ciBuildId
      ? {
          projectId: config.projectId,
          ciBuildId: config.ciBuildId,
          pwLastRun: config.pwLastRun,
        }
      : {
          projectId: config.projectId,
          branch: config.branch,
          tag: config.tag,
          pwLastRun: config.pwLastRun,
        };

    const result = withStoredLogin
      ? await withLoginRefreshOn401(config.apiKey, (apiKey) =>
          getRun(apiKey, params, { warnOnUnauthorized: false })
        )
      : await getRun(config.apiKey, params);
    if (config.pwLastRun && !result.data.pwLastRun) {
      // Printing the whole run instead would give Playwright a .last-run.json
      // it cannot read.
      throw new Error(
        'The API answered without the status and failed tests of the run (pwLastRun). Nothing was written.'
      );
    }
    await handleOutput(
      config.pwLastRun ? result.data.pwLastRun : result.data,
      config
    );
  } catch (e) {
    debug('Failed to get run data');
    throw e;
  }
}

async function handleOutput(
  result: unknown,
  config: APICommandConfig & APIGetRunCommandConfig
) {
  const data = JSON.stringify(result, null, 2);

  if (config.output) {
    await ensurePathExists(config.output);
    await writeFile(config.output, data, 'utf-8');
    info(`Successfully written to ${config.output}`);
  } else {
    process.stdout.write(data + '\n');
  }
}
