/**
 * Client-side crypto – native Web Crypto API only, no custom primitives.
 *  - ECDH P-256 identity keys (private key non-extractable)
 *  - ECDH -> HKDF-SHA256 -> AES-GCM-256 session key
 *  - AES-GCM with a fresh random 96-bit IV per message, AAD-bound to sender/recipient
 *  - SHA-256 safety numbers
 */
import type { CallSignal, Group, MediaRef, PollData, Story, TaskData } from './types';

const enc = new TextEncoder();
const dec = new TextDecoder();
const subtle = crypto.subtle;
const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const;
const PAD_BLOCK = 256;

export function toB64(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export function fromB64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export interface Identity {
  privateKey: CryptoKey;
  publicKey: string; // base64 raw uncompressed P-256 point (65 bytes)
}

/** Generate an identity key pair. */
export async function generateIdentity(): Promise<Identity> {
  const pair = await subtle.generateKey(ECDH, /* extractable */ true, ['deriveBits']);
  // The public half of a pair is always exportable, regardless of the flag above.
  const raw = await subtle.exportKey('raw', pair.publicKey);
  return { privateKey: pair.privateKey, publicKey: toB64(raw) };
}

export async function deriveVaultKey(username: string, password: string): Promise<CryptoKey> {
  const baseKey = await subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'PBKDF2', salt: enc.encode('secure-chat-vault-v1:' + username.toLowerCase().trim()), iterations: 100000, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    /* extractable */ true,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptKeyBundle(vaultKey: CryptoKey, privateKey: CryptoKey): Promise<string> {
  const pkcs8 = await subtle.exportKey('pkcs8', privateKey);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, vaultKey, pkcs8);
  const combined = new Uint8Array(12 + ct.byteLength);
  combined.set(iv, 0);
  combined.set(new Uint8Array(ct), 12);
  return toB64(combined);
}

export async function decryptKeyBundle(vaultKey: CryptoKey, bundleB64: string): Promise<CryptoKey> {
  const combined = fromB64(bundleB64);
  const iv = combined.slice(0, 12);
  const ct = combined.slice(12);
  const pkcs8 = await subtle.decrypt({ name: 'AES-GCM', iv }, vaultKey, ct);
  return subtle.importKey('pkcs8', pkcs8, ECDH, /* extractable */ true, ['deriveBits']);
}

export function importPublicKey(rawB64: string): Promise<CryptoKey> {
  return subtle.importKey('raw', fromB64(rawB64), ECDH, false, []);
}

/** Derive the AES-GCM-256 key shared by (myPrivate, peerPublic). Symmetric for both parties. */
export async function deriveSessionKey(
  myPrivate: CryptoKey,
  myPublicB64: string,
  peerPublicB64: string,
): Promise<CryptoKey> {
  const peer = await importPublicKey(peerPublicB64);
  const secret = await subtle.deriveBits({ name: 'ECDH', public: peer }, myPrivate, 256);
  const hkdfKey = await subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
  const salt = await subtle.digest('SHA-256', sortedKeyBytes(myPublicB64, peerPublicB64));
  return subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('secure-chat/v1/aes-gcm') },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export interface Payload {
  /** Absent/'msg' = chat message; 'read' = read receipt; 'typing'; 'group' = group create/update; 'gleave' = leaving a group; 'call_signal' = WebRTC signaling; 'story' = status story; 'poll_vote' = poll vote; 'task_toggle' = task item toggle; 'reaction' = emoji reaction; 'pin' = pinned message; 'edit' = edited message; 'delete' = deleted message. */
  kind?: 'msg' | 'read' | 'typing' | 'group' | 'gleave' | 'call_signal' | 'story' | 'poll_vote' | 'task_toggle' | 'reaction' | 'pin' | 'edit' | 'delete';
  text: string;
  ts: number;
  ttl: number; // disappearing-message timer in seconds, 0 = off
  ids?: string[];
  /** Group message: conversation id and the sender's logical message id. */
  gid?: string;
  mid?: string;
  media?: MediaRef;
  group?: Omit<Group, 'ttl'>;
  signal?: CallSignal;
  story?: Story;
  poll?: PollData;
  task?: TaskData;
  voteOptionId?: string;
  taskItemId?: string;
  reactionEmoji?: string;
  pinned?: boolean;
}

function pad(json: string): Uint8Array<ArrayBuffer> {
  const raw = enc.encode(json);
  const size = Math.ceil((raw.length + 1) / PAD_BLOCK) * PAD_BLOCK;
  const out = new Uint8Array(new ArrayBuffer(size)).fill(0x20); // JSON ignores trailing spaces
  out.set(raw);
  return out;
}

/** Encrypt with a unique random 96-bit IV. `aad` is authenticated but not encrypted. */
export async function encryptPayload(
  key: CryptoKey,
  payload: Payload,
  aad: string,
): Promise<{ ct: string; iv: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(aad), tagLength: 128 },
    key,
    pad(JSON.stringify(payload)),
  );
  return { ct: toB64(ct), iv: toB64(iv) };
}

