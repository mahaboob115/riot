import type { FastifyInstance } from 'fastify';
import * as webpush from 'web-push';
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import { z } from 'zod';
import { pool } from './db.js';
import { authenticate } from './auth.js';
import { notifyCallDeclined, notifyMsgDelivered } from './ws.js';

let vapidPublicKey = '';
let fcmEnabled = false;

export async function initPush(): Promise<void> {
  // 1. Web Push (VAPID)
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

  // 2. Native Android Firebase Cloud Messaging (FCM) via FIREBASE_SERVICE_ACCOUNT env var
  const saRaw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (saRaw) {
    try {
      const sa = JSON.parse(saRaw);
      if (!getApps().length) {
        initializeApp({ credential: cert(sa) });
      }
      fcmEnabled = true;
      console.log('[Push] Firebase Admin FCM initialized ✅');
    } catch (err) {
      console.error('[Push] Firebase Admin init failed:', (err as Error)?.message);
    }
  } else {
    console.log('[Push] FIREBASE_SERVICE_ACCOUNT not set (FCM native push inactive until configured)');
  }
}

export function registerPushRoutes(app: FastifyInstance): void {
  app.get('/api/push/vapid-key', async () => ({ publicKey: vapidPublicKey, fcmEnabled }));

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

  // Register native Android FCM token
  app.post('/api/push/fcm', async (req, reply) => {
    const uid = await authenticate(req, reply);
    if (!uid) return;
    const body = z.object({ token: z.string().min(20).max(512) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid fcm token' });
    await pool.query(
      `INSERT INTO fcm_tokens (token, user_id) VALUES ($1, $2)
       ON CONFLICT (token) DO UPDATE SET user_id = EXCLUDED.user_id, created_at = now()`,
      [body.data.token, uid],
    );
    return { ok: true };
  });

  app.post('/api/push/fcm/remove', async (req, reply) => {
    const uid = await authenticate(req, reply);
    if (!uid) return;
    const body = z.object({ token: z.string().min(20).max(512) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid fcm token' });
    await pool.query('DELETE FROM fcm_tokens WHERE token = $1 AND user_id = $2', [body.data.token, uid]);
    return { ok: true };
  });

  app.get('/api/push/status', async (req, reply) => {
    const uid = await authenticate(req, reply);
    if (!uid) return;
    const [webRes, fcmRes] = await Promise.all([
      pool.query('SELECT count(*)::int AS count FROM push_subscriptions WHERE user_id = $1', [uid]),
      pool.query('SELECT count(*)::int AS count FROM fcm_tokens WHERE user_id = $1', [uid]),
    ]);
    return {
      count: (webRes.rows[0]?.count ?? 0) + (fcmRes.rows[0]?.count ?? 0),
      webCount: webRes.rows[0]?.count ?? 0,
      fcmCount: fcmRes.rows[0]?.count ?? 0,
      hasVapid: !!vapidPublicKey,
      fcmEnabled,
    };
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

  // Silent background call decline directly from notification bar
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

  // Instant delivery receipt (double tick ✓✓) when recipient's phone receives background push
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
  // 1. Send to Web Push (Chrome PWA / Desktop)
  if (vapidPublicKey) {
    try {
      const { rows } = await pool.query(
        'SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = $1',
        [userId],
      );
      if (rows.length) {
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
              console.error('[Push] WebPush error:', status, (err as Error)?.message);
              if (status === 404 || status === 410) {
                await pool.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [r.endpoint]).catch(() => undefined);
              }
            }
          }),
        );
      }
    } catch (err) {
      console.error('[Push] WebPush query error:', (err as Error)?.message);
    }
  }

  // 2. Send to Native Android FCM devices (Riot.apk)
  if (fcmEnabled && payload.kind !== 'call_end') {
    try {
      const { rows } = await pool.query('SELECT token FROM fcm_tokens WHERE user_id = $1', [userId]);
      if (rows.length) {
        const messaging = getMessaging();
        const isCall = payload.kind === 'call';
        await Promise.allSettled(
          rows.map(async (r) => {
            const fcmToken = r.token as string;
            try {
              await messaging.send({
                token: fcmToken,
                notification: {
                  title: payload.title || 'Riot',
                  body: payload.body || 'New message',
                },
                data: {
                  kind: payload.kind || 'msg',
                  tag: payload.tag || 'riot-msg',
                  ...(payload.msgId ? { msgId: payload.msgId } : {}),
                  ...(payload.senderId ? { senderId: payload.senderId } : {}),
                  ...(payload.callerId ? { callerId: payload.callerId } : {}),
                  ...(payload.callType ? { callType: payload.callType } : {}),
                },
                android: {
                  priority: 'high',
                  ttl: isCall ? 45_000 : 3_600_000,
                  notification: {
                    channelId: isCall ? 'riot_calls' : 'riot_messages',
                    icon: 'ic_stat_riot',
                    color: '#10B981',
                    sound: 'default',
                    defaultSound: true,
                    defaultVibrateTimings: true,
                    priority: 'max',
                    visibility: 'public',
                    // Only collapse calls by tag; leave normal messages untagged so Android rings on every message & stacks with down-arrow
                    ...(isCall && payload.tag ? { tag: payload.tag } : {}),
                  },
                },
              });
              // For normal messages delivered via native Android FCM, also trigger double-tick ✓✓ immediately!
              if (payload.kind === 'msg' && payload.msgId && payload.senderId) {
                void notifyMsgDelivered(payload.senderId, payload.msgId);
              }
            } catch (err) {
              const code = (err as { code?: string }).code;
              console.error('[Push] FCM error:', code, (err as Error)?.message);
              if (code === 'messaging/registration-token-not-registered' || code === 'messaging/invalid-registration-token') {
                await pool.query('DELETE FROM fcm_tokens WHERE token = $1', [fcmToken]).catch(() => undefined);
              }
            }
          }),
        );
      }
    } catch (err) {
      console.error('[Push] FCM query error:', (err as Error)?.message);
    }
  }
}
