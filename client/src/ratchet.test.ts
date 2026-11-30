// Run from server/: npx tsx ../client/src/ratchet.test.ts
import assert from 'node:assert/strict';
import { generateIdentity, encodePayload, parsePayload } from './crypto';
import { initSession, ratchetDecrypt, ratchetEncrypt, type RatchetState } from './ratchet';

const a = await generateIdentity();
const b = await generateIdentity();
const mallory = await generateIdentity();
let A: RatchetState = await initSession('A', a.privateKey, a.publicKey, b.publicKey);
let B: RatchetState = await initSession('B', b.privateKey, b.publicKey, a.publicKey);

const AAD_AB = 'a>b';
const AAD_BA = 'b>a';
const p = (text: string) => encodePayload({ text, ts: 1, ttl: 0 });
const text = (u: Uint8Array) => parsePayload(u).text;

async function send(from: 'A' | 'B', t: string) {
  const st = from === 'A' ? A : B;
  const r = await ratchetEncrypt(st, p(t), from === 'A' ? AAD_AB : AAD_BA);
  if (from === 'A') A = r.state;
  else B = r.state;
  return r;
}
async function recv(to: 'A' | 'B', m: { ct: string; iv: string }) {
  const st = to === 'A' ? A : B;
  const r = await ratchetDecrypt(st, m.ct, m.iv, to === 'A' ? AAD_BA : AAD_AB); // AAD = sender>recipient
  if (to === 'A') A = r.state;
  else B = r.state;
  return text(r.plain);
}

// B can speak first (first-flight chain); A reads it.
const b1 = await send('B', 'b-first-1');
const b2 = await send('B', 'b-first-2');
assert.equal(await recv('A', b1), 'b-first-1');

// A replies (DH ratchet), B reads in order.
const a1 = await send('A', 'a1');
const a2 = await send('A', 'a2');
const a3 = await send('A', 'a3');
assert.equal(await recv('B', a1), 'a1');
// out of order delivery: a3 before a2
assert.equal(await recv('B', a3), 'a3');
assert.equal(await recv('B', a2), 'a2');

// late first-flight message arrives after the ratchet advanced
assert.equal(await recv('A', b2), 'b-first-2');

// ping-pong across many direction changes
for (let i = 0; i < 10; i++) {
  assert.equal(await recv('A', await send('B', `b${i}`)), `b${i}`);
  assert.equal(await recv('B', await send('A', `a${i}`)), `a${i}`);
}

// replay is rejected, and a rejected message does not corrupt state
const m = await send('A', 'once');
assert.equal(await recv('B', m), 'once');
await assert.rejects(recv('B', m), 'replay must fail');
assert.equal(await recv('B', await send('A', 'after-replay')), 'after-replay');

// tampering (ciphertext, header, AAD) is rejected without advancing state
const t = await send('A', 'tamper');
const raw = Buffer.from(t.ct, 'base64');
raw[raw.length - 1] ^= 1;
await assert.rejects(recv('B', { ct: raw.toString('base64'), iv: t.iv }));
const raw2 = Buffer.from(t.ct, 'base64');
raw2[70] ^= 1; // header n
await assert.rejects(recv('B', { ct: raw2.toString('base64'), iv: t.iv }));
await assert.rejects(ratchetDecrypt(B, t.ct, t.iv, 'wrong-aad'));
assert.equal(await recv('B', t), 'tamper', 'genuine message still decrypts after forged attempts');

// third party cannot read
const M = await initSession('B', mallory.privateKey, mallory.publicKey, a.publicKey);
const x = await send('A', 'secret');
await assert.rejects(ratchetDecrypt(M, x.ct, x.iv, AAD_AB));

// forward secrecy: a message key is gone once used (cannot decrypt again from the new state)
const fs = await send('A', 'fs');
assert.equal(await recv('B', fs), 'fs');
await assert.rejects(ratchetDecrypt(B, fs.ct, fs.iv, AAD_AB));

console.log('ratchet OK');
