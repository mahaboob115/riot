/**
 * Double Ratchet over native Web Crypto (P-256 ECDH + HMAC-SHA256 KDFs + AES-GCM-256).
 *
 *  - Each message uses a one-time key derived from a hash chain; the chain key is replaced after use,
 *    so a later key compromise cannot decrypt earlier messages (forward secrecy).
 *  - Every change of direction performs a fresh ECDH ("DH ratchet"), so security heals after a compromise.
 *  - All secret keys are non-extractable CryptoKeys; they live in IndexedDB, never as raw bytes in JS.
 *
 * Bootstrapping without server-side prekeys: both sides derive the initial root key from the static
 * identity ECDH. Role A (smaller user id) starts with a DH ratchet step against B's identity key. Role B can
 * send immediately from a "first flight" chain. Consequence: until the first reply round-trips, messages are
 * protected by chain-key deletion but the initial root is still derivable from the two identity keys
 * (full X3DH prekeys would close this; see docs/DESIGN.md).
 */
import { fromB64, importPublicKey, toB64 } from './crypto';

const subtle = crypto.subtle;
const enc = new TextEncoder();
const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const;
const VERSION = 2;
const HEADER_LEN = 74; // version(1) + dh(65) + pn(4) + n(4)
const MAX_SKIP = 1000;
const MAX_STORED = 2000;

type U8 = Uint8Array<ArrayBuffer>;

export interface RatchetState {
  rk: CryptoKey; // HMAC root key
  dhsPriv: CryptoKey;
  dhsPub: string;
  dhr: string | null;
  cks: CryptoKey | null;
  ckr: CryptoKey | null;
  ns: number;
  nr: number;
  pn: number;
  skipped: { id: string; key: CryptoKey }[];
  /** Identity keys this session was bootstrapped against; a mismatch forces a fresh session. */
  peerKey: string;
  myKey: string;
}

function cat(...parts: (ArrayBuffer | Uint8Array)[]): U8 {
  const arrs = parts.map((p) => (p instanceof Uint8Array ? p : new Uint8Array(p)));
  const out = new Uint8Array(new ArrayBuffer(arrs.reduce((n, a) => n + a.length, 0)));
  let o = 0;
  for (const a of arrs) {
    out.set(a, o);
    o += a.length;
  }
  return out;
}

const importHmac = (raw: ArrayBuffer) => subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
const hmac = (key: CryptoKey, data: U8) => subtle.sign('HMAC', key, data);
const byte = (b: number) => new Uint8Array(new ArrayBuffer(1)).fill(b);

async function dh(priv: CryptoKey, pubB64: string): Promise<ArrayBuffer> {
  return subtle.deriveBits({ name: 'ECDH', public: await importPublicKey(pubB64) }, priv, 256);
}

async function genPair(): Promise<{ priv: CryptoKey; pub: string }> {
  const kp = await subtle.generateKey(ECDH, false, ['deriveBits']);
  return { priv: kp.privateKey, pub: toB64(await subtle.exportKey('raw', kp.publicKey)) };
}

async function kdfRk(rk: CryptoKey, dhOut: ArrayBuffer): Promise<[CryptoKey, CryptoKey]> {
  const a = await hmac(rk, cat(dhOut, byte(1)));
  const b = await hmac(rk, cat(dhOut, byte(2)));
  return [await importHmac(a), await importHmac(b)];
}

async function kdfCk(ck: CryptoKey): Promise<[CryptoKey, CryptoKey]> {
  const mk = await hmac(ck, byte(1));
  const next = await hmac(ck, byte(2));
  return [await subtle.importKey('raw', mk, 'AES-GCM', false, ['encrypt', 'decrypt']), await importHmac(next)];
}

export async function initSession(role: 'A' | 'B', myPriv: CryptoKey, myPub: string, peerPub: string): Promise<RatchetState> {
  const secret = await dh(myPriv, peerPub);
  const [x, y] = myPub < peerPub ? [myPub, peerPub] : [peerPub, myPub];
  const salt = await subtle.digest('SHA-256', cat(fromB64(x), fromB64(y)));
  const hkdf = await subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  const rk0bits = await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('secure-chat/v2/root') }, hkdf, 256);
  const rk0 = await importHmac(rk0bits);
  const bFirst = await importHmac(await hmac(rk0, enc.encode('B-first') as U8));
  const base = { ns: 0, nr: 0, pn: 0, skipped: [], peerKey: peerPub, myKey: myPub };
  if (role === 'A') {
    const e = await genPair();
    const [rk, cks] = await kdfRk(rk0, await dh(e.priv, peerPub));
    return { ...base, rk, dhsPriv: e.priv, dhsPub: e.pub, dhr: peerPub, cks, ckr: bFirst };
  }
  return { ...base, rk: rk0, dhsPriv: myPriv, dhsPub: myPub, dhr: null, cks: bFirst, ckr: null };
}

