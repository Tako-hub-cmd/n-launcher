import type { Env } from '../types.js';

export async function handleHealth(_request: Request, _env: Env): Promise<Response> {
  return Response.json({ ok: true, status: 'healthy' });
}
