import Fastify from 'fastify';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import websocket from '@fastify/websocket';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { migrate } from './db.js';
import { redis } from './redis.js';
import { registerAuthRoutes } from './auth.js';
import { registerWs } from './ws.js';
import { registerSocialRoutes } from './social.js';
import { registerMediaRoutes } from './media.js';
import { initPush, registerPushRoutes } from './push.js';

const app = Fastify({
  logger: { level: 'info', redact: ['req.headers.authorization'] },
  trustProxy: config.trustProxy,
  bodyLimit: 15 * 1024 * 1024,
});

await app.register(helmet, {
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'blob:'],
      mediaSrc: ["'self'", 'blob:'],
      connectSrc: ["'self'", 'wss:', 'ws:', 'https:'],
      objectSrc: ["'none'"],
      baseUri: ["'none'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
    },
  },
  referrerPolicy: { policy: 'no-referrer' },
  hsts: { maxAge: 63072000, includeSubDomains: true },
  crossOriginResourcePolicy: { policy: 'same-origin' },
});
await app.register(rateLimit, { global: true, max: 120, timeWindow: '1 minute', redis });
await app.register(websocket, { options: { maxPayload: config.maxFrameBytes } });

app.addHook('onRequest', async (req, reply) => {
  const origin = req.headers.origin;
  if (origin && config.isAllowedOrigin(origin, req.headers.host)) {
    reply.header('Access-Control-Allow-Origin', origin);
    reply.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    reply.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Allowed');
    if (req.method === 'OPTIONS') {
      return reply.code(204).send();
    }
  }
});

app.addHook('onSend', async (_req, reply) => {
  reply.header('Cache-Control', 'no-store');
});

app.get('/api/health', async () => ({ ok: true, app: 'Riot' }));

app.get('/privacy', async (_req, reply) => {
  reply.type('text/html').send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Riot Privacy Policy</title>
<style>body{font-family:system-ui,sans-serif;max-width:700px;margin:40px auto;padding:0 20px;background:#0a0a0a;color:#e5e5e5;line-height:1.6}h1{color:#34d399}</style></head>
<body><h1>Riot Privacy Policy</h1><p>Riot is an end-to-end encrypted messaging application. Your private encryption keys and plaintext messages never leave your device unencrypted.</p>
<p><strong>Data Stored:</strong> Only your username, Argon2id password hash, public ECDH key, and client-encrypted key backup.</p>
<p><strong>Camera &amp; Microphone:</strong> Used strictly when you initiate a photo capture, voice note, or encrypted WebRTC call.</p>
<p><strong>Third-Party Sharing:</strong> We never sell or share user data with third parties.</p></body></html>`);
});

registerAuthRoutes(app);
registerSocialRoutes(app);
registerPushRoutes(app);
await registerMediaRoutes(app);
registerWs(app);

const dist = fileURLToPath(new URL('../../client/dist', import.meta.url));
if (existsSync(dist)) {
  await app.register(fastifyStatic, { root: dist, cacheControl: false });
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api') || req.url.startsWith('/ws')) {
      return reply.code(404).send({ error: 'Not found' });
    }
    return reply.sendFile('index.html');
  });
}

await migrate();
await initPush();
await app.listen({ port: config.port, host: config.host });
