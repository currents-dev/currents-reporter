import { debug as _debug } from '../debug';
import { makeRequest } from '../http';
import { ClientType, getClient } from '../http/client';
import { getAuthHeaders } from './auth';

const debug = _debug.extend('api');

export type GetRunParams = {
  projectId: string;
  ciBuildId?: string;
  branch?: string;
  tag?: string[];
  pwLastRun?: boolean;
};

export type GetRunResponse<
  T = {
    pwLastRun?: unknown;
  },
> = {
  data: T;
  status: 'OK';
};

export async function getRun(
  apiKey: string,
  params: GetRunParams,
  { warnOnUnauthorized = true } = {}
) {
  try {
    debug('Run params: %o', params);

    return await makeRequest<GetRunResponse>(
      ClientType.REST_API,
      {
        url: `v1/runs/find`,
        params,
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          ...getAuthHeaders({ apiKey }),
        },
      },
      getClient,
      { warnOnUnauthorized }
    ).then((res) => res.data);
  } catch (err) {
    debug('Failed to obtain run data:', err);
    throw err;
  }
}
