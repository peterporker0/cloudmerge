export interface Env {
  DB: D1Database;
  APP_ENV: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  TOKEN_ENCRYPTION_KEY: string;
  SESSION_SECRET: string;
}

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/api/health') {
      return json({ service: 'cloudmerge-api', status: 'ok', environment: env.APP_ENV });
    }
    if (url.pathname.startsWith('/api/')) {
      return json({ error: 'Not implemented yet', phase: 1 }, 501);
    }
    return json({ error: 'Not found' }, 404);
  },
};
