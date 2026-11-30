# Secure Chat (E2EE)

A high-security, privacy-first, full-featured web application with real-time text messaging, encrypted media sharing, voice messages, WebRTC audio/video calling, 24h status stories, interactive polls, shared task checklists, and privacy-preserving local AI tools.

---

## 🚀 All Phases Completed

### Phase 1 & 5: Authentication, Profiles & Cryptographic Security
- **Zero-Knowledge Architecture:** The server acts purely as a blind relay; it never sees plaintext messages, media, or private keys.
- **Identity Keys:** Local browser generation of ECDH P-256 keys; private keys are stored non-extractable in IndexedDB.
- **Forward Secrecy (Double Ratchet):** Per-message one-time key derivation with self-healing DH ratchet steps; compromise of future keys cannot decrypt past messages.
- **Out-of-Band Safety Numbers:** SHA-256 fingerprint verification to detect and prevent MITM attacks.
- **Disappearing Messages:** Client-side configurable timer (10s, 1m, 1h, 1d) that deletes messages locally and on the server.
- **Profiles & Moderation:** Display name customization, server-enforced user blocking, and explicit user-consented reporting.

### Phase 2: Group Chats, Media Sharing & Voice Messages
- **E2EE Group Chats (up to 20 members):** Client-side fan-out encryption over individual Double Ratchet sessions; the server never learns of group memberships.
- **Encrypted Media:** File and image uploads up to 10 MB encrypted client-side with random AES-GCM keys. The server stores only ciphertext blobs and deletes them immediately upon recipient retrieval (or within 7 days).
- **Voice Messages:** In-browser audio recording with waveform duration display and inline playback.

### Phase 3: Presence, Typing, Read Receipts & Notifications
- **Mutual Opt-in Presence:** Online/offline indicators that only activate when both participants opt in.
- **Ephemeral Typing Indicators:** End-to-end encrypted typing status that is never stored in any database.
- **Read Receipts:** Blue double checkmarks (`✓✓ Read`) transmitted privately via E2EE control packets.
- **Desktop Notifications:** Unread count in tab title and native system notifications without revealing message contents.

### Phase 4: Voice & Video Calls, Status Stories
- **WebRTC Audio & Video Calling:** Peer-to-peer 1-on-1 audio/video calls encrypted end-to-end via DTLS-SRTP.
- **Encrypted Signaling:** WebRTC offer, answer, and ICE candidate exchanges are transmitted over encrypted ephemeral channels.
- **Call Controls:** Live audio mute, video toggle, and full-screen picture-in-picture overlay.
- **24-Hour Stories:** Status stories with text or encrypted photos that expire and clean up automatically after 24 hours.

### Phase 6: Privacy-First Local AI Assistant & Smart Tools
- **On-Device Smart Replies:** Contextual suggested reply pills generated 100% locally in the browser with zero cloud server calls.
- **Local Translation:** One-click message translation running completely offline.
- **Privacy-Preserving Assistant Bot:** Type `/ai <prompt>`, `/calc <math>`, `/flip`, or `/dice` for zero-exposure utility functions.

### Phase 7: Interactive Polls, Shared Checklists & Communities
- **Encrypted Polls:** Interactive poll cards with real-time percentage bars, multi/single vote modes, and voter count syncing.
- **Shared Tasks / Checklists:** Collaborative task lists where members can check/uncheck items in real time.
- **Data Persistence & Backups:** Browser persistent storage requests (`navigator.storage.persist()`) and password-protected encrypted `.secbackup` file export/import.

---

## 🛠️ How to Run

### Step 1: Start PostgreSQL and Redis
```powershell
cd C:\Users\mahab\.gemini\antigravity\scratch\secure-chat
powershell -ExecutionPolicy Bypass -File .\start-services.ps1
```

### Step 2: Start the Backend Server (Port 3001)
```powershell
cd C:\Users\mahab\.gemini\antigravity\scratch\secure-chat\server
npm run dev
```

### Step 3: Start the Frontend Client (Port 5173)
```powershell
cd C:\Users\mahab\.gemini\antigravity\scratch\secure-chat\client
npm run dev
```
Open **http://localhost:5173** in two different browsers or separate profiles to test 1-on-1 and group messaging!
