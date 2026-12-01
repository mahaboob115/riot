import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import { z } from 'zod';
import { pool } from './db.js';
import { redis } from './redis.js';
import { config } from './config.js';
import { userIdFromToken } from './auth.js';
import { sendPushToUser } from './push.js';

const b64 = z.string().max(131072);
const uuid = z.string().uuid();

const frame = z.discriminatedUnion('t', [
  z.object({ t: z.literal('auth'), token: z.string().max(128) }),
  z.object({
    t: z.literal('send'),
    id: uuid,
    to: uuid,
    ct: b64,
    iv: z.string().min(12).max(64),
    pCt: z.string().max(1024).optional(),
    pIv: z.string().min(12).max(64).optional(),
  }),
  z.object({ t: z.literal('ack'), id: uuid, from: uuid }),
  // Ephemeral (typing, call signaling): relayed live; call offers & ICE candidates are cached 45s + pushed to wake closed apps.
  z.object({
    t: z.literal('eph'),
    to: uuid,
    ct: b64,
    iv: z.string().min(12).max(64),
    callEvent: z.enum(['offer', 'ice', 'end']).optional(),
    callType: z.enum(['audio', 'video']).optional(),
  }),
  z.object({ t: z.literal('sub'), ids: z.array(uuid).max(200) }),
  z.object({ t: z.literal('set_presence'), on: z.boolean() }),
]);

const sockets = new Map<string, Set<WebSocket>>();

export async function notifyCallDeclined(callerId: string, declinerId: string): Promise<void> {
  await redis.hdel(`pcall:${declinerId}`, callerId).catch(() => undefined);
  await redis.del(`pcall_ice:${declinerId}:${callerId}`).catch(() => undefined);
  push(callerId, { t: 'call_declined', from: declinerId });
}

export async function notifyMsgDelivered(senderId: string, msgId: string): Promise<void> {
  if (!push(senderId, { t: 'delivered', id: msgId })) {
    await redis.hset(rKey(senderId), msgId, '1').catch(() => undefined);
    await redis.expire(rKey(senderId), config.queueTtlSec).catch(() => undefined);
  }
}
/** Connected user -> has opted in to sharing/seeing online status. */
const presenceOn = new Map<string, boolean>();
const watchers = new Map<string, Set<string>>(); // watched -> watchers
const watching = new Map<string, Set<string>>(); // watcher -> watched
const lastSeenMap = new Map<string, number>();

function push(userId: string, msg: unknown): boolean {
  const set = sockets.get(userId);
  if (!set?.size) return false;
  const data = JSON.stringify(msg);
  for (const s of set) if (s.readyState === s.OPEN) s.send(data);
  return true;
}

const isVisible = (id: string) => sockets.has(id) && presenceOn.get(id) === true;

function notifyPresence(target: string, lastSeenTs?: number) {
  const online = isVisible(target);
  const ts = online ? undefined : (lastSeenTs ?? lastSeenMap.get(target));
  for (const w of watchers.get(target) ?? []) {
    if (presenceOn.get(w) && sockets.has(w)) push(w, { t: 'presence', id: target, online, lastSeen: ts });
  }
}

export function removeWatcher(watcher: string, target: string) {
  watchers.get(target)?.delete(watcher);
  watching.get(watcher)?.delete(target);
}

function clearWatching(me: string) {
  for (const t of watching.get(me) ?? []) watchers.get(t)?.delete(me);
  watching.delete(me);
}

async function isBlockedBy(recipient: string, sender: string): Promise<boolean> {
  const r = await pool.query('SELECT 1 FROM blocks WHERE blocker=$1 AND blocked=$2', [recipient, sender]);
  return (r.rowCount ?? 0) > 0;
}

const qKey = (id: string) => `q:${id}`;
const rKey = (id: string) => `r:${id}`;

interface Queued {
  from: string;
  ct: string;
  iv: string;
  ts: number;
}

