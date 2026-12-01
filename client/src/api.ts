import { Capacitor } from '@capacitor/core';
import { PushNotifications } from '@capacitor/push-notifications';
import type { Session, User } from './types';
import { decryptKeyBundle, deriveVaultKey, encryptKeyBundle, generateIdentity } from './crypto';
import { getVault, loadIdentity, saveIdentity, setVault } from './keystore';

let token: string | null = localStorage.getItem('riot_token') ?? sessionStorage.getItem('token');

export const getApiBase = () => {
  if (typeof window !== 'undefined' && (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.()) {
    return localStorage.getItem('riot_server_url') || 'https://riot-chat.onrender.com';
  }
  return '';
};

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${getApiBase()}/api${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
    credentials: 'omit',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(res.status === 429 ? 'Too many attempts, slow down' : (data.error ?? 'Request failed'));
  return data as T;
}

function persist(user: User, t: string) {
  token = t;
  localStorage.setItem('riot_token', t);
  localStorage.setItem('riot_user', JSON.stringify(user));
  sessionStorage.setItem('token', t);
  sessionStorage.setItem('user', JSON.stringify(user));
}

function clearAuthStorage() {
  token = null;
  localStorage.removeItem('riot_token');
  localStorage.removeItem('riot_user');
  sessionStorage.removeItem('token');
  sessionStorage.removeItem('user');
}

export async function register(username: string, password: string): Promise<Session> {
  const vault = await deriveVaultKey(username, password);
  const id = await generateIdentity();
  const encryptedKeys = await encryptKeyBundle(vault, id.privateKey);
  const r = await req<{ token: string; user: User }>('POST', '/register', {
    username,
    password,
    publicKey: id.publicKey,
    encryptedKeys,
  });
  await saveIdentity(username, id);
  await setVault(username, vault);
  persist(r.user, r.token);
  return { user: r.user, token: r.token, privateKey: id.privateKey };
}

export async function login(username: string, password: string): Promise<{ session: Session; newKey: boolean }> {
  const r = await req<{ token: string; user: User; encryptedKeys?: string }>('POST', '/login', { username, password });
  persist(r.user, r.token);

  const vault = await deriveVaultKey(username, password);
  await setVault(username, vault);

  let privateKey: CryptoKey | null = null;
  let newKey = false;

  if (r.encryptedKeys) {
    try {
      privateKey = await decryptKeyBundle(vault, r.encryptedKeys);
      await saveIdentity(username, { privateKey, publicKey: r.user.publicKey });
    } catch (e) {
      console.warn('Could not restore encrypted key bundle:', e);
    }
  }

  if (!privateKey) {
    let id = await loadIdentity(username);
    let canExport = false;
    if (id) {
      try {
        await encryptKeyBundle(vault, id.privateKey);
        canExport = true;
      } catch {
        canExport = false;
      }
    }

    if (!id || !canExport) {
      id = await generateIdentity();
      newKey = true;
    }

    if (r.user.publicKey !== id.publicKey) {
      await req('PUT', '/key', { publicKey: id.publicKey });
      r.user.publicKey = id.publicKey;
      persist(r.user, r.token);
    }

    privateKey = id.privateKey;
    try {
      const encBundle = await encryptKeyBundle(vault, privateKey);
      await req('POST', '/user/keys', { encryptedKeys: encBundle });
      await saveIdentity(username, { privateKey, publicKey: r.user.publicKey });
    } catch (e) {
      console.error('Failed to sync encrypted keys:', e);
    }
  }

  return { session: { user: r.user, token: r.token, privateKey }, newKey };
}

export interface SyncItem {
  id: string;
  kind: 'msg' | 'contact' | 'group';
  peerId: string;
  data: string;
  createdAt?: number;
}

export async function fetchSyncItems(): Promise<SyncItem[]> {
  const r = await req<{ items: SyncItem[] }>('GET', '/sync');
  return r.items || [];
}

export async function pushSyncItems(items: SyncItem[]): Promise<void> {
  if (!items.length) return;
  await req('POST', '/sync', { items });
}

export async function deleteSyncItems(ids: string[]): Promise<void> {
  if (!ids.length) return;
  await req('POST', '/sync/delete', { ids });
}

export async function restore(): Promise<Session | null> {
  const u = localStorage.getItem('riot_user') ?? sessionStorage.getItem('user');
  if (!token || !u) return null;
  const user = JSON.parse(u) as User;
  const id = await loadIdentity(user.username);
  if (!id) return null;

  try {
    const peer = await lookupPeer(user.id);
    if (peer.publicKey && peer.publicKey !== id.publicKey) {
      console.warn('Server public key mismatch detected. Syncing local identity public key to server...');
      await req('PUT', '/key', { publicKey: id.publicKey });
      user.publicKey = id.publicKey;
      localStorage.setItem('riot_user', JSON.stringify(user));
      sessionStorage.setItem('user', JSON.stringify(user));
    }
    const v = await getVault(user.username);
    if (v) {
      try {
        const enc = await encryptKeyBundle(v, id.privateKey);
        await req('POST', '/user/keys', { encryptedKeys: enc });
      } catch (err) {
        console.warn('Could not sync encryptedKeys on restore:', err);
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('unauthorized')) {
      clearAuthStorage();
      return null;
    }
    console.warn('Restore peer check warning:', err);
  }

  return { user, token, privateKey: id.privateKey };
}

export async function logout() {
  try {
    const fcmTok = localStorage.getItem('riot_fcm_token');
    if (fcmTok) {
      await req('POST', '/push/fcm/remove', { token: fcmTok }).catch(() => undefined);
      localStorage.removeItem('riot_fcm_token');
    }
    if ('serviceWorker' in navigator && 'PushManager' in window) {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub?.endpoint) {
        await req('POST', '/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => undefined);
      }
    }
  } catch {
    /* ignore */
  }
  try {
    await req('POST', '/logout');
  } catch {
    /* ignore */
  }
  clearAuthStorage();
}

export const lookupUser = (username: string) => req<User>('GET', `/users/${encodeURIComponent(username)}`);
export const lookupPeer = (id: string) => req<User>('GET', `/peers/${encodeURIComponent(id)}`);
export const getToken = () => token;

export async function setProfile(displayName: string, bio?: string) {
  await req('PUT', '/profile', bio !== undefined ? { displayName, bio } : { displayName });
  const u = localStorage.getItem('riot_user') ?? sessionStorage.getItem('user');
  if (u) {
    const parsed = JSON.parse(u) as User;
    const updated = JSON.stringify({
      ...parsed,
      displayName: displayName.trim(),
      ...(bio !== undefined ? { bio: bio.trim() } : {}),
    });
    localStorage.setItem('riot_user', updated);
    sessionStorage.setItem('user', updated);
  }
}

export async function uploadMedia(cipher: Uint8Array<ArrayBuffer>, allowed: string[]): Promise<string> {
  const res = await fetch(`${getApiBase()}/api/media`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', Authorization: `Bearer ${token}`, 'X-Allowed': allowed.join(',') },
    body: cipher,
  });
  if (!res.ok) throw new Error('Upload failed');
  const { id } = (await res.json()) as { id: string };
  return id;
}

export async function fetchMedia(id: string): Promise<Uint8Array<ArrayBuffer>> {
  const res = await fetch(`${getApiBase()}/api/media/${id}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error('Media download failed');
  return new Uint8Array(await res.arrayBuffer());
}

export const blockUser = (id: string) => req<void>('POST', `/blocks/${id}`);
export const unblockUser = (id: string) => req<void>('DELETE', `/blocks/${id}`);
export const listBlocks = () => req<string[]>('GET', '/blocks');
export const reportUser = (reported: string, reason: string, details: string, evidence?: string) =>
  req<void>('POST', '/reports', { reported, reason, details, evidence });

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

let nativePushListenersAdded = false;

async function subscribeNativeFcm(): Promise<{ ok: boolean; reason?: string }> {
  try {
    await PushNotifications.createChannel({
      id: 'riot_messages',
      name: 'Messages',
      description: 'Incoming encrypted chat messages',
      importance: 5,
      visibility: 1,
      sound: 'default',
      vibration: true,
      lights: true,
    }).catch(() => undefined);

    await PushNotifications.createChannel({
      id: 'riot_calls',
      name: 'Incoming Calls',
      description: 'Incoming voice and video calls',
      importance: 5,
      visibility: 1,
      sound: 'default',
      vibration: true,
      lights: true,
    }).catch(() => undefined);

    let perm = await PushNotifications.checkPermissions();
    if (perm.receive !== 'granted') {
      perm = await PushNotifications.requestPermissions();
    }
    if (perm.receive !== 'granted') {
      return { ok: false, reason: 'Android notification permission denied' };
    }

    if (!nativePushListenersAdded) {
      nativePushListenersAdded = true;
      await PushNotifications.addListener('registration', (t) => {
        if (t?.value) {
          localStorage.setItem('riot_fcm_token', t.value);
          void req('POST', '/push/fcm', { token: t.value }).catch(() => undefined);
        }
      });
      await PushNotifications.addListener('registrationError', (err) => {
        console.error('FCM registration error:', err);
      });
    }

    await PushNotifications.register();
    const cached = localStorage.getItem('riot_fcm_token');
    if (cached) {
      await req('POST', '/push/fcm', { token: cached }).catch(() => undefined);
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : 'Native FCM init failed' };
  }
}

export async function subscribeWebPush(): Promise<{ ok: boolean; reason?: string }> {
  if (Capacitor.isNativePlatform()) {
    return subscribeNativeFcm();
  }
  try {
    if (!('serviceWorker' in navigator)) return { ok: false, reason: 'Service Worker not supported' };
    if (!('PushManager' in window)) return { ok: false, reason: 'Push not supported in this browser (open in Chrome → Install app)' };
    if (Notification.permission !== 'granted') return { ok: false, reason: `Permission is ${Notification.permission}` };
    const { publicKey } = await req<{ publicKey: string }>('GET', '/push/vapid-key');
    if (!publicKey) return { ok: false, reason: 'Server VAPID key missing' };
    const regInit = await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
    void regInit.update().catch(() => undefined);
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      });
    }
    const json = sub.toJSON();
    if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
      return { ok: false, reason: 'Incomplete push subscription' };
    }
    await req('POST', '/push/subscribe', {
      endpoint: json.endpoint,
      keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : 'Push subscribe failed' };
  }
}

export const getPushStatus = () => req<{ count: number; hasVapid: boolean }>('GET', '/push/status');
export const sendTestPush = () => req<{ ok: boolean; delaySec: number }>('POST', '/push/test');
