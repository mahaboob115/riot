import type { FastifyInstance } from 'fastify';
import * as webpush from 'web-push';
import { z } from 'zod';
import { pool } from './db.js';
import { authenticate } from './auth.js';
import { notifyCallDeclined, notifyMsgDelivered } from './ws.js';

let vapidPublicKey = '';

export async function initPush(): Promise<void> {
  const { rows } = await pool.query("SELECT k, v FROM app_kv WHERE k IN ('vapid_pub', 'vapid_priv')");
  const map = new Map(rows.map((r) => [r.k as string, r.v as string]));
  let pub = process.env.VAPID_PUBLIC_KEY || map.get('vapid_pub');
  let priv = process.env.VAPID_PRIVATE_KEY || map.get('vapid_priv');

  if (!pub || !priv) {
    const keys = webpush.generateVAPIDKeys();
    pub = keys.publicKey;
    priv = keys.privateKey;
    await pool.query(
      "INSERT INTO app_kv (k, v) VALUES ('vapid_pub', $1), ('vapid_priv', $2) ON CONFLICT (k) DO NOTHING",
      [pub, priv],
    );
  }
  vapidPublicKey = pub;
  webpush.setVapidDetails('mailto:support@riotchat.app', pub, priv);
}

export function registerPushRoutes(app: FastifyInstance): void {
  app.get('/api/push/vapid-key', async () => ({ publicKey: vapidPublicKey }));

  app.post('/api/push/subscribe', async (req, reply) => {
    const uid = await authenticate(req, reply);
    if (!uid) return;
    const body = z
      .object({
        endpoint: z.string().url().max(2048),
        keys: z.object({
          p256dh: z.string().min(10).max(512),
          auth: z.string().min(10).max(512),
        }),
      })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid subscription' });
    await pool.query(
      `INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth`,
      [body.data.endpoint, uid, body.data.keys.p256dh, body.data.keys.auth],
    );
    return { ok: true };
  });

  app.post('/api/push/unsubscribe', async (req, reply) => {
    const uid = await authenticate(req, reply);
    if (!uid) return;
    const body = z.object({ endpoint: z.string().url().max(2048) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid endpoint' });
    await pool.query('DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2', [body.data.endpoint, uid]);
    return { ok: true };
  });
  app.get('/api/push/status', async (req, reply) => {
    const uid = await authenticate(req, reply);
    if (!uid) return;
    const { rows } = await pool.query('SELECT count(*)::int AS count FROM push_subscriptions WHERE user_id = $1', [uid]);
    return { count: rows[0]?.count ?? 0, hasVapid: !!vapidPublicKey };
  });

  app.post('/api/push/test', async (req, reply) => {
    const uid = await authenticate(req, reply);
    if (!uid) return;
    setTimeout(() => {
      void sendPushToUser(uid, {
        title: 'Test Message',
        body: 'Notifications & sound are working! 🔔',
        tag: `riot-test-${Date.now()}`,
      });
    }, 4000);
    return { ok: true, delaySec: 4 };
  });

  // Silent background call decline directly from the phone's notification bar (no need to open app!)
  app.post('/api/call/decline', async (req, reply) => {
    const body = z
      .object({
        callerId: z.string().uuid(),
        endpoint: z.string().url().max(2048),
      })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid input' });
    const { rows } = await pool.query('SELECT user_id FROM push_subscriptions WHERE endpoint = $1', [body.data.endpoint]);
    const uid = rows[0]?.user_id as string | undefined;
    if (!uid) return reply.code(404).send({ error: 'unknown subscription' });
    await notifyCallDeclined(body.data.callerId, uid);
    return { ok: true };
  });

  // Instant delivery receipt (double tick ✓✓) the moment recipient's phone receives the background push!
  app.post('/api/msg/delivered', async (req, reply) => {
    const body = z
      .object({
        msgId: z.string().uuid(),
        senderId: z.string().uuid(),
        endpoint: z.string().url().max(2048),
      })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid input' });
    const { rows } = await pool.query('SELECT user_id FROM push_subscriptions WHERE endpoint = $1', [body.data.endpoint]);
    if (!rows[0]) return reply.code(404).send({ error: 'unknown subscription' });
    await notifyMsgDelivered(body.data.senderId, body.data.msgId);
    return { ok: true };
  });
}

export async function sendPushToUser(
  userId: string,
  payload: {
    title: string;
    body: string;
    tag?: string;
    kind?: 'msg' | 'call' | 'call_end';
    msgId?: string;
    senderId?: string;
    callerId?: string;
    callType?: 'audio' | 'video';
    senderPub?: string;
    pCt?: string;
    pIv?: string;
  },
): Promise<void> {
  if (!vapidPublicKey) return;
  try {
    const { rows } = await pool.query(
      'SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = $1',
      [userId],
    );
    if (!rows.length) return;
    const json = JSON.stringify(payload);
    await Promise.allSettled(
      rows.map(async (r) => {
        try {
          await webpush.sendNotification(
            {
              endpoint: r.endpoint as string,
              keys: { p256dh: r.p256dh as string, auth: r.auth as string },
            },
            json,
            { urgency: 'high', TTL: 3600 },
          );
        } catch (err) {
          const status = (err as { statusCode?: number }).statusCode;
          console.error('[Push] sendNotification error:', status, (err as Error)?.message);
          if (status === 404 || status === 410) {
            await pool.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [r.endpoint]).catch(() => undefined);
          }
        }
      }),
    );
  } catch (err) {
    console.error('[Push] sendPushToUser error:', (err as Error)?.message);
  }
}