function encodeHeader(dhPub: string, pn: number, n: number): U8 {
  const out = new Uint8Array(new ArrayBuffer(HEADER_LEN));
  out[0] = VERSION;
  out.set(fromB64(dhPub), 1);
  const v = new DataView(out.buffer);
  v.setUint32(66, pn);
  v.setUint32(70, n);
  return out;
}

function decodeHeader(b: U8) {
  if (b[0] !== VERSION || b[1] !== 4) throw new Error('bad header');
  const v = new DataView(b.buffer, b.byteOffset);
  return { dh: toB64(b.subarray(1, 66)), pn: v.getUint32(66), n: v.getUint32(70) };
}

export async function ratchetEncrypt(st: RatchetState, plaintext: U8, aad: string): Promise<{ state: RatchetState; ct: string; iv: string }> {
  if (!st.cks) throw new Error('no sending chain');
  const [mk, next] = await kdfCk(st.cks);
  const header = encodeHeader(st.dhsPub, st.pn, st.ns);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: cat(enc.encode(aad), header), tagLength: 128 }, mk, plaintext);
  return { state: { ...st, cks: next, ns: st.ns + 1 }, ct: toB64(cat(header, body)), iv: toB64(iv) };
}

async function skip(w: RatchetState, until: number) {
  if (!w.ckr || w.dhr === null) return;
  if (until - w.nr > MAX_SKIP) throw new Error('too many skipped messages');
  while (w.nr < until) {
    const [mk, next] = await kdfCk(w.ckr);
    w.ckr = next;
    w.skipped.push({ id: `${w.dhr}:${w.nr}`, key: mk });
    w.nr++;
  }
  while (w.skipped.length > MAX_STORED) w.skipped.shift();
}

async function dhRatchet(w: RatchetState, newDhr: string) {
  w.pn = w.ns;
  w.ns = 0;
  w.nr = 0;
  w.dhr = newDhr;
  [w.rk, w.ckr] = await kdfRk(w.rk, await dh(w.dhsPriv, newDhr));
  const e = await genPair();
  w.dhsPriv = e.priv;
  w.dhsPub = e.pub;
  [w.rk, w.cks] = await kdfRk(w.rk, await dh(e.priv, newDhr));
}

/** Works on a copy: a forged or corrupt message can never advance or corrupt the real state. */
export async function ratchetDecrypt(st: RatchetState, ct: string, iv: string, aad: string): Promise<{ state: RatchetState; plain: U8 }> {
  const blob = fromB64(ct);
  if (blob.length < HEADER_LEN + 16) throw new Error('short message');
  const headerBytes = blob.slice(0, HEADER_LEN);
  const h = decodeHeader(headerBytes);
  const ivBytes = fromB64(iv);
  if (ivBytes.length !== 12) throw new Error('bad iv');

  const w: RatchetState = { ...st, skipped: [...st.skipped] };
  const id = `${h.dh}:${h.n}`;
  const si = w.skipped.findIndex((s) => s.id === id);
  let mk: CryptoKey;
  if (si >= 0) {
    mk = w.skipped[si].key;
    w.skipped.splice(si, 1);
  } else {
    if (h.dh !== w.dhr) {
      await skip(w, h.pn);
      await dhRatchet(w, h.dh);
    }
    if (h.n < w.nr) throw new Error('replayed or stale message');
    await skip(w, h.n);
    if (!w.ckr) throw new Error('no receiving chain');
    [mk, w.ckr] = await kdfCk(w.ckr);
    w.nr++;
  }
  const plain = await subtle.decrypt(
    { name: 'AES-GCM', iv: ivBytes, additionalData: cat(enc.encode(aad), headerBytes), tagLength: 128 },
    mk,
    blob.slice(HEADER_LEN),
  );
  return { state: w, plain: new Uint8Array(plain) };
}
