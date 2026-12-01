import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { pool } from './db.js';
import { authenticate } from './auth.js';
import { removeWatcher } from './ws.js';

const uuid = z.string().uuid();
const LIMIT = (max: number) => ({ rateLimit: { max, timeWindow: '1 minute' } });

export function registerSocialRoutes(app: FastifyInstance): void {
  app.put('/api/profile', { config: LIMIT(10) }, async (req, reply) => {
    const uid = await authenticate(req, reply);
    if (!uid) return;
    const body = z
      .object({
        displayName: z.string().trim().max(40),
        bio: z.string().trim().max(140).optional(),
      })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid input' });
    if (body.data.bio !== undefined) {
      await pool.query('UPDATE users SET display_name=$1, bio=$2 WHERE id=$3', [body.data.displayName, body.data.bio, uid]);
    } else {
      await pool.query('UPDATE users SET display_name=$1 WHERE id=$2', [body.data.displayName, uid]);
    }
    return { ok: true };
  });

  app.get('/api/blocks', { config: LIMIT(30) }, async (req, reply) => {
    const uid = await authenticate(req, reply);
    if (!uid) return;
    const { rows } = await pool.query('SELECT blocked FROM blocks WHERE blocker=$1', [uid]);
    return { ids: rows.map((r) => r.blocked as string) };
  });

  app.post('/api/blocks/:id', { config: LIMIT(30) }, async (req, reply) => {
    const uid = await authenticate(req, reply);
    if (!uid) return;
    const id = uuid.safeParse((req.params as { id: string }).id);
    if (!id.success || id.data === uid) return reply.code(400).send({ error: 'invalid input' });
    try {
      await pool.query('INSERT INTO blocks (blocker, blocked) VALUES ($1,$2) ON CONFLICT DO NOTHING', [uid, id.data]);
    } catch (e) {
      if ((e as { code?: string }).code === '23503') return reply.code(404).send({ error: 'not found' });
      throw e;
    }
    removeWatcher(uid, id.data);
    removeWatcher(id.data, uid);
    return { ok: true };
  });

  app.delete('/api/blocks/:id', { config: LIMIT(30) }, async (req, reply) => {
    const uid = await authenticate(req, reply);
    if (!uid) return;
    const id = uuid.safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: 'invalid input' });
    await pool.query('DELETE FROM blocks WHERE blocker=$1 AND blocked=$2', [uid, id.data]);
    return { ok: true };
  });

  app.post('/api/reports', { config: LIMIT(5) }, async (req, reply) => {
    const uid = await authenticate(req, reply);
    if (!uid) return;
    const body = z
      .object({
        reportedId: uuid,
        reason: z.enum(['spam', 'harassment', 'impersonation', 'other']),
        details: z.string().max(500).default(''),
        evidence: z.string().max(4000).optional(),
      })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid input' });
    const b = body.data;
    try {
      await pool.query('INSERT INTO reports (reporter, reported, reason, details, evidence) VALUES ($1,$2,$3,$4,$5)', [
        uid,
        b.reportedId,
        b.reason,
        b.details,
        b.evidence ?? null,
      ]);
    } catch (e) {
      if ((e as { code?: string }).code === '23503') return reply.code(404).send({ error: 'not found' });
      throw e;
    }
    return { ok: true };
  });
}
