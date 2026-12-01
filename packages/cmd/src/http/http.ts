import { debug as _debug } from '../debug';
import { maskSensitiveFields } from '../lib/credentials';
import { ClientType, getClient, RequestConfig } from './client';
import { handleHTTPError } from './httpErrors';
import { HttpError } from './send';

const debug = _debug.extend('http');

/**
 * `warnOnUnauthorized: false` leaves out the warning for a 401, for a caller
 * that refreshes the stored login and repeats the request.
 */
export async function makeRequest<T = any>(
  clientType: ClientType,
  config: RequestConfig,
  _getClient = getClient,
  { warnOnUnauthorized = true } = {}
) {
  // Outside the try: a client that cannot be made is not a network error.
  const client = _getClient(clientType);
  try {
    const res = await client.request<T>(config);
    debug('network response: %o', {
      ...res,
      // The OIDC exchange answers with the record key.
      data: maskSensitiveFields(res.data, ['access_token']),
      url: config.url,
      method: config.method.toLowerCase(),
    });
    return res;
  } catch (_error) {
    const error = _error as HttpError;
    debug('network error: %o', {
      code: error.code,
      message: error.message,
      url: error.config?.url,
      method: error.config?.method,
      status: error.response?.status,
      headers: error.response?.headers,
      data: error.response?.data,
    });
    if (warnOnUnauthorized || error.response?.status !== 401) {
      handleHTTPError(error);
    }
    throw error;
  }
}
