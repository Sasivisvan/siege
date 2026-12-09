// Same-origin API proxy: /api/* -> Express server.
//
// The browser (and Safe Exam Browser) only ever talks to this origin, so there
// is no CORS and the URL SEB hashes into X-SafeExamBrowser-* headers is the
// one the server reconstructs from PUBLIC_BASE_URL. Implemented as a route
// handler (not next.config rewrites) so API_PROXY_TARGET is read at runtime,
// which lets one production build run against any API address.

import type { NextRequest } from 'next/server';

export const dynamic = 'force-dynamic';

const HOP_BY_HOP = new Set(['host', 'connection', 'content-length', 'keep-alive', 'transfer-encoding', 'upgrade']);

async function proxy(req: NextRequest): Promise<Response> {
  const target = (process.env.API_PROXY_TARGET || 'http://localhost:5000').replace(/\/+$/, '');
  const url = new URL(req.url);
  const headers = new Headers();
  req.headers.forEach((value, key) => {
    if (!HOP_BY_HOP.has(key.toLowerCase())) headers.set(key, value);
  });
  headers.set('x-forwarded-host', url.host);
  headers.set('x-forwarded-proto', url.protocol.replace(':', ''));

  const hasBody = !['GET', 'HEAD'].includes(req.method);
  let upstream: Response;
  try {
    upstream = await fetch(`${target}${url.pathname}${url.search}`, {
      method: req.method,
      headers,
      body: hasBody ? await req.arrayBuffer() : undefined,
      redirect: 'manual',
      cache: 'no-store',
    });
  } catch {
    return Response.json({ success: false, error: { message: 'API server unreachable' } }, { status: 502 });
  }

  const out = new Headers();
  upstream.headers.forEach((value, key) => {
    const k = key.toLowerCase();
    if (!HOP_BY_HOP.has(k) && k !== 'content-encoding') out.set(key, value);
  });
  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: out });
}

export const GET = proxy;
export const POST = proxy;
export const PUT = proxy;
export const PATCH = proxy;
export const DELETE = proxy;
export const HEAD = proxy;
