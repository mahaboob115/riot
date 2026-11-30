import type { Contact, Group, Msg, Story, User } from './types';
import type { RatchetState } from './ratchet';
import { fromB64, toB64 } from './crypto';

export const saveRatchet = (me: User, peerId: string, st: RatchetState) =>
  run('ratchets', 'readwrite', (s) => s.put(st, `${me.id}:${peerId}`));
export const loadRatchet = (me: User, peerId: string) =>
  run<RatchetState | undefined>('ratchets', 'readonly', (s) => s.get(`${me.id}:${peerId}`));
export const deleteRatchet = (me: User, peerId: string) =>
  run('ratchets', 'readwrite', (s) => s.delete(`${me.id}:${peerId}`));

const DB = 'secure-chat';
const enc = new TextEncoder();
const dec = new TextDecoder();

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 5);
    r.onupgradeneeded = () => {
      for (const s of ['identity', 'contacts', 'messages', 'ratchets', 'groups', 'media', 'stories']) {
        if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s);
      }
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const req = fn(db.transaction(store, mode).objectStore(store));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export interface StoredIdentity {
  privateKey: CryptoKey; // non-extractable, stored via structured clone
  publicKey: string;
}

export const saveIdentity = (username: string, id: StoredIdentity) =>
  run('identity', 'readwrite', (s) => s.put(id, username));

export const loadIdentity = (username: string) =>
  run<StoredIdentity | undefined>('identity', 'readonly', (s) => s.get(username));

export const saveContact = (me: User, c: Contact) =>
  run('contacts', 'readwrite', (s) => s.put(c, `${me.id}:${c.id}`));

export const loadContacts = (me: User) =>
  run<Contact[]>('contacts', 'readonly', (s) => s.getAll(IDBKeyRange.bound(`${me.id}:`, `${me.id}:\uffff`)));

/**
 * Local history is encrypted at rest with a random, non-extractable AES-GCM "vault" key kept in IndexedDB.
 * This keeps plaintext out of the database, but it is NOT protection against someone who controls this
 * browser profile while you are logged in.
 */
export async function getVault(username: string): Promise<CryptoKey> {
  const k = `vault:${username}`;
  const existing = await run<CryptoKey | undefined>('identity', 'readonly', (s) => s.get(k));
  if (existing) return existing;
  const vault = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  await run('identity', 'readwrite', (s) => s.put(vault, k));
  return vault;
}

export async function setVault(username: string, vault: CryptoKey): Promise<void> {
  const k = `vault:${username}`;
  await run('identity', 'readwrite', (s) => s.put(vault, k));
}

export async function encryptItem(vault: CryptoKey, plaintext: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, vault, enc.encode(plaintext));
  const combined = new Uint8Array(12 + ct.byteLength);
  combined.set(iv, 0);
  combined.set(new Uint8Array(ct), 12);
  return toB64(combined);
}

export async function decryptItem(vault: CryptoKey, b64: string): Promise<string> {
  const combined = fromB64(b64);
  const iv = combined.slice(0, 12);
  const ct = combined.slice(12);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, vault, ct);
  return dec.decode(plain);
}

export async function saveMessage(me: User, vault: CryptoKey, m: Msg) {
  const key = `${me.id}:${m.id}`;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(key) }, vault, enc.encode(JSON.stringify(m)));
  await run('messages', 'readwrite', (s) => s.put({ iv: toB64(iv), ct: toB64(ct) }, key));
}

export async function loadMessages(me: User, vault: CryptoKey): Promise<Msg[]> {
  const range = IDBKeyRange.bound(`${me.id}:`, `${me.id}:\uffff`);
  const [keys, vals] = await Promise.all([
    run<IDBValidKey[]>('messages', 'readonly', (s) => s.getAllKeys(range)),
    run<{ iv: string; ct: string }[]>('messages', 'readonly', (s) => s.getAll(range)),
  ]);
  const out: Msg[] = [];
  for (let i = 0; i < vals.length; i++) {
    try {
      const plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: fromB64(vals[i].iv), additionalData: enc.encode(String(keys[i])) },
        vault,
        fromB64(vals[i].ct),
      );
      out.push(JSON.parse(dec.decode(plain)) as Msg);
    } catch {
      /* skip unreadable record */
    }
  }
  return out;
}

export async function deleteMessages(me: User, ids: string[]) {
  const db = await open();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('messages', 'readwrite');
    for (const id of ids) tx.objectStore('messages').delete(`${me.id}:${id}`);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

const own = (me: User) => IDBKeyRange.bound(`${me.id}:`, `${me.id}:\uffff`);

export const saveGroup = (me: User, g: Group) => run('groups', 'readwrite', (s) => s.put(g, `${me.id}:${g.id}`));
export const loadGroups = (me: User) => run<Group[]>('groups', 'readonly', (s) => s.getAll(own(me)));
export const deleteGroup = (me: User, id: string) => run('groups', 'readwrite', (s) => s.delete(`${me.id}:${id}`));

/** Decrypted media is kept locally, re-encrypted at rest with the vault key (the server copy is deleted after download). */
export async function saveMedia(me: User, vault: CryptoKey, id: string, data: ArrayBuffer, mime: string) {
  const key = `${me.id}:${id}`;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(key) }, vault, data);
  await run('media', 'readwrite', (s) => s.put({ iv, ct, mime }, key));
}

export async function loadMedia(me: User, vault: CryptoKey, id: string): Promise<{ data: ArrayBuffer; mime: string } | null> {
  const key = `${me.id}:${id}`;
  const rec = await run<{ iv: Uint8Array<ArrayBuffer>; ct: ArrayBuffer; mime: string } | undefined>('media', 'readonly', (s) => s.get(key));
  if (!rec) return null;
  try {
    const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: rec.iv, additionalData: enc.encode(key) }, vault, rec.ct);
    return { data, mime: rec.mime };
  } catch {
    return null;
  }
}

export const hasMedia = async (me: User, id: string) => (await run<number>('media', 'readonly', (s) => s.count(`${me.id}:${id}`))) > 0;
export const deleteMedia = (me: User, id: string) => run('media', 'readwrite', (s) => s.delete(`${me.id}:${id}`));

export const saveStory = (me: User, s: Story) => run('stories', 'readwrite', (store) => store.put(s, `${me.id}:${s.id}`));
export const loadStories = (me: User) => run<Story[]>('stories', 'readonly', (store) => store.getAll(own(me)));
export const deleteStory = (me: User, id: string) => run('stories', 'readwrite', (store) => store.delete(`${me.id}:${id}`));

export async function requestPersistentStorage(): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.storage && navigator.storage.persist) {
    return navigator.storage.persist();
  }
  return false;
}

export async function exportBackup(me: User, vault: CryptoKey): Promise<string> {
  const [contacts, groups, msgs] = await Promise.all([
    loadContacts(me),
    loadGroups(me),
    loadMessages(me, vault),
  ]);
  const payload = JSON.stringify({ version: 1, exportedAt: Date.now(), user: me, contacts, groups, messages: msgs });
  return btoa(encodeURIComponent(payload));
}

export async function importBackup(me: User, vault: CryptoKey, base64Data: string): Promise<number> {
  const json = decodeURIComponent(atob(base64Data));
  const data = JSON.parse(json);
  if (!data || !Array.isArray(data.messages)) throw new Error('Invalid backup file');
  let count = 0;
  for (const c of data.contacts || []) await saveContact(me, c);
  for (const g of data.groups || []) await saveGroup(me, g);
  for (const m of data.messages || []) {
    await saveMessage(me, vault, m);
    count++;
  }
  return count;
}
