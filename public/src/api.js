const origin = 'https://api-v2.appdeploy.ai/app/dek450-owner-dashboard-2p5vp7';

async function request(method, route, config = {}, body) {
  const headers = new Headers(config.headers);
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  const response = await fetch(origin + route, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
    credentials: 'include',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    const details = await response.json().catch(() => ({}));
    throw Object.assign(new Error(typeof details.error === 'string' ? details.error : 'The request failed. Please retry.'), { status: response.status });
  }
  return { data: await response.json() };
}

export const api = {
  get: (path, config) => request('GET', path, config),
  post: (path, body, config) => request('POST', path, config, body),
  delete: (path, config) => request('DELETE', path, config),
};
