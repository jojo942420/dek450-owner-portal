import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const files = new Map([
  ['/', ['public/index.html', 'text/html; charset=utf-8']],
  ...['grid', 'package', 'clipboard', 'bar-chart-2', 'activity', 'users', 'settings', 'globe', 'log-out'].map(name => [
    '/src/icons/' + name + '.svg', ['public/src/icons/' + name + '.svg', 'image/svg+xml'],
  ]),
  ['/src/owner.css', ['public/src/owner.css', 'text/css; charset=utf-8']],
  ...['main', 'api', 'owner', 'model', 'checkout', 'management', 'assistant-admin'].map(name => [
    '/src/' + name + '.js', ['public/src/' + name + '.js', 'text/javascript; charset=utf-8'],
  ]),
]);
const headers = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Strict-Transport-Security': 'max-age=31536000',
};

createServer(async (request, response) => {
  const method = request.method;
  if (method !== 'GET' && method !== 'HEAD') {
    response.writeHead(405, { ...headers, Allow: 'GET, HEAD' }).end();
    return;
  }
  const path = request.url?.split('?', 1)[0];
  const file = files.get(path);
  if (!file) {
    response.writeHead(404, headers).end();
    return;
  }
  try {
    const source = await readFile(new URL(file[0], import.meta.url));
    response.writeHead(200, { ...headers, 'Content-Type': file[1], 'Content-Length': source.length });
    response.end(method === 'HEAD' ? undefined : source);
  } catch {
    response.writeHead(503, headers).end();
  }
}).listen(Number(process.env.PORT || 8080), '0.0.0.0');