/** Throws if the ciphertext, IV or AAD were tampered with. */
export async function decryptPayload(
  key: CryptoKey,
  ct: string,
  iv: string,
  aad: string,
): Promise<Payload> {
  const ivBytes = fromB64(iv);
  if (ivBytes.length !== 12) throw new Error('bad iv');
  const plain = await subtle.decrypt(
    { name: 'AES-GCM', iv: ivBytes, additionalData: enc.encode(aad), tagLength: 128 },
    key,
    fromB64(ct),
  );
  return parsePayload(new Uint8Array(plain));
}

function sortedKeyBytes(a: string, b: string): Uint8Array<ArrayBuffer> {
  const [first, second] = a < b ? [a, b] : [b, a];
  const x = fromB64(first);
  const y = fromB64(second);
  const out = new Uint8Array(new ArrayBuffer(x.length + y.length));
  out.set(x);
  out.set(y, x.length);
  return out;
}

/** 60-digit safety number (12 groups of 5) over SHA-256 of both sorted public keys. */
export async function safetyNumber(pubA: string, pubB: string): Promise<string> {
  const hash = new Uint8Array(await subtle.digest('SHA-256', sortedKeyBytes(pubA, pubB)));
  const groups: string[] = [];
  for (let i = 0; i < 12; i++) {
    const v = (hash[i * 2] << 8) | hash[i * 2 + 1];
    groups.push(String(v % 100000).padStart(5, '0'));
  }
  return groups.join(' ');
}

/** Serialize + pad a payload (used with the ratchet, which does its own AES-GCM). */
export function encodePayload(payload: Payload): Uint8Array<ArrayBuffer> {
  return pad(JSON.stringify(payload));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS = ['msg', 'read', 'typing', 'group', 'gleave', 'call_signal', 'story', 'poll_vote', 'task_toggle', 'reaction', 'pin', 'edit', 'delete'];
const MEDIA_KINDS = ['image', 'audio', 'file'];
export const MAX_MEDIA_BYTES = 10 * 1024 * 1024;

/** Everything here comes from another user, so every field is validated. */
export function parsePayload(bytes: Uint8Array): Payload {
  const p = JSON.parse(dec.decode(bytes)) as Payload;
  const bad = () => new Error('bad payload');
  const isUuid = (v: unknown) => typeof v === 'string' && UUID.test(v);
  if (typeof p.text !== 'string' || typeof p.ts !== 'number' || typeof p.ttl !== 'number') throw bad();
  if (p.kind !== undefined && !KINDS.includes(p.kind)) throw bad();
  if (p.ids !== undefined && (!Array.isArray(p.ids) || p.ids.length > 100 || p.ids.some((i) => typeof i !== 'string'))) throw bad();
  if (p.gid !== undefined && !isUuid(p.gid)) throw bad();
  if (p.mid !== undefined && !isUuid(p.mid)) throw bad();
  if (p.group !== undefined) {
    const g = p.group;
    if (
      !g || !isUuid(g.id) || typeof g.name !== 'string' || g.name.length > 60 || !Array.isArray(g.members) || g.members.length > 50 ||
      !g.members.every(isUuid) || !(g.admin === null || isUuid(g.admin)) || !Number.isInteger(g.v)
    ) throw bad();
  }
  if (p.media !== undefined) {
    const m = p.media;
    if (
      !m || typeof m.id !== 'string' || !/^[a-f0-9]{32}$/.test(m.id) || typeof m.key !== 'string' || m.key.length !== 44 ||
      typeof m.iv !== 'string' || m.iv.length !== 16 || typeof m.name !== 'string' || m.name.length > 200 ||
      typeof m.mime !== 'string' || m.mime.length > 100 || typeof m.size !== 'number' || m.size < 0 || m.size > MAX_MEDIA_BYTES ||
      !MEDIA_KINDS.includes(m.kind) || (m.dur !== undefined && !(typeof m.dur === 'number' && m.dur >= 0 && m.dur <= 3600))
    ) throw bad();
  }
  if ((p.kind === 'group' && !p.group) || (p.kind === 'gleave' && !p.gid)) throw bad();
  return p;
}

/** Encrypt a file with a fresh random AES-GCM-256 key. The key is shared only inside E2EE messages. */
export async function encryptFile(plain: ArrayBuffer): Promise<{ cipher: Uint8Array<ArrayBuffer>; key: string; iv: string }> {
  const key = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv, tagLength: 128 }, key, plain);
  return { cipher: new Uint8Array(ct), key: toB64(await subtle.exportKey('raw', key)), iv: toB64(iv) };
}

export async function decryptFile(cipher: ArrayBuffer | Uint8Array<ArrayBuffer>, keyB64: string, ivB64: string): Promise<ArrayBuffer> {
  const key = await subtle.importKey('raw', fromB64(keyB64), 'AES-GCM', false, ['decrypt']);
  const buf = cipher instanceof Uint8Array ? (cipher.buffer as ArrayBuffer) : cipher;
  return subtle.decrypt({ name: 'AES-GCM', iv: fromB64(ivB64), tagLength: 128 }, key, buf);
}
