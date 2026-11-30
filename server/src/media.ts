import type { FastifyInstance } from 'fastify';
import { mkdir, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import { authenticate } from './auth.js';
import { config } from './config.js';
import { redis } from './redis.js';

const uuid = z.string().uuid();
const ID = /^[a-f0-9]{32}$/;
const keyOf = (id: string) => `media:${id}`;
const fileOf = (id: string) => path.join(config.mediaDir, id);

/**
 * Blind encrypted-blob store. The server only ever sees AES-GCM ciphertext; the key travels inside the
 * end-to-end encrypted chat message. Redis keeps the set of users still allowed to download; each
 * recipient may download once, and the file is deleted when the last one has (or after the TTL).
 */
export async function registerMediaRoutes(app: FastifyInstance): Promise<void> {
  await mkdir(config.mediaDir, { recursive: true });

  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: config.mediaMax }, (_req, body, done) => done(null, body));

  app.post('/api/media', { bodyLimit: config.mediaMax, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const uid = await authenticate(req, reply);
    if (!uid) return;
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || buf.length < 17 || buf.length > config.mediaMax) return reply.code(400).send({ error: 'invalid file' });
    const allowed = z
      .array(uuid)
      .min(1)
      .max(50)
      .safeParse(String(req.headers['x-allowed'] ?? '').split(',').filter(Boolean));
    if (!allowed.success) return reply.code(400).send({ error: 'invalid recipients' });
    const id = randomBytes(16).toString('hex');
    await writeFile(fileOf(id), buf, { flag: 'wx' });
    await redis.sadd(keyOf(id), ...allowed.data);
    await redis.expire(keyOf(id), config.mediaTtlSec);
    return { id };
  });

  app.get('/api/media/:id', { config: { rateLimit: { max: 90, timeWindow: '1 minute' } } }, async (req, reply) => {
    const uid = await authenticate(req, reply);
    if (!uid) return;
    const id = (req.params as { id: string }).id;
    if (!ID.test(id) || !(await redis.sismember(keyOf(id), uid))) return reply.code(404).send({ error: 'not found' });
    const data = await readFile(fileOf(id)).catch(() => null);
    if (!data) return reply.code(404).send({ error: 'not found' });
    await redis.srem(keyOf(id), uid); // this recipient has now fetched it
    if (!(await redis.exists(keyOf(id)))) await unlink(fileOf(id)).catch(() => undefined); // last one: delete
    return reply.header('Content-Type', 'application/octet-stream').send(data);
  });

  // Remove orphaned/expired blobs (e.g. recipients never downloaded, Redis restarted).
  const sweep = async () => {
    for (const name of await readdir(config.mediaDir).catch(() => [] as string[])) {
      if (!ID.test(name)) continue;
      const old = Date.now() - (await stat(fileOf(name)).then((s) => s.mtimeMs).catch(() => 0)) > (config.mediaTtlSec + 3600) * 1000;
      if (old || !(await redis.exists(keyOf(name)))) await unlink(fileOf(name)).catch(() => undefined);
    }
  };
  void sweep().catch(() => undefined);
  setInterval(() => void sweep().catch(() => undefined), 3600_000).unref();
}
