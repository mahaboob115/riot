# Secure Chat – Design

## 1. Database schema (PostgreSQL) – `server/db/schema.sql`

```sql
users(
  id             UUID PK DEFAULT gen_random_uuid(),
  username       TEXT UNIQUE NOT NULL CHECK (username ~ '^[a-z0-9_]{3,32}$'),
  password_hash  TEXT NOT NULL,           -- Argon2id (m=19 MiB, t=2, p=1)
  public_key     TEXT NOT NULL,           -- base64 raw P-256 point (65 bytes)
  key_updated_at TIMESTAMPTZ,
  created_at     TIMESTAMPTZ
)
```
Nothing else is persisted in Postgres: no messages, no contact graph, no private keys.

## 2. Redis layout (ephemeral)

| Key | Type | Content | TTL |
|---|---|---|---|
| `sess:<sha256(token)>` | string | userId | 12 h |
| `q:<recipientId>` | hash | field `<senderId>:<msgId>` → `{from,ct,iv,ts}` (ciphertext only) | 7 d (safety net) |
| `r:<senderId>` | hash | delivery receipts for offline senders (msg id only) | 7 d |

A queue field is `HDEL`-ed the instant the recipient ACKs → ciphertext is permanently gone.

## 3. WebSocket protocol (JSON, `/ws`)

Auth is the first frame (token never appears in a URL/log). 5 s auth timeout, 16 KiB max frame, token bucket per connection.

```
C→S {t:"auth", token}
S→C {t:"ready"}                         then flush queued {t:"msg"} + receipts
C→S {t:"send", id, to, ct, iv}          id = client UUID
S→C {t:"sent", id}                      server accepted (state: Sent)
S→C {t:"msg", id, from, ct, iv, ts}     to recipient (all of its sockets)
C→S {t:"ack", from, id}                 recipient decrypted & stored → server deletes blob
S→C {t:"delivered", id}                 to original sender (state: Delivered)
S→C {t:"err", code, id?}
```
Message states: **Sending → Sent → Delivered → Verified**. *Verified* = delivered to a
contact whose safety number you have marked as verified (client-side only).

```mermaid
sequenceDiagram
  participant A as Alice (browser)
  participant S as Server (blind relay)
  participant B as Bob (browser)
  A->>S: send {id,to,ct,iv}
  S->>S: HSET q:bob (ciphertext)
  S-->>A: sent
  S-->>B: msg (or on next connect)
  B->>B: ECDH+HKDF → AES-GCM decrypt
  B->>S: ack {from,id}
  S->>S: HDEL q:bob  (permanent delete)
  S-->>A: delivered
```

## 4. Cryptography

* Identity: ECDH P-256 key pair generated in the browser. Private key is **non-extractable** and stored as a `CryptoKey` in IndexedDB. Only the raw public key is uploaded.
* Session key: `ECDH(deriveBits)` → `HKDF-SHA256` (salt = SHA-256 of the sorted public keys, info = `secure-chat/v1/aes-gcm`) → AES-GCM-256 key (non-extractable).
* Each message: fresh random 96-bit IV; AAD = `senderId>recipientId` (stops reflection/redirect); plaintext JSON `{text, ts, ttl}` padded to 256-byte buckets.
* Safety number: SHA-256(sorted raw public keys) rendered as 12 groups of 5 digits. Peer keys are pinned on first contact (TOFU); a changed server-side key blocks sending until the user accepts it.

## 5. Known limitations (intentional MVP trade-offs)

* No forward secrecy / ratchet (static-static ECDH). A leaked private key decrypts captured ciphertext. Next step: X3DH + Double Ratchet.
* Message history is memory-only on the client (never written to disk). Reload = history gone.
* A new browser/device generates a new key; old messages can't be decrypted and peers see a key-change warning.
* The server serves the JS, so a compromised server could ship malicious code. Mitigate with strict CSP (done), SRI, and ideally a signed/native client.
* Metadata (who talks to whom, when) is visible to the server.
* Single server instance (in-process socket map). Multi-instance requires Redis pub/sub.

## 6. Forward secrecy (Double Ratchet) – `client/src/ratchet.ts`

* Messages and read receipts are encrypted with a per-message key from a hash-chain ratchet; chain keys are replaced after use, and a fresh ECDH ratchet step happens whenever the conversation changes direction. Out-of-order delivery is handled via skipped-key storage (max 1000 gap, 2000 stored); replays and forged messages are rejected without touching state.
* Wire format of `ct`: `0x02 | sender ratchet pub (65) | pn (4) | n (4) | AES-GCM ciphertext`. The header is authenticated as AAD together with `senderId>recipientId`.
* All chain/root/message keys are non-extractable CryptoKeys persisted in IndexedDB (`ratchets` store).
* Bootstrap without prekeys: the root is derived from the static identity ECDH. The smaller user id acts as initiator. **Limitation:** until the first reply round-trips, the initial root is derivable from the two identity keys, so forward secrecy for the very first flight is weaker. Full X3DH (server-stored signed prekeys) would close this.
* Typing indicators remain on the static session key (ephemeral, never stored).
* Changing a contact's accepted key (or your own) automatically starts a new session.
