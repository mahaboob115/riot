const CACHE = 'riot-shell-v8';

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

// Background Web Push handler:
//  - kind === 'call': persistent incoming call notification with Accept & Decline buttons
//  - kind === 'call_end': dismisses active call notification if caller hung up
//  - default ('msg'): decrypts E2EE message locally & stacks multiple messages with Android expandable down-arrow
self.addEventListener('push', (event) => {
  let data = { kind: 'msg', title: 'New message', body: 'New message', tag: 'riot-msg' };
  try {
    if (event.data) data = { ...data, ...event.data.json() };
  } catch {
    if (event.data) data.body = event.data.text();
  }

  event.waitUntil(
    (async () => {
      const tag = data.tag || 'riot-msg';

      // Dismiss call notification if caller ended/cancelled the call
      if (data.kind === 'call_end') {
        const openNotifs = await self.registration.getNotifications({ tag });
        for (const n of openNotifs) n.close();
        return;
      }

      const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const isFocused = clients.some((c) => c.visibilityState === 'visible' && c.focused);
      if (isFocused) return;

      // Incoming Voice / Video Call notification with Accept & Decline buttons
      if (data.kind === 'call') {
        return self.registration.showNotification(data.title || 'Incoming Call', {
          body: data.body || '📞 Incoming Call…',
          icon: '/icon-192.png',
          badge: '/badge-96.png',
          tag,
          renotify: true,
          requireInteraction: true,
          silent: false,
          vibrate: [500, 250, 500, 250, 500, 250, 500],
          data: { kind: 'call', callerId: data.callerId, callType: data.callType },
          actions: [
            { action: 'accept', title: '✓ Accept' },
            { action: 'decline', title: '✕ Decline' },
          ],
        });
      }

      // Normal message: immediately send delivery receipt (double tick ✓✓) back to sender since phone is online!
      if (data.msgId && data.senderId) {
        try {
          const sub = await self.registration.pushManager.getSubscription();
          if (sub && sub.endpoint) {
            void fetch('/api/msg/delivered', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ msgId: data.msgId, senderId: data.senderId, endpoint: sub.endpoint }),
            }).catch(() => undefined);
          }
        } catch {
          // ignore
        }
      }

      // Decrypt locally & stack with previous unread notifications from same sender
      let bodyText = data.body || 'New message';
      if (data.pCt && data.pIv && data.senderPub) {
        const decrypted = await decryptPushPreview(data.senderPub, data.pCt, data.pIv);
        if (decrypted) bodyText = decrypted;
      }

      const existing = await self.registration.getNotifications({ tag });
      const prevLines = Array.isArray(existing[0]?.data?.lines) ? existing[0].data.lines : [];
      const lines = [bodyText, ...prevLines].slice(0, 6);
      const totalCount = (existing[0]?.data?.count || 0) + 1;

      const senderName = data.title || 'New message';
      const title = totalCount > 1 ? `${senderName} (${totalCount} messages)` : senderName;
      // Latest message on top line so collapsed bar shows latest; extra lines trigger Android's expandable down arrow (⌄)
      const body =
        lines.length === 1
          ? lines[0]
          : `${lines[0]}\n${lines.slice(1).map((l) => `• ${l}`).join('\n')}`;

      return self.registration.showNotification(title, {
        body,
        icon: '/icon-192.png',
        badge: '/badge-96.png',
        tag,
        renotify: true,
        silent: false,
        vibrate: [250, 100, 250],
        data: { kind: 'msg', lines, count: totalCount },
      });
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  const notifData = event.notification.data || {};
  const action = event.action; // 'accept', 'decline', or '' (body tap)
  event.notification.close();

  event.waitUntil(
    (async () => {
      const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });

      if (notifData.kind === 'call' && notifData.callerId) {
        if (action === 'decline') {
          // Decline silently in the background WITHOUT opening the app!
          try {
            const sub = await self.registration.pushManager.getSubscription();
            if (sub && sub.endpoint) {
              await fetch('/api/call/decline', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ callerId: notifData.callerId, endpoint: sub.endpoint }),
              });
            }
          } catch {
            // ignore network errors
          }
          for (const client of clients) {
            client.postMessage({ type: 'call_action', action: 'decline', callerId: notifData.callerId });
          }
          return;
        }

        const targetAction = action === 'accept' ? 'accept' : 'open';
        if (clients.length > 0) {
          const client = clients[0];
          client.postMessage({ type: 'call_action', action: targetAction, callerId: notifData.callerId });
          if ('focus' in client) return client.focus();
          return;
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(`/?callAction=${targetAction}&caller=${encodeURIComponent(notifData.callerId)}`);
        }
        return;
      }

      for (const client of clients) {
        if ('focus' in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow('/');
    })(),
  );
});
