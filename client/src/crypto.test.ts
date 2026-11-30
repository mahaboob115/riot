// Run: npx tsx src/crypto.test.ts
import assert from 'node:assert/strict';
import { decryptPayload, deriveSessionKey, encryptPayload, generateIdentity, safetyNumber } from './crypto';

const a = await generateIdentity();
const b = await generateIdentity();
const mallory = await generateIdentity();

assert.equal(a.privateKey.extractable, false, 'private key must be non-extractable');
await assert.rejects(crypto.subtle.exportKey('pkcs8', a.privateKey));

const kA = await deriveSessionKey(a.privateKey, a.publicKey, b.publicKey);
const kB = await deriveSessionKey(b.privateKey, b.publicKey, a.publicKey);
const p = { text: 'héllo 🔒', ts: 1, ttl: 10 };
const m1 = await encryptPayload(kA, p, 'a>b');
const m2 = await encryptPayload(kA, p, 'a>b');
assert.notEqual(m1.iv, m2.iv, 'IV must be unique per message');
assert.notEqual(m1.ct, m2.ct);
assert.deepEqual(await decryptPayload(kB, m1.ct, m1.iv, 'a>b'), p);
await assert.rejects(decryptPayload(kB, m1.ct, m1.iv, 'b>a'), 'AAD mismatch must fail');
const bad = Buffer.from(m1.ct, 'base64');
bad[0] ^= 1;
await assert.rejects(decryptPayload(kB, bad.toString('base64'), m1.iv, 'a>b'), 'tampering must fail');
const kM = await deriveSessionKey(mallory.privateKey, mallory.publicKey, a.publicKey);
await assert.rejects(decryptPayload(kM, m1.ct, m1.iv, 'a>b'), 'third party must fail');

const s1 = await safetyNumber(a.publicKey, b.publicKey);
assert.equal(s1, await safetyNumber(b.publicKey, a.publicKey), 'safety number symmetric');
assert.notEqual(s1, await safetyNumber(a.publicKey, mallory.publicKey));
assert.match(s1, /^(\d{5} ){11}\d{5}$/);
console.log('crypto OK', s1);

// ---- file encryption + payload validation (groups / media) ----
import { decryptFile, encryptFile } from './crypto';
const plain = crypto.getRandomValues(new Uint8Array(5000)).buffer as ArrayBuffer;
const f = await encryptFile(plain);
assert.notDeepEqual(Buffer.from(f.cipher), Buffer.from(plain));
assert.deepEqual(Buffer.from(await decryptFile(f.cipher.buffer, f.key, f.iv)), Buffer.from(plain));
const f2 = await encryptFile(plain);
assert.notEqual(f.key, f2.key, 'fresh key per file');
const tampered = new Uint8Array(f.cipher); tampered[10] ^= 1;
await assert.rejects(decryptFile(tampered.buffer, f.key, f.iv), 'tampered file must fail');
await assert.rejects(decryptFile(f2.cipher.buffer, f.key, f.iv), 'wrong key must fail');

import { parsePayload, encodePayload } from './crypto';
const U = '123e4567-e89b-42d3-a456-426614174000';
const ok = (o: object) => parsePayload(encodePayload({ text: '', ts: 1, ttl: 0, ...o } as never));
ok({ kind: 'group', group: { id: U, name: 'g', members: [U], admin: U, v: 1 } });
ok({ gid: U, mid: U, media: { id: 'a'.repeat(32), key: 'A'.repeat(44), iv: 'A'.repeat(16), name: 'x.png', mime: 'image/png', size: 10, kind: 'image' } });
for (const bad of [
  { kind: 'group' },
  { kind: 'wat' },
  { gid: 'not-a-uuid' },
  { kind: 'group', group: { id: U, name: 'g'.repeat(61), members: [U], admin: U, v: 1 } },
  { kind: 'group', group: { id: U, name: 'g', members: ['x'], admin: U, v: 1 } },
  { media: { id: 'zz', key: 'A'.repeat(44), iv: 'A'.repeat(16), name: 'x', mime: 'a/b', size: 1, kind: 'file' } },
  { media: { id: 'a'.repeat(32), key: 'A'.repeat(44), iv: 'A'.repeat(16), name: 'x', mime: 'a/b', size: 99999999, kind: 'file' } },
  { media: { id: 'a'.repeat(32), key: 'A'.repeat(44), iv: 'A'.repeat(16), name: 'x', mime: 'a/b', size: 1, kind: 'exe' } },
]) assert.throws(() => ok(bad), JSON.stringify(bad).slice(0, 60));
console.log('media + group payload OK');