export function registerWs(app: FastifyInstance): void {
  app.get('/ws', { websocket: true }, (socket: WebSocket, req) => {
    if (!config.isAllowedOrigin(req.headers.origin, req.headers.host)) {
      app.log.warn({ origin: req.headers.origin }, 'ws origin rejected');
      return socket.close(1008, 'origin');
    }

    let uid: string | null = null;
    let alive = true;
    const bucket = { tokens: 120, last: Date.now() }; // 120 burst for WebRTC signaling/candidates, refills 25/s
    const authTimer = setTimeout(() => !uid && socket.close(1008, 'auth timeout'), 5000);
    socket.on('pong', () => { alive = true; });
    const pingTimer = setInterval(() => {
      if (socket.readyState !== socket.OPEN) return;
      if (!alive) return socket.terminate();
      alive = false;
      socket.ping();
    }, 20_000);
    let chain: Promise<void> = Promise.resolve();

    const reply = (m: unknown) => socket.readyState === socket.OPEN && socket.send(JSON.stringify(m));

    async function flush(me: string) {
      const [queued, receipts, pendingCalls] = await Promise.all([
        redis.hgetall(qKey(me)),
        redis.hgetall(rKey(me)),
        redis.hgetall(`pcall:${me}`),
      ]);
      const items = Object.values(queued)
        .map((v) => JSON.parse(v) as Queued & { id: string })
        .sort((a, b) => a.ts - b.ts);
      for (const m of items) reply({ t: 'msg', ...m });
      for (const id of Object.keys(receipts)) {
        reply({ t: 'delivered', id });
        await redis.hdel(rKey(me), id);
      }
      const now = Date.now();
      for (const [callerId, raw] of Object.entries(pendingCalls)) {
        await redis.hdel(`pcall:${me}`, callerId);
        try {
          const c = JSON.parse(raw) as { from: string; ct: string; iv: string; ts: number };
          if (now - c.ts < 45_000) {
            reply({ t: 'eph', from: c.from, ct: c.ct, iv: c.iv });
            // Also flush any buffered ICE candidates from the caller
            const iceList = await redis.lrange(`pcall_ice:${me}:${callerId}`, 0, -1);
            await redis.del(`pcall_ice:${me}:${callerId}`);
            for (const iceRaw of iceList) {
              try {
                const ic = JSON.parse(iceRaw) as { from: string; ct: string; iv: string };
                reply({ t: 'eph', from: ic.from, ct: ic.ct, iv: ic.iv });
              } catch {
                // ignore
              }
            }
          } else {
            await redis.del(`pcall_ice:${me}:${callerId}`);
          }
        } catch {
          // ignore corrupted
        }
      }
    }

    async function handle(raw: unknown) {
      const parsed = frame.safeParse(raw);
      if (!parsed.success) {
        app.log.warn({ issues: parsed.error.issues, raw }, 'ws bad_frame');
        return reply({ t: 'err', code: 'bad_frame' });
      }
      const m = parsed.data;

      if (m.t === 'auth') {
        if (uid) return;
        const id = await userIdFromToken(m.token);
        if (!id) {
          reply({ t: 'err', code: 'auth' });
          return socket.close(1008, 'auth');
        }
        const row = await pool.query('SELECT show_presence FROM users WHERE id=$1', [id]);
        uid = id;
        clearTimeout(authTimer);
        presenceOn.set(id, row.rows[0]?.show_presence !== false);
        const now = Date.now();
        lastSeenMap.set(id, now);
        void pool.query('UPDATE users SET last_seen=now() WHERE id=$1', [id]).catch(() => undefined);
        if (!sockets.has(id)) sockets.set(id, new Set());
        sockets.get(id)!.add(socket);
        reply({ t: 'ready', presence: presenceOn.get(id) });
        notifyPresence(id);
        return flush(id);
      }
      if (!uid) return socket.close(1008, 'auth');

      if (m.t === 'send') {
        if (m.to === uid) return reply({ t: 'err', code: 'self', id: m.id });
        const exists = await pool.query('SELECT 1 FROM users WHERE id=$1', [m.to]);
        if (!exists.rowCount) return reply({ t: 'err', code: 'no_recipient', id: m.id });
        // Blocked senders get a normal "sent" so they can't tell, but nothing is stored or delivered.
        if (await isBlockedBy(m.to, uid)) return reply({ t: 'sent', id: m.id });
        if ((await redis.hlen(qKey(m.to))) >= config.queueMax) {
          return reply({ t: 'err', code: 'queue_full', id: m.id });
        }
        const entry: Queued = { from: uid, ct: m.ct, iv: m.iv, ts: Date.now() };
        // Field is namespaced by sender so nobody can overwrite another sender's message. NX = no replace.
        await redis.hsetnx(qKey(m.to), `${uid}:${m.id}`, JSON.stringify({ id: m.id, ...entry }));
        await redis.expire(qKey(m.to), config.queueTtlSec);
        reply({ t: 'sent', id: m.id });
        push(m.to, { t: 'msg', id: m.id, ...entry });
        // Only push for real chat/media/poll/task messages (which carry encrypted preview pCt/pIv),
        // NEVER for silent control frames (read receipts, reactions, edits, deletes, pins, group sync).
        if (m.pCt && m.pIv) {
          const senderId = uid;
          void pool
            .query('SELECT display_name, username, public_key FROM users WHERE id=$1', [senderId])
            .then(({ rows }) => {
              const senderLabel = rows[0]?.display_name || (rows[0]?.username ? `@${rows[0].username}` : 'Someone');
              return sendPushToUser(m.to, {
                kind: 'msg',
                msgId: m.id,
                senderId,
                title: senderLabel,
                body: 'New message',
                tag: `riot-msg-${senderId}`,
                senderPub: rows[0]?.public_key as string | undefined,
                pCt: m.pCt,
                pIv: m.pIv,
              });
            })
            .catch(() => undefined);
        }
        return;
      }

      if (m.t === 'eph') {
        if (m.to === uid || (await isBlockedBy(m.to, uid))) return;

        if (m.callEvent === 'offer') {
          const callerId = uid;
          // Cache encrypted offer for 45s so closed mobile apps receive it immediately when opened via Accept
          await redis.hset(`pcall:${m.to}`, callerId, JSON.stringify({ from: callerId, ct: m.ct, iv: m.iv, ts: Date.now() }));
          await redis.expire(`pcall:${m.to}`, 45);
          if (sockets.has(m.to)) push(m.to, { t: 'eph', from: callerId, ct: m.ct, iv: m.iv });
          void pool
            .query('SELECT display_name, username FROM users WHERE id=$1', [callerId])
            .then(({ rows }) => {
              const senderLabel = rows[0]?.display_name || (rows[0]?.username ? `@${rows[0].username}` : 'Someone');
              const isVid = m.callType === 'video';
              return sendPushToUser(m.to, {
                kind: 'call',
                callerId,
                callType: m.callType ?? 'audio',
                title: senderLabel,
                body: isVid ? '📹 Incoming Video Call…' : '📞 Incoming Voice Call…',
                tag: `riot-call-${callerId}`,
              });
            })
            .catch(() => undefined);
          return;
        }

        if (m.callEvent === 'ice') {
          if (sockets.has(m.to)) {
            push(m.to, { t: 'eph', from: uid, ct: m.ct, iv: m.iv });
          } else {
            await redis.rpush(`pcall_ice:${m.to}:${uid}`, JSON.stringify({ from: uid, ct: m.ct, iv: m.iv }));
            await redis.expire(`pcall_ice:${m.to}:${uid}`, 45);
          }
          return;
        }

        if (m.callEvent === 'end') {
          await redis.hdel(`pcall:${m.to}`, uid).catch(() => undefined);
          await redis.del(`pcall_ice:${m.to}:${uid}`).catch(() => undefined);
          if (sockets.has(m.to)) push(m.to, { t: 'eph', from: uid, ct: m.ct, iv: m.iv });
          void sendPushToUser(m.to, {
            kind: 'call_end',
            callerId: uid,
            title: '',
            body: '',
            tag: `riot-call-${uid}`,
          });
          return;
        }

        if (!sockets.has(m.to)) return;
        push(m.to, { t: 'eph', from: uid, ct: m.ct, iv: m.iv });
        return;
      }

      if (m.t === 'ack') {
        // Permanently delete the ciphertext; only the first ACK wins.
        const removed = await redis.hdel(qKey(uid), `${m.from}:${m.id}`);
        if (!removed) return;
        if (!push(m.from, { t: 'delivered', id: m.id })) {
          await redis.hset(rKey(m.from), m.id, '1');
          await redis.expire(rKey(m.from), config.queueTtlSec);
        }
        return;
      }

      if (m.t === 'set_presence') {
        await pool.query('UPDATE users SET show_presence=$1 WHERE id=$2', [m.on, uid]);
        presenceOn.set(uid, m.on);
        if (!m.on) {
          clearWatching(uid);
          const now = Date.now();
          lastSeenMap.set(uid, now);
          void pool.query('UPDATE users SET last_seen=now() WHERE id=$1', [uid]).catch(() => undefined);
          notifyPresence(uid, now);
        } else {
          notifyPresence(uid);
        }
        return reply({ t: 'settings', presence: m.on });
      }

      if (m.t === 'sub') {
        clearWatching(uid);
        if (!presenceOn.get(uid)) return; // reciprocity: you only see others if you share yours
        const blockedBy = await pool.query('SELECT blocker FROM blocks WHERE blocked=$1 AND blocker = ANY($2::uuid[])', [uid, m.ids]);
        const skip = new Set(blockedBy.rows.map((r) => r.blocker as string));
        const set = new Set<string>();

        const missing = m.ids.filter((id) => !lastSeenMap.has(id));
        if (missing.length > 0) {
          try {
            const res = await pool.query('SELECT id, COALESCE(last_seen, created_at) AS last_seen FROM users WHERE id = ANY($1::uuid[])', [missing]);
            for (const r of res.rows) {
              if (r.last_seen) lastSeenMap.set(r.id, new Date(r.last_seen).getTime());
            }
          } catch {
            // graceful fallback
          }
        }

        for (const id of m.ids) {
          if (id === uid || skip.has(id)) continue;
          set.add(id);
          if (!watchers.has(id)) watchers.set(id, new Set());
          watchers.get(id)!.add(uid);
          const online = isVisible(id);
          const lastSeen = online ? undefined : lastSeenMap.get(id);
          reply({ t: 'presence', id, online, lastSeen });
        }
        watching.set(uid, set);
      }
    }

    socket.on('message', (data, isBinary) => {
      const now = Date.now();
      bucket.tokens = Math.min(120, bucket.tokens + ((now - bucket.last) / 1000) * 25);
      bucket.last = now;
      if (isBinary || --bucket.tokens < 0) return socket.close(1008, 'rate limit');
      let json: unknown;
      try {
        json = JSON.parse(data.toString());
      } catch {
        return socket.close(1007, 'bad json');
      }
      chain = chain.then(async () => void (await handle(json))).catch((e) => app.log.error(e));
    });

    socket.on('close', () => {
      clearTimeout(authTimer);
      clearInterval(pingTimer);
      if (!uid) return;
      const me = uid;
      const set = sockets.get(me);
      set?.delete(socket);
      if (set && !set.size) {
        sockets.delete(me);
        const now = Date.now();
        lastSeenMap.set(me, now);
        void pool.query('UPDATE users SET last_seen=now() WHERE id=$1', [me]).catch(() => undefined);
        notifyPresence(me, now);
        clearWatching(me);
        presenceOn.delete(me);
      }
    });
  });
}
