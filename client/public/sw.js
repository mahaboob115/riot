const CACHE = 'riot-shell-v5';

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(['/manifest.json', '/icon-192.png', '/icon-512.png', '/badge-96.png', '/logo.svg']).catch(() => undefined)),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

function fromB64(s) {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function sortedKeyBytes(a, b) {
  const [first, second] = a < b ? [a, b] : [b, a];
  const x = fromB64(first);
  const y = fromB64(second);
  const out = new Uint8Array(x.length + y.length);
  out.set(x);
  out.set(y, x.length);
  return out;
}

function loadAllIdentities() {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open('secure-chat', 5);
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('identity')) return resolve([]);
        const tx = db.transaction('identity', 'readonly');
        const all = tx.objectStore('identity').getAll();
        all.onsuccess = () => resolve(all.result || []);
        all.onerror = () => resolve([]);
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

async function decryptPushPreview(senderPub, pCt, pIv) {
  if (!senderPub || !pCt || !pIv) return null;
  const ids = await loadAllIdentities();
  if (!ids.length) return null;
  const peerKey = await crypto.subtle.importKey('raw', fromB64(senderPub), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const ctBytes = fromB64(pCt);
  const ivBytes = fromB64(pIv);

  for (const id of ids) {
    if (!id || !id.privateKey || !id.publicKey) continue;
    try {
      const secret = await crypto.subtle.deriveBits({ name: 'ECDH', public: peerKey }, id.privateKey, 256);
      const hkdfKey = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
      const salt = await crypto.subtle.digest('SHA-256', sortedKeyBytes(id.publicKey, senderPub));
      const aesKey = await crypto.subtle.deriveKey(
        { name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('secure-chat/v1/aes-gcm') },
        hkdfKey,
        { name: 'AES-GCM', length: 256 },
        false,
        ['decrypt'],
      );
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: ivBytes }, aesKey, ctBytes);
      return dec.decode(plain);
    } catch {
      // try next stored identity
    }
  }
  return null;
}

// Background Web Push handler — decrypts E2EE preview locally on device and shows crisp Android badge + sender + message
self.addEventListener('push', (event) => {
  let data = { title: 'New message', body: 'New message', tag: 'riot-msg' };
  try {
    if (event.data) data = { ...data, ...event.data.json() };
  } catch {
    if (event.data) data.body = event.data.text();
  }
  event.waitUntil(
    (async () => {
      const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const isFocused = clients.some((c) => c.visibilityState === 'visible' && c.focused);
      if (isFocused) return;

      let bodyText = data.body || 'New message';
      if (data.pCt && data.pIv && data.senderPub) {
        const decrypted = await decryptPushPreview(data.senderPub, data.pCt, data.pIv);
        if (decrypted) bodyText = decrypted;
      }

      return self.registration.showNotification(data.title || 'New message', {
        body: bodyText,
        icon: '/icon-192.png',
        badge: '/badge-96.png',
        tag: data.tag || 'riot-msg',
        renotify: true,
        silent: false,
        vibrate: [250, 100, 250],
      });
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow('/');
    }),
  );
});
