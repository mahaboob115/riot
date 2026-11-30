const env = process.env;
import { fileURLToPath } from 'node:url';

export const config = {
  port: Number(env.PORT ?? 3001),
  host: env.HOST ?? '0.0.0.0',
  databaseUrl: env.DATABASE_URL ?? 'postgres://chat:chat@127.0.0.1:5432/chat',
  redisUrl: env.REDIS_URL ?? 'redis://127.0.0.1:6379',
  /** Origin allowed to open WebSockets (cross-site WebSocket hijacking guard). */
  allowedOrigins: (env.ALLOWED_ORIGIN ?? 'http://localhost:5173,http://127.0.0.1:5173').split(',').map((s) => s.trim()).filter(Boolean),
  isAllowedOrigin(origin?: string, requestHost?: string): boolean {
    if (!origin) return false;
    if (this.allowedOrigins.includes('*') || this.allowedOrigins.includes(origin)) return true;
    try {
      const u = new URL(origin);
      const host = u.hostname;
      if (requestHost && u.host === requestHost) return true;
      return (
        host === 'localhost' ||
        host === '127.0.0.1' ||
        host.endsWith('.onrender.com') ||
        host.endsWith('.up.railway.app') ||
        /^192\.168\.\d+\.\d+$/.test(host) ||
        /^10\.\d+\.\d+\.\d+$/.test(host) ||
        /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(host)
      );
    } catch {
      return false;
    }
  },
  trustProxy: env.TRUST_PROXY === 'true',
  sessionTtlSec: 30 * 24 * 3600,
  queueTtlSec: 7 * 24 * 3600,
  queueMax: 500,
  maxFrameBytes: 128 * 1024,
  mediaDir: env.MEDIA_DIR ?? fileURLToPath(new URL('../media-data', import.meta.url)),
  mediaMax: 10 * 1024 * 1024 + 64, // 10 MiB file + GCM tag
  mediaTtlSec: 7 * 24 * 3600,
};
