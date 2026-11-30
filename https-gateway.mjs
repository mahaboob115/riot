import https from 'node:https';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { getCertificate } = await import('./client/node_modules/@vitejs/plugin-basic-ssl/dist/index.mjs');
const cert = await getCertificate(path.join(__dirname, 'client/node_modules/.vite'));

const TARGET_HOST = '127.0.0.1';
let TARGET_PORT = 5176;

async function detectVitePort() {
  for (const p of [5173, 5176, 5174, 5175]) {
    if (p === 5174 || p === 5175) continue;
    const ok = await new Promise((resolve) => {
      const r = http.get(`http://127.0.0.1:${p}/`, (res) => {
        resolve(res.statusCode >= 200 && res.statusCode < 500);
      });
      r.on('error', () => resolve(false));
      r.setTimeout(800, () => { r.destroy(); resolve(false); });
    });
    if (ok) return p;
  }
  return 5176;
}

setInterval(async () => {
  const p = await detectVitePort();
  if (p !== TARGET_PORT) {
    TARGET_PORT = p;
    console.log(`[Gateway] Auto-switched target Vite port to ${TARGET_PORT}`);
  }
}, 3000);

// Initialize on start
TARGET_PORT = await detectVitePort();
console.log(`[Gateway] Forwarding requests to Vite on port ${TARGET_PORT}`);

const HTTPS_PORT = 5174;
const HTTP_DOWNLOAD_PORT = 5175;

const apkPath = path.join(__dirname, 'client/public/Riot-debug.apk');

function handleApk(req, res) {
  if (!fs.existsSync(apkPath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('APK not found');
  }
  const stat = fs.statSync(apkPath);
  const total = stat.size;
  const range = req.headers.range;

  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const partialstart = parseInt(parts[0], 10);
    const partialend = parts[1] ? parseInt(parts[1], 10) : total - 1;
    const start = isNaN(partialstart) ? 0 : partialstart;
    const end = isNaN(partialend) ? total - 1 : partialend;
    const chunksize = end - start + 1;

    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunksize,
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Disposition': 'attachment; filename="Riot.apk"',
      'Access-Control-Allow-Origin': '*',
    });
    fs.createReadStream(apkPath, { start, end }).pipe(res);
  } else {
    res.writeHead(200, {
      'Content-Length': total,
      'Accept-Ranges': 'bytes',
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Disposition': 'attachment; filename="Riot.apk"',
      'Cache-Control': 'no-cache',
      'Access-Control-Allow-Origin': '*',
    });
    fs.createReadStream(apkPath).pipe(res);
  }
}

function isApkUrl(url) {
  return url.startsWith('/Riot-debug.apk') || url.startsWith('/Riot.apk') || url.startsWith('/download/apk');
}

const server = https.createServer({ key: cert, cert }, (req, res) => {
  if (isApkUrl(req.url)) {
    return handleApk(req, res);
  }

  const headers = { ...req.headers };
  headers['host'] = `${TARGET_HOST}:${TARGET_PORT}`;
  headers['x-forwarded-proto'] = 'https';
  headers['x-forwarded-host'] = req.headers.host || '';

  const proxy = http.request(
    {
      host: TARGET_HOST,
      port: TARGET_PORT,
      path: req.url,
      method: req.method,
      headers,
    },
    (targetRes) => {
      res.writeHead(targetRes.statusCode || 500, targetRes.headers);
      targetRes.pipe(res);
    }
  );

  proxy.on('error', (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'text/plain' });
      res.end('Gateway Error: ' + err.message);
    }
  });

  req.pipe(proxy);
});

// WebSocket proxying on 'upgrade'
server.on('upgrade', (req, clientSocket, head) => {
  const targetSocket = net.connect(TARGET_PORT, TARGET_HOST, () => {
    let rawReq = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`;
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const key = req.rawHeaders[i];
      const val = key.toLowerCase() === 'host' ? `${TARGET_HOST}:${TARGET_PORT}` : req.rawHeaders[i + 1];
      rawReq += `${key}: ${val}\r\n`;
    }
    rawReq += '\r\n';

    targetSocket.write(rawReq);
    if (head && head.length) targetSocket.write(head);
    targetSocket.pipe(clientSocket);
    clientSocket.pipe(targetSocket);
  });

  targetSocket.on('error', () => clientSocket.destroy());
  clientSocket.on('error', () => targetSocket.destroy());
});

// Dedicated plain HTTP download server on 5175 (bypasses Android DownloadManager SSL blocks)
const httpDownloadServer = http.createServer((req, res) => {
  handleApk(req, res);
});

import os from 'node:os';

function getLocalIp() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal && net.address.startsWith('192.168.')) {
        return net.address;
      }
    }
  }
  return '192.168.0.6';
}

const localIp = getLocalIp();

server.listen(HTTPS_PORT, '0.0.0.0', () => {
  console.log(`\n🔒 HTTPS Gateway active on https://0.0.0.0:${HTTPS_PORT}`);
  console.log(`   ➜ Laptop HTTP:   http://localhost:5173/`);
  console.log(`   ➜ Mobile HTTPS:  https://${localIp}:${HTTPS_PORT}/`);
});

httpDownloadServer.listen(HTTP_DOWNLOAD_PORT, '0.0.0.0', () => {
  console.log(`   ➜ Direct APK Download (HTTP): http://${localIp}:${HTTP_DOWNLOAD_PORT}/Riot.apk\n`);
});
