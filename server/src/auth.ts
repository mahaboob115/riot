import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import argon2 from 'argon2';
import { createECDH, createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { pool } from './db.js';
import { redis } from './redis.js';
import { config } from './config.js';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

const ARGON2 = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;
// Verified against when the user doesn't exist, so timing doesn't reveal valid usernames.
const dummyHash = await argon2.hash(randomBytes(16).toString('hex'), ARGON2);

/** Raw uncompressed P-256 point, base64, and actually on the curve. */
function isValidP256(s: string): boolean {
  if (!/^[A-Za-z0-9+/]{87}=$/.test(s)) return false;
  const buf = Buffer.from(s, 'base64');
  if (buf.length !== 65 || buf[0] !== 4) return false;
  try {
    const e = createECDH('prime256v1');
    e.generateKeys();
    e.computeSecret(buf); // throws on invalid point
    return true;
  } catch {
    return false;
  }
}

const usernameSchema = z.string().regex(/^[a-z0-9_]{3,32}$/);
const publicKeySchema = z.string().refine(isValidP256, 'invalid public key');
const passwordSchema = z.string().min(10).max(128);

async function createSession(userId: string): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const hash = sha256(token);
  await redis.set(`sess:${hash}`, userId, 'EX', config.sessionTtlSec);
  await pool.query(
    'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + ($3 * interval \'1 second\')) ON CONFLICT (token_hash) DO UPDATE SET expires_at = EXCLUDED.expires_at',
    [hash, userId, config.sessionTtlSec],
  );
  return token;
}

export async function userIdFromToken(token: string | undefined): Promise<string | null> {
  if (!token || token.length > 128) return null;
  const hash = sha256(token);
  const cached = await redis.get(`sess:${hash}`);
  if (cached) return cached;
  const { rows } = await pool.query(
    'SELECT user_id FROM sessions WHERE token_hash = $1 AND expires_at > now()',
    [hash],
  );
  if (!rows[0]) return null;
  const uid = rows[0].user_id as string;
  await redis.set(`sess:${hash}`, uid, 'EX', config.sessionTtlSec).catch(() => undefined);
  return uid;
}

function bearer(req: FastifyRequest): string | undefined {
  const h = req.headers.authorization;
  return h?.startsWith('Bearer ') ? h.slice(7) : undefined;
}

export async function authenticate(req: FastifyRequest, reply: FastifyReply): Promise<string | null> {
  const id = await userIdFromToken(bearer(req));
  if (!id) await reply.code(401).send({ error: 'unauthorized' });
  return id;
}

const AUTH_LIMIT = { rateLimit: { max: 5, timeWindow: '1 minute' } };

export function registerAuthRoutes(app: FastifyInstance): void {
  app.post('/api/register', { config: AUTH_LIMIT }, async (req, reply) => {
    const body = z
      .object({
        username: usernameSchema,
        password: passwordSchema,
        publicKey: publicKeySchema,
        salt: z.string().optional(),
        encryptedKeys: z.string().optional(),
      })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid input' });
    const { username, password, publicKey, salt, encryptedKeys } = body.data;
    const hash = await argon2.hash(password, ARGON2);
    try {
      const { rows } = await pool.query(
        'INSERT INTO users (username, password_hash, public_key, salt, encrypted_keys) VALUES ($1,$2,$3,$4,$5) RETURNING id',
        [username, hash, publicKey, salt ?? null, encryptedKeys ?? null],
      );
      const token = await createSession(rows[0].id);
      return { token, user: { id: rows[0].id, username, publicKey, displayName: '' }, salt, encryptedKeys };
    } catch (e) {
      if ((e as { code?: string }).code === '23505') {
        return reply.code(409).send({ error: 'username unavailable' });
      }
      throw e;
    }
  });

  app.post('/api/login', { config: AUTH_LIMIT }, async (req, reply) => {
    const body = z
      .object({ username: usernameSchema, password: z.string().max(128) })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid input' });
    const { rows } = await pool.query(
      'SELECT id, username, password_hash, public_key, display_name, bio, salt, encrypted_keys FROM users WHERE username=$1',
      [body.data.username],
    );
    const row = rows[0];
    const ok = await argon2.verify(row?.password_hash ?? dummyHash, body.data.password);
    if (!row || !ok) return reply.code(401).send({ error: 'invalid credentials' });
    const token = await createSession(row.id);
    return {
      token,
      user: { id: row.id, username: row.username, publicKey: row.public_key, displayName: row.display_name, bio: row.bio },
      salt: row.salt ?? undefined,
      encryptedKeys: row.encrypted_keys ?? undefined,
    };
  });

  app.post('/api/user/keys', async (req, reply) => {
    const uid = await authenticate(req, reply);
    if (!uid) return;
    const body = z.object({ salt: z.string().optional(), encryptedKeys: z.string() }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid input' });
    await pool.query('UPDATE users SET encrypted_keys=$1 WHERE id=$2', [body.data.encryptedKeys, uid]);
    return { ok: true };
  });

  /** Get all encrypted synced items (messages, contacts, groups). */
  app.get('/api/sync', async (req, reply) => {
    const uid = await authenticate(req, reply);
    if (!uid) return;
    const { rows } = await pool.query(
      'SELECT id, kind, peer_id AS "peerId", data, created_at AS "createdAt" FROM user_sync WHERE user_id=$1 ORDER BY created_at ASC',
      [uid],
    );
    return { items: rows };
  });

  /** Batch save encrypted synced items. */
  app.post('/api/sync', async (req, reply) => {
    const uid = await authenticate(req, reply);
    if (!uid) return;
    const body = z
      .object({
        items: z.array(
          z.object({
            id: z.string().max(128),
            kind: z.enum(['msg', 'contact', 'group']),
            peerId: z.string().max(128),
            data: z.string().max(1000000),
            createdAt: z.number().optional(),
          }),
        ),
      })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid sync payload' });

    for (const item of body.data.items) {
      await pool.query(
        `INSERT INTO user_sync (user_id, id, kind, peer_id, data, created_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (user_id, kind, id) DO UPDATE SET data = EXCLUDED.data, created_at = EXCLUDED.created_at`,
        [uid, item.id, item.kind, item.peerId, item.data, item.createdAt ?? Date.now()],
      );
    }
    return { ok: true, count: body.data.items.length };
  });

  /** Delete synced items by ID (e.g. deleted messages). */
  app.post('/api/sync/delete', async (req, reply) => {
    const uid = await authenticate(req, reply);
    if (!uid) return;
    const body = z.object({ ids: z.array(z.string().max(128)).max(1000) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid input' });
    await pool.query('DELETE FROM user_sync WHERE user_id=$1 AND id = ANY($2::text[])', [uid, body.data.ids]);
    return { ok: true };
  });

  app.post('/api/logout', async (req) => {
    const t = bearer(req);
    if (t) {
      const hash = sha256(t);
      await redis.del(`sess:${hash}`).catch(() => undefined);
      await pool.query('DELETE FROM sessions WHERE token_hash=$1', [hash]).catch(() => undefined);
    }
    return { ok: true };
  });

  /** Replace my public key (new device / key rotation). */
  app.put('/api/key', { config: AUTH_LIMIT }, async (req, reply) => {
    const uid = await authenticate(req, reply);
    if (!uid) return;
    const body = z.object({ publicKey: publicKeySchema }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid input' });
    await pool.query('UPDATE users SET public_key=$1, key_updated_at=now() WHERE id=$2', [
      body.data.publicKey,
      uid,
    ]);
    return { ok: true };
  });

  /** Exact-match lookup only. There is no listing/search endpoint. */
  app.get('/api/users/:username', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const uid = await authenticate(req, reply);
    if (!uid) return;
    const p = usernameSchema.safeParse((req.params as { username: string }).username);
    if (!p.success) return reply.code(404).send({ error: 'not found' });
    const { rows } = await pool.query('SELECT id, username, public_key, display_name, bio FROM users WHERE username=$1', [p.data]);
    if (!rows[0]) return reply.code(404).send({ error: 'not found' });
    return { id: rows[0].id, username: rows[0].username, publicKey: rows[0].public_key, displayName: rows[0].display_name, bio: rows[0].bio };
  });

  /** Resolve a sender's UUID (unguessable) to their current public key. */
  app.get('/api/peers/:id', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const uid = await authenticate(req, reply);
    if (!uid) return;
    const p = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!p.success) return reply.code(404).send({ error: 'not found' });
    const { rows } = await pool.query('SELECT id, username, public_key, display_name, bio FROM users WHERE id=$1', [p.data]);
    if (!rows[0]) return reply.code(404).send({ error: 'not found' });
    return { id: rows[0].id, username: rows[0].username, publicKey: rows[0].public_key, displayName: rows[0].display_name, bio: rows[0].bio };
  });
}
