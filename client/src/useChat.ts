import { useCallback, useEffect, useRef, useState } from 'react';
import type { CallSession, CallSignal, CallType, Contact, Group, MediaRef, Msg, PollData, Session, Settings, Story, TaskData, User } from './types';
import { decryptFile, decryptPayload, deriveSessionKey, encodePayload, encryptFile, encryptPayload, MAX_MEDIA_BYTES, parsePayload, toB64, type Payload } from './crypto';
import { initSession, ratchetDecrypt, ratchetEncrypt, type RatchetState } from './ratchet';
import {
  decryptItem, deleteGroup, deleteMedia, deleteMessages, deleteRatchet, deleteStory, encryptItem, exportBackup, getVault, hasMedia, importBackup, loadContacts, loadGroups,
  loadMedia, loadMessages, loadRatchet, loadStories, requestPersistentStorage, saveContact, saveGroup, saveMedia, saveMessage, saveRatchet, saveStory,
} from './keystore';
import { blockUser, deleteSyncItems, fetchMedia, fetchSyncItems, getApiBase, listBlocks, lookupPeer, lookupUser, pushSyncItems, setProfile, type SyncItem, unblockUser, uploadMedia } from './api';
import { loadSettings, saveSettings } from './settings';
import { WebRTCManager } from './webrtc';
import { evaluateBotCommand } from './ai';
import { playMessageReceived } from './ringtone';

export const activeKey = (c: Contact) => (c.keyChanged && c.latestKey ? c.latestKey : c.publicKey);
export const MAX_GROUP = 20;

interface ServerMsg {
  t: string;
  id?: string;
  from?: string;
  ct?: string;
  iv?: string;
  code?: string;
  online?: boolean;
  presence?: boolean;
  lastSeen?: number;
}

const sig = (m: Msg) => `${m.state}${m.failed ? 1 : 0}${m.rcpt ? 1 : 0}`;
const cleanName = (u: string) => u.trim().toLowerCase().replace(/^@/, '');

export function useChat(session: Session, onAuthFail: () => void) {
  const { user, privateKey, token } = session;
  const [contacts, setContacts] = useState<Record<string, Contact>>({});
  const [groups, setGroups] = useState<Record<string, Group>>({});
  const [messages, setMessages] = useState<Msg[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [online, setOnline] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unread, setUnread] = useState<Record<string, number>>(() => {
    try {
      return JSON.parse(localStorage.getItem(`unread_${user.id}`) || '{}');
    } catch {
      return {};
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(`unread_${user.id}`, JSON.stringify(unread));
    } catch {
      // ignore quota
    }
    const total = Object.values(unread).reduce((a, b) => a + b, 0);
    const nav = navigator as Navigator & { setAppBadge?: (n: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    if (total > 0 && nav.setAppBadge) void nav.setAppBadge(total).catch(() => undefined);
    else if (total === 0 && nav.clearAppBadge) void nav.clearAppBadge().catch(() => undefined);
  }, [unread, user.id]);
  const [settings, setSettings] = useState<Settings>(() => loadSettings(user.id));
  const [myPresence, setMyPresence] = useState(false);
  const [presence, setPresence] = useState<Record<string, boolean>>({});
  const [lastSeen, setLastSeen] = useState<Record<string, number>>(() => {
    try {
      return JSON.parse(localStorage.getItem(`last_seen_${user.id}`) || '{}');
    } catch {
      return {};
    }
  });
  const [typing, setTyping] = useState<Record<string, number>>({});
  const [blocked, setBlocked] = useState<Set<string>>(new Set());
  const [displayName, setDisplayName] = useState(user.displayName ?? '');
  const [bio, setBio] = useState(user.bio ?? 'Hey there! I am using Riot.');
  const [visible, setVisible] = useState(!document.hidden);
  const [mediaStatus, setMediaStatus] = useState<Record<string, 'loading' | 'ready' | 'failed'>>({});
  const [uploading, setUploading] = useState(false);

  // Calling state
  const [callSession, setCallSession] = useState<CallSession | null>(null);
  const callSessionRef = useRef<CallSession | null>(null);
  callSessionRef.current = callSession;
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [isScreenSharing, setIsScreenSharing] = useState(false);
  const [callFacingMode, setCallFacingMode] = useState<'user' | 'environment'>('user');
  const webrtcRef = useRef<WebRTCManager | null>(null);
  const pendingOfferRef = useRef<{ peerId: string; sdp: string; callType: CallType } | null>(null);
  const earlyCandidatesRef = useRef<RTCIceCandidateInit[]>([]);
  const callStartTimeRef = useRef<number | null>(null);

  const recordCallInChat = useCallback(
    (peerId: string, type: CallType, mine: boolean, status: 'completed' | 'missed' | 'declined', durationSec: number) => {
      const m: Msg = {
        id: crypto.randomUUID(),
        peerId,
        from: mine ? undefined : peerId,
        mine,
        text: '',
        ts: Date.now(),
        state: 'delivered',
        call: {
          type,
          durationSec,
          status,
        },
      };
      setMessages((prev) => [...prev, m]);
    },
    [],
  );

  // Stories state
  const [stories, setStories] = useState<Record<string, Story[]>>({});
  const [inAppNotif, setInAppNotif] = useState<{ id: string; convId: string; sender: string; body: string } | null>(null);

  const activeRef = useRef<string | null>(null);
  const settingsRef = useRef(settings);
  const blockedRef = useRef(blocked);
  const contactsRef = useRef(contacts);
  const groupsRef = useRef(groups);
  const wsRef = useRef<WebSocket | null>(null);
  const keyCache = useRef(new Map<string, CryptoKey>());
  const peerCache = useRef(new Map<string, User>());
  const seen = useRef(new Set<string>());
  const chain = useRef<Promise<void>>(Promise.resolve());
  const lastTypingSent = useRef(0);
  const tidToMid = useRef(new Map<string, string>());
  const pendingRef = useRef(new Map<string, Set<string>>());
  const mediaOf = useRef(new Map<string, string>());

  const vaultP = useRef<Promise<CryptoKey> | null>(null);
  const vault = useCallback(() => (vaultP.current ??= getVault(user.username)), [user.username]);

  const open = useCallback((id: string) => {
    activeRef.current = id;
    setActive(id);
    setUnread((u) => {
      if (!u[id]) return u;
      const { [id]: _drop, ...rest } = u;
      return rest;
    });
    // Clear any OS notifications for this conversation so Android stack resets cleanly
    if ('serviceWorker' in navigator) {
      void navigator.serviceWorker.ready
        .then((reg) => reg.getNotifications({ tag: `riot-msg-${id}` }))
        .then((list) => list.forEach((n) => n.close()))
        .catch(() => undefined);
    }
  }, []);

  const putContact = useCallback(
    (c: Contact) => {
      contactsRef.current = { ...contactsRef.current, [c.id]: c };
      setContacts(contactsRef.current);
      void saveContact(user, c);
      const v = vaultRef.current;
      if (v) {
        void encryptItem(v, JSON.stringify(c)).then((data) => {
          void pushSyncItems([{ id: c.id, kind: 'contact', peerId: c.id, data }]);
        });
      }
    },
    [user],
  );

  const putGroup = useCallback(
    (g: Group) => {
      groupsRef.current = { ...groupsRef.current, [g.id]: g };
      setGroups(groupsRef.current);
      void saveGroup(user, g);
      const v = vaultRef.current;
      if (v) {
        void encryptItem(v, JSON.stringify(g)).then((data) => {
          void pushSyncItems([{ id: g.id, kind: 'group', peerId: g.id, data }]);
        });
      }
    },
    [user],
  );

  const dropGroup = useCallback(
    (id: string) => {
      const { [id]: _d, ...rest } = groupsRef.current;
      groupsRef.current = rest;
      setGroups(rest);
      void deleteGroup(user, id);
      void deleteSyncItems([id]).catch(() => undefined);
      setMessages((p) => {
        const removedIds = p.filter((m) => m.peerId === id).map((m) => m.id);
        if (removedIds.length) void deleteSyncItems(removedIds).catch(() => undefined);
        return p.filter((m) => m.peerId !== id);
      });
      setUnread((u) => {
        if (!u[id]) return u;
        const { [id]: _, ...next } = u;
        return next;
      });
      if (activeRef.current === id) {
        activeRef.current = null;
        setActive(null);
      }
    },
    [user],
  );

  const sessionKey = useCallback(
    async (c: Contact) => {
      const pub = activeKey(c);
      const k = `${c.id}:${pub}`;
      let key = keyCache.current.get(k);
      if (!key) {
        key = await deriveSessionKey(privateKey, user.publicKey, pub);
        keyCache.current.set(k, key);
      }
      return key;
    },
    [privateKey, user.publicKey],
  );

  const ratchets = useRef(new Map<string, RatchetState>());
  const locks = useRef(new Map<string, Promise<unknown>>());
  const withPeer = useCallback(<T,>(id: string, fn: () => Promise<T>): Promise<T> => {
    const next = (locks.current.get(id) ?? Promise.resolve()).catch(() => undefined).then(fn);
    locks.current.set(id, next);
    return next;
  }, []);

  const getRatchet = useCallback(
    async (c: Contact): Promise<RatchetState> => {
      const peerKey = activeKey(c);
      let st = ratchets.current.get(c.id) ?? (await loadRatchet(user, c.id));
      if (!st || st.peerKey !== peerKey || st.myKey !== user.publicKey) {
        st = await initSession(user.id < c.id ? 'A' : 'B', privateKey, user.publicKey, peerKey);
      }
      ratchets.current.set(c.id, st);
      return st;
    },
    [user, privateKey],
  );

  const encryptFor = useCallback(
    async (c: Contact, payload: Payload) => {
      const key = await sessionKey(c);
      return encryptPayload(key, payload, `${user.id}>${c.id}`);
    },
    [sessionKey, user.id],
  );

  const decryptFrom = useCallback(
    async (c: Contact, ct: string, iv: string): Promise<Payload> => {
      // 1. Primary: Direct stateless AES-GCM session key decryption
      try {
        const key = await sessionKey(c);
        return await decryptPayload(key, ct, iv, `${c.id}>${user.id}`);
      } catch (sessionErr) {
        // 2. Fallback: Double ratchet decryption (for legacy or ratchet messages)
        try {
          const r = await ratchetDecrypt(await getRatchet(c), ct, iv, `${c.id}>${user.id}`);
          ratchets.current.set(c.id, r.state);
          void saveRatchet(user, c.id, r.state);
          return parsePayload(r.plain);
        } catch {
          // 3. Fallback: Check if peer updated their public key on server
          try {
            const peer = await lookupPeer(c.id);
            if (peer.publicKey) {
              const freshKey = await deriveSessionKey(privateKey, user.publicKey, peer.publicKey);
              const p = await decryptPayload(freshKey, ct, iv, `${c.id}>${user.id}`);
              putContact({ ...c, publicKey: peer.publicKey, latestKey: undefined, keyChanged: false });
              return p;
            }
          } catch {
            // ignore
          }
          throw sessionErr;
        }
      }
    },
    [sessionKey, getRatchet, user, privateKey, putContact],
  );

  const refreshPeer = useCallback(
    async (id: string, implicit = false): Promise<Contact> => {
      let peer = peerCache.current.get(id);
      if (!peer) {
        peer = await lookupPeer(id);
        peerCache.current.set(id, peer);
      }
      let c = contactsRef.current[id];
      if (!c) {
        c = { id, username: peer.username, displayName: peer.displayName, bio: peer.bio, publicKey: peer.publicKey, keyChanged: false, verified: false, ttl: 0, implicit };
        putContact(c);
        return c;
      }
      let changed = false;
      if ((c.displayName ?? '') !== (peer.displayName ?? '') || (c.bio ?? '') !== (peer.bio ?? '')) {
        c = { ...c, displayName: peer.displayName, bio: peer.bio };
        changed = true;
      }
      if (c.publicKey !== peer.publicKey && c.latestKey !== peer.publicKey) {
        if (!c.verified) {
          c = { ...c, publicKey: peer.publicKey, latestKey: undefined, keyChanged: false };
        } else {
          c = { ...c, keyChanged: true, latestKey: peer.publicKey };
        }
        changed = true;
      }
      if (changed) putContact(c);
      return c;
    },
    [putContact],
  );

  const sendControl = useCallback(
    async (peerId: string, payload: Payload, ephemeral: boolean) => {
      let c = contactsRef.current[peerId];
      if (!c) {
        c = await refreshPeer(peerId).catch(() => undefined as never);
      }
      const ws = wsRef.current;
      if (!c || c.keyChanged || blockedRef.current.has(peerId) || ws?.readyState !== 1) {
        console.warn('sendControl skipped:', { peerId, hasContact: !!c, wsReady: ws?.readyState });
        return;
      }
      const { ct, iv } = ephemeral
        ? await encryptPayload(await sessionKey(c), payload, `${user.id}>${peerId}`)
        : await encryptFor(c, payload);
      const callEvent =
        ephemeral && payload.kind === 'call_signal'
          ? payload.signal?.type === 'offer'
            ? 'offer'
            : payload.signal?.type === 'candidate'
              ? 'ice'
              : payload.signal?.type === 'end' || payload.signal?.type === 'reject'
                ? 'end'
                : undefined
          : undefined;
      const callType =
        ephemeral && payload.kind === 'call_signal' && payload.signal?.type === 'offer'
          ? payload.signal.callType
          : undefined;
      ws.send(
        JSON.stringify(
          ephemeral
            ? { t: 'eph', to: peerId, ct, iv, ...(callEvent ? { callEvent } : {}), ...(callType ? { callType } : {}) }
            : { t: 'send', id: crypto.randomUUID(), to: peerId, ct, iv },
        ),
      );
    },
    [sessionKey, encryptFor, user.id, refreshPeer],
  );

  const downloadMedia = useCallback(
    async (ref: MediaRef) => {
      try {
        if (await hasMedia(user, ref.id)) return setMediaStatus((s) => ({ ...s, [ref.id]: 'ready' }));
        setMediaStatus((s) => ({ ...s, [ref.id]: 'loading' }));
        const cipher = await fetchMedia(ref.id);
        const plain = await decryptFile(cipher, ref.key, ref.iv);
        await saveMedia(user, await vault(), ref.id, plain, ref.mime);
        setMediaStatus((s) => ({ ...s, [ref.id]: 'ready' }));
      } catch {
        setMediaStatus((s) => ({ ...s, [ref.id]: 'failed' }));
      }
    },
    [user, vault],
  );

  const getMediaBlob = useCallback(async (id: string) => loadMedia(user, await vault(), id), [user, vault]);

  const applyGroup = useCallback(
    async (from: string, g: Payload['group']) => {
      if (!g) return;
      const existing = groupsRef.current[g.id];
      const members = [...new Set(g.members)];
      if (!members.includes(user.id)) {
        if (existing && existing.admin === from) dropGroup(g.id);
        return;
      }
      if (existing) {
        if (existing.admin !== from || g.admin !== existing.admin || g.v <= existing.v) return;
      } else if (g.admin !== from || members.length > MAX_GROUP) return;
      putGroup({ id: g.id, name: g.name, members, admin: g.admin, v: g.v, ttl: existing?.ttl ?? 0 });
      await Promise.all(members.filter((x) => x !== user.id).map((x) => refreshPeer(x, true).catch(() => undefined)));
    },
    [user.id, putGroup, dropGroup, refreshPeer],
  );

  const applyLeave = useCallback(
    (from: string, gid: string | undefined) => {
      const g = gid ? groupsRef.current[gid] : undefined;
      if (!g || !g.members.includes(from)) return;
      const members = g.members.filter((x) => x !== from);
      const admin = g.admin === from ? ([...members].sort()[0] ?? null) : g.admin;
      putGroup({ ...g, members, admin });
    },
    [putGroup],
  );

  const broadcastGroup = useCallback(
    async (g: Group, recipients: string[]) => {
      const group = { id: g.id, name: g.name, members: g.members, admin: g.admin, v: g.v };
      await Promise.all(recipients.map((id) => sendControl(id, { kind: 'group', text: '', ts: Date.now(), ttl: 0, group }, false)));
    },
    [sendControl],
  );

  // Calling signaling handler
  const handleCallSignal = useCallback(
    async (from: string, signal: CallSignal) => {
      const currentCall = callSessionRef.current;
      if (signal.type === 'offer') {
        if (currentCall && currentCall.status !== 'ended') {
          void sendControl(from, { kind: 'call_signal', signal: { type: 'busy' }, text: '', ts: Date.now(), ttl: 0 }, true);
          return;
        }
        pendingOfferRef.current = { peerId: from, sdp: signal.sdp, callType: signal.callType };
        setCallSession({
          peerId: from,
          type: signal.callType,
          status: 'incoming_ringing',
          isMuted: false,
          isVideoEnabled: signal.callType === 'video',
        });
        return;
      }

      if (signal.type === 'candidate') {
        if (webrtcRef.current) {
          await webrtcRef.current.handleCandidate(signal.candidate);
        } else {
          earlyCandidatesRef.current.push(signal.candidate);
        }
        return;
      }

      if (!currentCall || currentCall.peerId !== from) return;

      if (signal.type === 'answer') {
        if (webrtcRef.current) {
          await webrtcRef.current.handleAnswer(signal.sdp);
          for (const cand of earlyCandidatesRef.current) {
            await webrtcRef.current.handleCandidate(cand);
          }
          earlyCandidatesRef.current = [];
          callStartTimeRef.current = Date.now();
          setCallSession((cs) => (cs ? { ...cs, status: 'connected' } : null));
        }
        return;
      }

      if (signal.type === 'reject' || signal.type === 'busy' || signal.type === 'end') {
        const wasConn = currentCall?.status === 'connected';
        const dur = callStartTimeRef.current ? Math.round((Date.now() - callStartTimeRef.current) / 1000) : 0;
        const callType = currentCall?.type ?? 'audio';
        recordCallInChat(from, callType, false, wasConn ? 'completed' : 'declined', dur);
        callStartTimeRef.current = null;
        if (webrtcRef.current) {
          webrtcRef.current.close();
          webrtcRef.current = null;
        }
        earlyCandidatesRef.current = [];
        setCallSession(null);
        setLocalStream(null);
        setRemoteStream(null);
        pendingOfferRef.current = null;
      }
    },
    [sendControl, recordCallInChat],
  );

  const handleIncoming = useCallback(
    async (m: ServerMsg) => {
      const { id, from, ct, iv } = m;
      if (!id || !from || !ct || !iv) return;
      const ws = wsRef.current;
      const ack = () => ws?.readyState === 1 && ws.send(JSON.stringify({ t: 'ack', from, id }));
      if (seen.current.has(id) || blockedRef.current.has(from)) return ack();
      seen.current.add(id);
      try {
        const c = await refreshPeer(from);
        const p = await decryptFrom(c, ct, iv);

        if (p.kind === 'read') {
          if (settingsRef.current.readReceipts && p.ids?.length) {
            const set = new Set(p.ids);
            setMessages((prev) => prev.map((x) => (x.mine && x.from === undefined && x.peerId === from && set.has(x.id) ? { ...x, state: 'read' } : x)));
          }
          return ack();
        }
        if (p.kind === 'typing') return ack();
        if (p.kind === 'group') {
          await applyGroup(from, p.group);
          return ack();
        }
        if (p.kind === 'gleave') {
          applyLeave(from, p.gid);
          return ack();
        }

        // Story update
        if (p.kind === 'story' && p.story) {
          const st = p.story;
          if (st.expiresAt === 0) {
            setStories((prev) => {
              const list = (prev[st.authorId] || []).filter((s) => s.id !== st.id);
              const next = { ...prev };
              if (list.length) next[st.authorId] = list;
              else delete next[st.authorId];
              return next;
            });
            void deleteStory(user, st.id);
            return ack();
          }
          setStories((prev) => {
            const list = prev[st.authorId] ? [...prev[st.authorId].filter((s) => s.id !== st.id), st] : [st];
            return { ...prev, [st.authorId]: list };
          });
          void saveStory(user, st);
          if (st.media) void downloadMedia(st.media);
          return ack();
        }

        // Poll voting update
        if (p.kind === 'poll_vote' && p.mid && p.voteOptionId) {
          setMessages((prev) =>
            prev.map((msg) => {
              if (msg.id !== p.mid || !msg.poll) return msg;
              const options = msg.poll.options.map((opt) => {
                if (opt.id === p.voteOptionId) {
                  const hasVoted = opt.voters.includes(from);
                  const voters = hasVoted ? opt.voters.filter((v) => v !== from) : [...opt.voters, from];
                  return { ...opt, voters };
                }
                return msg.poll!.multi ? opt : { ...opt, voters: opt.voters.filter((v) => v !== from) };
              });
              return { ...msg, poll: { ...msg.poll, options } };
            }),
          );
          return ack();
        }

        // Task toggle update
        if (p.kind === 'task_toggle' && p.mid && p.taskItemId) {
          setMessages((prev) =>
            prev.map((msg) => {
              if (msg.id !== p.mid || !msg.task) return msg;
              const items = msg.task.items.map((it) => {
                if (it.id === p.taskItemId) {
                  const done = !it.done;
                  return { ...it, done, doneBy: done ? from : undefined };
                }
                return it;
              });
              return { ...msg, task: { ...msg.task, items } };
            }),
          );
          return ack();
        }

        // Reaction update
        if (p.kind === 'reaction' && p.mid && p.reactionEmoji) {
          const emoji = p.reactionEmoji;
          setMessages((prev) =>
            prev.map((msg) => {
              if (msg.id !== p.mid) return msg;
              const cur = msg.reactions ?? {};
              const existing = cur[emoji] ?? [];
              const has = existing.includes(from);
              const nextUsers = has ? existing.filter((u) => u !== from) : [...existing, from];
              const nextReactions = { ...cur };
              if (nextUsers.length > 0) nextReactions[emoji] = nextUsers;
              else delete nextReactions[emoji];
              return { ...msg, reactions: nextReactions };
            }),
          );
          return ack();
        }

        // Pin update
        if (p.kind === 'pin' && p.mid) {
          setMessages((prev) =>
            prev.map((msg) => (msg.id === p.mid ? { ...msg, pinned: !!p.pinned } : msg)),
          );
          return ack();
        }

        // Message edit update
        if (p.kind === 'edit' && p.mid && p.text !== undefined) {
          setMessages((prev) =>
            prev.map((msg) => (msg.id === p.mid ? { ...msg, text: p.text, edited: true } : msg)),
          );
          return ack();
        }

        // Message delete update
        if (p.kind === 'delete' && p.mid) {
          setMessages((prev) => prev.filter((msg) => msg.id !== p.mid));
          return ack();
        }

        let conv = from;
        let label = '';
        if (p.gid) {
          const g = groupsRef.current[p.gid];
          if (!g || !g.members.includes(from) || !g.members.includes(user.id)) return ack();
          conv = g.id;
          label = g.name;
        } else {
          if (c.implicit) putContact({ ...contactsRef.current[from], implicit: false });
          if (p.ttl !== c.ttl) putContact({ ...contactsRef.current[from], ttl: p.ttl });
          const cc = contactsRef.current[from];
          label = cc.displayName || `@${cc.username}`;
        }
        const now = Date.now();
        setTyping((t) => {
          const { [from]: _d, ...rest } = t;
          return rest;
        });
        setMessages((prev) => [
          ...prev,
          {
            id,
            peerId: conv,
            from,
            mine: false,
            text: p.text,
            ts: p.ts,
            state: 'delivered',
            expiresAt: p.ttl ? now + p.ttl * 1000 : undefined,
            media: p.media,
            poll: p.poll,
            task: p.task,
          },
        ]);
        if (activeRef.current !== conv || document.hidden) setUnread((u) => ({ ...u, [conv]: (u[conv] ?? 0) + 1 }));
        playMessageReceived();
        const preview = p.text
          ? p.text.slice(0, 120)
          : p.media
            ? p.media.kind === 'audio' ? '🎤 Voice message' : p.media.kind === 'image' ? '📷 Photo' : `📎 ${p.media.name}`
            : p.poll
              ? `📊 Poll: ${p.poll.question}`
              : p.task
                ? `📋 Checklist: ${p.task.title}`
                : 'New encrypted message';
        if (activeRef.current !== conv) {
          setInAppNotif({ id: m.id ?? String(Date.now()), convId: conv, sender: label, body: preview });
        }
        // OS notifications are handled by sw.js Web Push (single source of truth, prevents duplicates).
        // Only fall back to window.Notification on desktop browsers that lack PushManager.
        if (settingsRef.current.notify && 'Notification' in window && !('PushManager' in window) && Notification.permission === 'granted' && document.hidden) {
          try {
            new Notification(label, { body: preview, icon: '/icon-192.png', badge: '/badge-96.png', tag: `riot-msg-${conv}` });
          } catch {
            // ignore
          }
        }
        if (p.media) void downloadMedia(p.media);
      } catch (decErr) {
        console.warn('Initial decrypt failed, attempting peer key refresh:', decErr);
        let recovered = false;
        try {
          const peer = await lookupPeer(from);
          if (peer.publicKey) {
            const freshKey = await deriveSessionKey(privateKey, user.publicKey, peer.publicKey);
            const p = await decryptPayload(freshKey, ct, iv, `${from}>${user.id}`);
            putContact({ id: from, username: peer.username, displayName: peer.displayName, publicKey: peer.publicKey, keyChanged: false, verified: false, ttl: 0, implicit: false });
            setMessages((prev) => [
              ...prev,
              {
                id,
                peerId: from,
                from,
                mine: false,
                text: p.text,
                ts: p.ts,
                state: 'delivered',
                expiresAt: p.ttl ? Date.now() + p.ttl * 1000 : undefined,
                media: p.media,
                poll: p.poll,
                task: p.task,
              },
            ]);
            recovered = true;
          }
        } catch {
          // recovery failed
        }
        if (!recovered) {
          setMessages((prev) => [
            ...prev,
            { id, peerId: from, from, mine: false, text: '⚠ Could not decrypt this message', ts: Date.now(), state: 'delivered', failed: true },
          ]);
        }
      }
      ack();
    },
    [refreshPeer, decryptFrom, applyGroup, applyLeave, putContact, downloadMedia, user, open],
  );

  const handleEphemeral = useCallback(
    async (m: ServerMsg) => {
      const { from, ct, iv } = m;
      if (!from || !ct || !iv || blockedRef.current.has(from)) return;
      const c = contactsRef.current[from] || (await refreshPeer(from));
      if (!c || c.keyChanged) return;
      try {
        const p = await decryptPayload(await sessionKey(c), ct, iv, `${from}>${user.id}`);
        if (p.kind === 'typing' && settingsRef.current.typing) {
          setTyping((t) => ({ ...t, [from]: Date.now() + 4000 }));
        }
        if (p.kind === 'call_signal' && p.signal) {
          void handleCallSignal(from, p.signal);
        }
      } catch (err) {
        console.error('ephemeral decrypt error', err);
      }
    },
    [refreshPeer, sessionKey, user.id, handleCallSignal],
  );

  const vaultRef = useRef<CryptoKey | null>(null);
  const savedRef = useRef(new Map<string, string>());
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let dead = false;
    void (async () => {
      try {
        const v = await vault();
        vaultRef.current = v;
        const stored = await loadMessages(user, v);
        if (dead) return;
        const now = Date.now();
        const expired = stored.filter((m) => m.expiresAt && m.expiresAt <= now);
        if (expired.length) {
          void deleteMessages(user, expired.map((m) => m.id));
          for (const m of expired) if (m.media) void deleteMedia(user, m.media.id);
        }
        // Purge any corrupted "Could not decrypt this message" failure placeholders
        const corrupted = stored.filter((m) => m.failed || m.text.includes('Could not decrypt'));
        if (corrupted.length) {
          void deleteMessages(user, corrupted.map((m) => m.id));
          void deleteSyncItems(corrupted.map((m) => m.id));
        }
        let alive = stored
          .filter((m) => (!m.expiresAt || m.expiresAt > now) && !m.failed && !m.text.includes('Could not decrypt'))
          .map((m) => (m.state === 'sending' ? { ...m, failed: true } : m));

        // Fetch cloud-synced items from server
        try {
          const synced = await fetchSyncItems();
          if (synced && synced.length > 0) {
            const syncedMsgs: Msg[] = [];
            const syncedContacts: Record<string, Contact> = {};
            const syncedGroups: Record<string, Group> = {};

            for (const item of synced) {
              try {
                const json = await decryptItem(v, item.data);
                if (item.kind === 'msg') syncedMsgs.push(JSON.parse(json) as Msg);
                else if (item.kind === 'contact') {
                  const c = JSON.parse(json) as Contact;
                  syncedContacts[c.id] = c;
                } else if (item.kind === 'group') {
                  const g = JSON.parse(json) as Group;
                  syncedGroups[g.id] = g;
                }
              } catch {
                // skip corrupted
              }
            }

            const aliveMap = new Map(alive.map((m) => [m.id, m]));
            for (const sm of syncedMsgs) {
              const existing = aliveMap.get(sm.id);
              if (!existing) {
                alive.push(sm);
                void saveMessage(user, v, sm);
              } else if (existing.failed && !sm.failed) {
                const idx = alive.findIndex((m) => m.id === sm.id);
                if (idx >= 0) alive[idx] = sm;
                void saveMessage(user, v, sm);
              }
              if (sm.peerId && !syncedContacts[sm.peerId] && !contactsRef.current[sm.peerId] && !syncedGroups[sm.peerId]) {
                void refreshPeer(sm.peerId, true).catch(() => undefined);
              }
            }

            if (Object.keys(syncedContacts).length > 0) {
              contactsRef.current = { ...syncedContacts, ...contactsRef.current };
              setContacts(contactsRef.current);
              for (const c of Object.values(syncedContacts)) void saveContact(user, c);
            }

            if (Object.keys(syncedGroups).length > 0) {
              groupsRef.current = { ...syncedGroups, ...groupsRef.current };
              setGroups(groupsRef.current);
              for (const g of Object.values(syncedGroups)) void saveGroup(user, g);
            }
          }

          // Ensure any local messages or contacts not yet in cloud sync are uploaded
          const syncedIds = new Set(synced?.map((s) => s.id) ?? []);
          const itemsToSync: SyncItem[] = [];
          for (const m of alive) {
            if (!syncedIds.has(m.id)) {
              try {
                const data = await encryptItem(v, JSON.stringify(m));
                itemsToSync.push({ id: m.id, kind: 'msg', peerId: m.peerId, data, createdAt: m.ts });
              } catch {}
            }
          }
          for (const c of Object.values(contactsRef.current)) {
            if (!syncedIds.has(c.id)) {
              try {
                const data = await encryptItem(v, JSON.stringify(c));
                itemsToSync.push({ id: c.id, kind: 'contact', peerId: c.id, data });
              } catch {}
            }
          }
          if (itemsToSync.length > 0) void pushSyncItems(itemsToSync);
        } catch (syncErr) {
          console.warn('Cloud sync load warning:', syncErr);
        }

        for (const m of alive) {
          savedRef.current.set(m.id, sig(m));
          seen.current.add(m.id);
          if (m.media) mediaOf.current.set(m.id, m.media.id);
        }
        setMessages((prev) => {
          const ids = new Set(prev.map((x) => x.id));
          return [...alive.filter((m) => !ids.has(m.id)), ...prev].sort((a, b) => a.ts - b.ts);
        });
        setLoaded(true);
      } catch (e) {
        console.error('history unavailable', e);
      }
    })();
    return () => {
      dead = true;
    };
  }, [user, vault]);

  useEffect(() => {
    const v = vaultRef.current;
    if (!loaded || !v) return;
    const cur = new Set<string>();
    for (const m of messages) {
      cur.add(m.id);
      if (m.media) mediaOf.current.set(m.id, m.media.id);
      if (savedRef.current.get(m.id) !== sig(m)) {
        savedRef.current.set(m.id, sig(m));
        void saveMessage(user, v, m);
        void encryptItem(v, JSON.stringify(m)).then((data) => {
          void pushSyncItems([{ id: m.id, kind: 'msg', peerId: m.peerId, data, createdAt: m.ts }]);
        });
      }
    }
    const gone = [...savedRef.current.keys()].filter((id) => !cur.has(id));
    if (gone.length) {
      for (const id of gone) {
        savedRef.current.delete(id);
        const mid = mediaOf.current.get(id);
        if (mid) {
          mediaOf.current.delete(id);
          void deleteMedia(user, mid);
        }
      }
      void deleteMessages(user, gone);
      void deleteSyncItems(gone);
    }
  }, [messages, loaded, user]);

  useEffect(() => {
    void loadContacts(user).then((list) => {
      const map: Record<string, Contact> = {};
      for (const c of list) map[c.id] = c;
      contactsRef.current = { ...map, ...contactsRef.current };
      setContacts(contactsRef.current);
    });
    void loadGroups(user).then((list) => {
      const map: Record<string, Group> = {};
      for (const g of list) map[g.id] = g;
      groupsRef.current = { ...map, ...groupsRef.current };
      setGroups(groupsRef.current);
    });
    void loadStories(user).then((list) => {
      const now = Date.now();
      const valid = list.filter((s) => s.expiresAt > now);
      const map: Record<string, Story[]> = {};
      for (const s of valid) {
        if (!map[s.authorId]) map[s.authorId] = [];
        map[s.authorId].push(s);
      }
      setStories(map);
    });
    void listBlocks()
      .then((r) => {
        blockedRef.current = new Set(Array.isArray(r) ? r : []);
        setBlocked(blockedRef.current);
      })
      .catch(() => undefined);
  }, [user]);

  const markMsg = useCallback((id: string, fn: (m: Msg) => Msg) => setMessages((p) => p.map((x) => (x.id === id ? fn(x) : x))), []);

  useEffect(() => {
    let closed = false;
    let retry = 1000;
    let timer: number | undefined;

    const connect = () => {
      const apiBase = getApiBase();
      const wsUrl = apiBase
        ? apiBase.replace('https:', 'wss:').replace('http:', 'ws:') + '/ws'
        : `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;
      ws.onopen = () => ws.send(JSON.stringify({ t: 'auth', token }));
      ws.onmessage = (ev) => {
        const m = JSON.parse(ev.data as string) as ServerMsg;
        switch (m.t) {
          case 'ready':
            retry = 1000;
            setMyPresence(!!m.presence);
            setOnline(true);
            break;
          case 'settings':
            setMyPresence(!!m.presence);
            break;
          case 'presence':
            if (m.id) {
              setPresence((p) => ({ ...p, [m.id!]: !!m.online }));
              if (m.lastSeen) {
                setLastSeen((ls) => {
                  const next = { ...ls, [m.id!]: m.lastSeen! };
                  try {
                    localStorage.setItem(`last_seen_${user.id}`, JSON.stringify(next));
                  } catch {
                    // ignore quota
                  }
                  return next;
                });
              }
            }
            break;
          case 'eph':
            void handleEphemeral(m);
            break;
          case 'call_declined':
            if (callSessionRef.current && callSessionRef.current.peerId === m.from) {
              webrtcRef.current?.close();
              webrtcRef.current = null;
              setLocalStream(null);
              setRemoteStream(null);
              setCallSession(null);
              setError('Call declined');
            }
            break;
          case 'msg':
            chain.current = chain.current.then(async () => void (await handleIncoming(m))).catch(() => undefined);
            break;
          case 'sent': {
            const mid = tidToMid.current.get(m.id!) ?? m.id!;
            markMsg(mid, (x) => (x.state === 'sending' ? { ...x, state: 'sent' } : x));
            break;
          }
          case 'delivered': {
            const tid = m.id!;
            const mid = tidToMid.current.get(tid);
            if (mid) {
              const set = pendingRef.current.get(mid);
              set?.delete(tid);
              tidToMid.current.delete(tid);
              if (set && set.size === 0) {
                pendingRef.current.delete(mid);
                markMsg(mid, (x) => (x.mine && x.state !== 'read' ? { ...x, state: 'delivered' } : x));
              }
            } else markMsg(tid, (x) => (x.mine && x.state !== 'read' ? { ...x, state: 'delivered' } : x));
            break;
          }
          case 'err':
            console.error('WebSocket server error:', m);
            if (m.code === 'auth') {
              closed = true;
              onAuthFail();
            } else if (m.id) {
              markMsg(tidToMid.current.get(m.id) ?? m.id, (x) => ({ ...x, failed: true }));
              setError(`Message failed: ${m.code}`);
            } else {
              setError(`Server notice: ${m.code}`);
            }
            break;
        }
      };
      ws.onclose = () => {
        setOnline(false);
        setPresence({});
        if (closed) return;
        timer = window.setTimeout(connect, retry);
        retry = Math.min(retry * 2, 15000);
      };
    };
    connect();
    return () => {
      closed = true;
      window.clearTimeout(timer);
      wsRef.current?.close();
    };
  }, [token, handleIncoming, handleEphemeral, onAuthFail, markMsg]);

  const contactIds = Object.values(contacts).map((c) => c.id).sort().join(',');
  useEffect(() => {
    const ws = wsRef.current;
    if (!online || !myPresence || ws?.readyState !== 1) return;
    ws.send(JSON.stringify({ t: 'sub', ids: contactIds ? contactIds.split(',') : [] }));
  }, [online, myPresence, contactIds]);

  useEffect(() => {
    const onVis = () => {
      setVisible(!document.hidden);
      if (!document.hidden && activeRef.current) open(activeRef.current);
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [open]);

  const totalUnread = Object.values(unread).reduce((a, b) => a + b, 0);
  useEffect(() => {
    document.title = totalUnread ? `(${totalUnread}) Riot` : 'Riot';
  }, [totalUnread]);

  useEffect(() => {
    if (!active || groups[active] || !visible || !settings.readReceipts || !online) return;
    const ids = messages.filter((m) => m.peerId === active && !m.mine && !m.rcpt && !m.failed).map((m) => m.id);
    if (!ids.length) return;
    const set = new Set(ids);
    setMessages((p) => p.map((m) => (set.has(m.id) ? { ...m, rcpt: true } : m)));
    for (let i = 0; i < ids.length; i += 50) {
      void sendControl(active, { kind: 'read', text: '', ts: Date.now(), ttl: 0, ids: ids.slice(i, i + 50) }, false);
    }
  }, [messages, active, groups, visible, settings.readReceipts, online, sendControl]);

  useEffect(() => {
    const t = window.setInterval(() => {
      const now = Date.now();
      setMessages((p) => (p.some((m) => m.expiresAt && m.expiresAt <= now) ? p.filter((m) => !m.expiresAt || m.expiresAt > now) : p));
      setTyping((tp) => {
        const keep = Object.keys(tp).filter((k) => tp[k] > now);
        return keep.length === Object.keys(tp).length ? tp : Object.fromEntries(keep.map((k) => [k, tp[k]]));
      });
      setStories((prev) => {
        let changed = false;
        const next: Record<string, Story[]> = {};
        for (const [authId, list] of Object.entries(prev)) {
          const fresh = list.filter((s) => s.expiresAt > now);
          if (fresh.length !== list.length) changed = true;
          if (fresh.length) next[authId] = fresh;
        }
        return changed ? next : prev;
      });
    }, 1000);
    return () => window.clearInterval(t);
  }, []);

  const startChat = useCallback(
    async (username: string) => {
      setError(null);
      try {
        const peer = await lookupUser(cleanName(username));
        if (peer.id === user.id) throw new Error("That's you");
        peerCache.current.set(peer.id, peer);
        const c = await refreshPeer(peer.id);
        if (c.implicit) putContact({ ...contactsRef.current[peer.id], implicit: false });
        open(peer.id);
      } catch (e) {
        setError(e instanceof Error && e.message !== 'not found' ? e.message : 'No user with that exact username');
      }
    },
    [refreshPeer, putContact, user.id, open],
  );

  const select = useCallback(
    (id: string | null) => {
      if (!id) {
        activeRef.current = null;
        setActive(null);
        return;
      }
      open(id);
      if (!groupsRef.current[id]) void refreshPeer(id).catch(() => undefined);
    },
    [refreshPeer, open],
  );

  const encryptPreview = useCallback(
    async (c: Contact, text: string, media?: MediaRef, poll?: PollData, task?: TaskData): Promise<{ pCt?: string; pIv?: string }> => {
      try {
        const preview = text.trim()
          ? text.trim().slice(0, 140)
          : media
            ? media.kind === 'audio' ? '🎤 Voice message' : media.kind === 'image' ? '📷 Photo' : `📎 ${media.name}`
            : poll
              ? `📊 Poll: ${poll.question}`
              : task
                ? `📋 Checklist: ${task.title}`
                : '';
        if (!preview) return {};
        const key = await sessionKey(c);
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(preview));
        return { pCt: toB64(ct), pIv: toB64(iv) };
      } catch {
        return {};
      }
    },
    [sessionKey],
  );

  const sendGroup = useCallback(
    async (g: Group, text: string, media?: MediaRef, poll?: PollData, task?: TaskData) => {
      const ws = wsRef.current;
      if (ws?.readyState !== 1) return;
      const mid = crypto.randomUUID();
      const ts = Date.now();
      const pending = new Set<string>();
      for (const peerId of g.members) {
        if (peerId === user.id || blockedRef.current.has(peerId)) continue;
        const c = contactsRef.current[peerId];
        if (!c || c.keyChanged) continue;
        const tid = crypto.randomUUID();
        const { ct, iv } = await encryptFor(c, { kind: 'msg', gid: g.id, mid, text, ts, ttl: g.ttl, media, poll, task });
        const { pCt, pIv } = await encryptPreview(c, `${g.name}: ${text || (media ? 'Media' : 'Message')}`, media, poll, task);
        ws.send(JSON.stringify({ t: 'send', id: tid, to: peerId, ct, iv, pCt, pIv }));
        tidToMid.current.set(tid, mid);
        pending.add(tid);
      }
      pendingRef.current.set(mid, pending);
      setMessages((p) => [
        ...p,
        {
          id: mid,
          peerId: g.id,
          mine: true,
          text,
          ts,
          state: pending.size ? 'sending' : 'sent',
          failed: pending.size === 0,
          expiresAt: g.ttl ? ts + g.ttl * 1000 : undefined,
          media,
          poll,
          task,
        },
      ]);
    },
    [encryptFor, user.id],
  );

  const send = useCallback(
    async (convId: string, text: string, media?: MediaRef, poll?: PollData, task?: TaskData) => {
      const bot = evaluateBotCommand(text);
      if (bot.isCommand) {
        if (bot.action === 'poll' && bot.pollData) {
          const pollObj: PollData = {
            question: bot.pollData.question,
            options: bot.pollData.options.map((opt, idx) => ({ id: String(idx + 1), text: opt, voters: [] })),
            multi: false,
          };
          return send(convId, '', undefined, pollObj);
        }
        if (bot.action === 'task' && bot.taskData) {
          const taskObj: TaskData = {
            title: bot.taskData.title,
            items: bot.taskData.items.map((it, idx) => ({ id: String(idx + 1), text: it, done: false })),
          };
          return send(convId, '', undefined, undefined, taskObj);
        }
        if (bot.replyText) {
          setMessages((p) => [
            ...p,
            { id: crypto.randomUUID(), peerId: convId, mine: true, text, ts: Date.now(), state: 'delivered' },
            { id: crypto.randomUUID(), peerId: convId, from: 'bot', mine: false, text: bot.replyText!, ts: Date.now() + 50, state: 'delivered' },
          ]);
          return;
        }
      }

      if (!text.trim() && !media && !poll && !task) return;
      const g = groupsRef.current[convId];
      if (g) return sendGroup(g, text, media, poll, task);
      let c = contactsRef.current[convId];
      try {
        const peer = await lookupPeer(convId);
        if (peer && peer.publicKey && (!c || c.publicKey !== peer.publicKey)) {
          c = {
            ...(c || { id: convId, username: peer.username, displayName: peer.displayName, verified: false, ttl: 0, implicit: false }),
            publicKey: peer.publicKey,
            latestKey: undefined,
            keyChanged: false,
          };
          putContact(c);
        }
      } catch {
        // network issue, continue with cached contact
      }
      const ws = wsRef.current;
      if (!c || blockedRef.current.has(convId) || ws?.readyState !== 1) return;
      const id = crypto.randomUUID();
      const ts = Date.now();
      const { ct, iv } = await encryptFor(c, { text, ts, ttl: c.ttl, media, poll, task });
      const { pCt, pIv } = await encryptPreview(c, text, media, poll, task);
      ws.send(JSON.stringify({ t: 'send', id, to: convId, ct, iv, pCt, pIv }));
      setMessages((p) => [...p, { id, peerId: convId, mine: true, text, ts, state: 'sending', expiresAt: c.ttl ? ts + c.ttl * 1000 : undefined, media, poll, task }]);
    },
    [encryptFor, encryptPreview, sendGroup],
  );

  const sendMedia = useCallback(
    async (convId: string, blob: Blob, meta: { name: string; mime: string; kind: MediaRef['kind']; dur?: number }, caption = '') => {
      if (blob.size > MAX_MEDIA_BYTES) return setError('File too large (max 10 MB)');
      if (blob.size === 0) return setError('That file is empty');
      const g = groupsRef.current[convId];
      const recipients = g ? g.members.filter((x) => x !== user.id) : [convId];
      setError(null);
      setUploading(true);
      try {
        const plain = await blob.arrayBuffer();
        const e = await encryptFile(plain);
        const id = await uploadMedia(e.cipher, recipients);
        const ref: MediaRef = { id, key: e.key, iv: e.iv, name: meta.name.slice(0, 200), mime: meta.mime.slice(0, 100), size: blob.size, kind: meta.kind, dur: meta.dur };
        await saveMedia(user, await vault(), id, plain, meta.mime);
        setMediaStatus((s) => ({ ...s, [id]: 'ready' }));
        await send(convId, caption, ref);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Upload failed');
      } finally {
        setUploading(false);
      }
    },
    [user, vault, send],
  );

  const votePoll = useCallback(
    async (convId: string, msgId: string, optionId: string) => {
      setMessages((prev) =>
        prev.map((msg) => {
          if (msg.id !== msgId || !msg.poll) return msg;
          const options = msg.poll.options.map((opt) => {
            if (opt.id === optionId) {
              const hasVoted = opt.voters.includes(user.id);
              const voters = hasVoted ? opt.voters.filter((v) => v !== user.id) : [...opt.voters, user.id];
              return { ...opt, voters };
            }
            return msg.poll!.multi ? opt : { ...opt, voters: opt.voters.filter((v) => v !== user.id) };
          });
          return { ...msg, poll: { ...msg.poll, options } };
        }),
      );
      const g = groupsRef.current[convId];
      const targets = g ? g.members.filter((id) => id !== user.id) : [convId];
      await Promise.all(targets.map((id) => sendControl(id, { kind: 'poll_vote', mid: msgId, voteOptionId: optionId, text: '', ts: Date.now(), ttl: 0 }, false)));
    },
    [user.id, sendControl],
  );

  const toggleTask = useCallback(
    async (convId: string, msgId: string, itemId: string) => {
      setMessages((prev) =>
        prev.map((msg) => {
          if (msg.id !== msgId || !msg.task) return msg;
          const items = msg.task.items.map((it) => {
            if (it.id === itemId) {
              const done = !it.done;
              return { ...it, done, doneBy: done ? user.id : undefined };
            }
            return it;
          });
          return { ...msg, task: { ...msg.task, items } };
        }),
      );
      const g = groupsRef.current[convId];
      const targets = g ? g.members.filter((id) => id !== user.id) : [convId];
      await Promise.all(targets.map((id) => sendControl(id, { kind: 'task_toggle', mid: msgId, taskItemId: itemId, text: '', ts: Date.now(), ttl: 0 }, false)));
    },
    [user.id, sendControl],
  );

  const reactToMsg = useCallback(
    async (convId: string, msgId: string, emoji: string) => {
      setMessages((prev) =>
        prev.map((msg) => {
          if (msg.id !== msgId) return msg;
          const cur = msg.reactions ?? {};
          const existing = cur[emoji] ?? [];
          const has = existing.includes(user.id);
          const nextUsers = has ? existing.filter((u) => u !== user.id) : [...existing, user.id];
          const nextReactions = { ...cur };
          if (nextUsers.length > 0) nextReactions[emoji] = nextUsers;
          else delete nextReactions[emoji];
          return { ...msg, reactions: nextReactions };
        }),
      );
      const g = groupsRef.current[convId];
      const targets = g ? g.members.filter((id) => id !== user.id) : [convId];
      await Promise.all(
        targets.map((id) =>
          sendControl(id, { kind: 'reaction', mid: msgId, reactionEmoji: emoji, text: '', ts: Date.now(), ttl: 0 }, false),
        ),
      );
    },
    [user.id, sendControl],
  );

  const togglePin = useCallback(
    async (convId: string, msgId: string) => {
      let isPin = false;
      setMessages((prev) =>
        prev.map((msg) => {
          if (msg.id !== msgId) return msg;
          isPin = !msg.pinned;
          return { ...msg, pinned: isPin };
        }),
      );
      const g = groupsRef.current[convId];
      const targets = g ? g.members.filter((id) => id !== user.id) : [convId];
      await Promise.all(
        targets.map((id) =>
          sendControl(id, { kind: 'pin', mid: msgId, pinned: isPin, text: '', ts: Date.now(), ttl: 0 }, false),
        ),
      );
    },
    [user.id, sendControl],
  );

  const toggleStar = useCallback((msgId: string) => {
    setMessages((prev) =>
      prev.map((msg) => (msg.id === msgId ? { ...msg, starred: !msg.starred } : msg)),
    );
  }, []);

  const deleteMsg = useCallback(
    async (convId: string, msgId: string, forEveryone = false) => {
      setMessages((prev) => prev.filter((msg) => msg.id !== msgId));
      if (forEveryone) {
        const g = groupsRef.current[convId];
        const targets = g ? g.members.filter((id) => id !== user.id) : [convId];
        await Promise.all(
          targets.map((id) =>
            sendControl(id, { kind: 'delete', mid: msgId, text: '', ts: Date.now(), ttl: 0 }, false),
          ),
        );
      }
    },
    [user.id, sendControl],
  );

  const editMsg = useCallback(
    async (convId: string, msgId: string, newText: string) => {
      setMessages((prev) =>
        prev.map((msg) => (msg.id === msgId ? { ...msg, text: newText, edited: true } : msg)),
      );
      const g = groupsRef.current[convId];
      const targets = g ? g.members.filter((id) => id !== user.id) : [convId];
      await Promise.all(
        targets.map((id) =>
          sendControl(id, { kind: 'edit', mid: msgId, text: newText, ts: Date.now(), ttl: 0 }, false),
        ),
      );
    },
    [user.id, sendControl],
  );

  const postStory = useCallback(
    async (text?: string, file?: File) => {
      const storyId = crypto.randomUUID();
      const ts = Date.now();
      const expiresAt = ts + 24 * 3600 * 1000;
      let mediaRef: MediaRef | undefined;
      const contactsList = Object.values(contactsRef.current).filter((c) => !c.implicit && !blockedRef.current.has(c.id));
      const recipients = contactsList.map((c) => c.id);

      if (file) {
        if (file.size > MAX_MEDIA_BYTES) throw new Error('File too large (max 10 MB)');
        const plain = await file.arrayBuffer();
        const e = await encryptFile(plain);
        const id = await uploadMedia(e.cipher, recipients);
        mediaRef = {
          id,
          key: e.key,
          iv: e.iv,
          name: file.name,
          mime: file.type || 'image/jpeg',
          size: file.size,
          kind: 'image',
        };
        await saveMedia(user, await vault(), id, plain, mediaRef.mime);
      }

      const st: Story = {
        id: storyId,
        authorId: user.id,
        authorName: displayName || `@${user.username}`,
        text: text?.trim(),
        media: mediaRef,
        ts,
        expiresAt,
      };

      await saveStory(user, st);
      setStories((prev) => ({ ...prev, [user.id]: [...(prev[user.id] || []), st] }));
      await Promise.all(recipients.map((id) => sendControl(id, { kind: 'story', story: st, text: '', ts, ttl: 0 }, false)));
    },
    [user, displayName, vault, sendControl],
  );

  const removeStory = useCallback(
    async (id: string) => {
      await deleteStory(user, id);
      setStories((prev) => {
        const myStories = (prev[user.id] || []).filter((s) => s.id !== id);
        const next = { ...prev };
        if (myStories.length) next[user.id] = myStories;
        else delete next[user.id];
        return next;
      });
      const contactsList = Object.values(contactsRef.current).filter((c) => !c.implicit && !blockedRef.current.has(c.id));
      await Promise.all(
        contactsList.map((c) =>
          sendControl(c.id, { kind: 'story', story: { id, authorId: user.id, authorName: '', ts: 0, expiresAt: 0 }, text: '', ts: Date.now(), ttl: 0 }, false),
        ),
      );
    },
    [user, sendControl],
  );

  const endCall = useCallback(async () => {
    earlyCandidatesRef.current = [];
    const currentCall = callSessionRef.current;
    if (currentCall) {
      void sendControl(currentCall.peerId, { kind: 'call_signal', signal: { type: 'end' }, text: '', ts: Date.now(), ttl: 0 }, true);
      const wasConn = currentCall.status === 'connected';
      const dur = callStartTimeRef.current ? Math.round((Date.now() - callStartTimeRef.current) / 1000) : 0;
      recordCallInChat(currentCall.peerId, currentCall.type, true, wasConn ? 'completed' : 'missed', dur);
      callStartTimeRef.current = null;
    }
    if (webrtcRef.current) {
      webrtcRef.current.close();
      webrtcRef.current = null;
    }
    setCallSession(null);
    setLocalStream(null);
    setRemoteStream(null);
    setIsScreenSharing(false);
    pendingOfferRef.current = null;
  }, [sendControl, recordCallInChat]);

  const startCall = useCallback(
    async (peerId: string, type: CallType) => {
      if (callSession) return;
      const c = contactsRef.current[peerId];
      if (!c) return;

      const mgr = new WebRTCManager(
        (remote) => setRemoteStream(remote),
        (sig) => void sendControl(peerId, { kind: 'call_signal', signal: sig, text: '', ts: Date.now(), ttl: 0 }, true),
        (state) => {
          if (state === 'disconnected' || state === 'failed' || state === 'closed') {
            endCall();
          }
        },
      );
      webrtcRef.current = mgr;

      try {
        const local = await mgr.startLocalMedia(type);
        setLocalStream(local);
        setCallSession({ peerId, type, status: 'outgoing_ringing', isMuted: false, isVideoEnabled: type === 'video' });
        const offerSdp = await mgr.makeOffer(type);
        await sendControl(peerId, { kind: 'call_signal', signal: { type: 'offer', sdp: offerSdp, callType: type }, text: '', ts: Date.now(), ttl: 0 }, true);
        mgr.enableIceCandidates();
      } catch {
        setError('Microphone or camera access denied.');
        mgr.close();
        webrtcRef.current = null;
        setCallSession(null);
      }
    },
    [callSession, sendControl, endCall],
  );

  const acceptCall = useCallback(async () => {
    const offer = pendingOfferRef.current;
    if (!offer) return;
    pendingOfferRef.current = null;

    const mgr = new WebRTCManager(
      (remote) => setRemoteStream(remote),
      (sig) => void sendControl(offer.peerId, { kind: 'call_signal', signal: sig, text: '', ts: Date.now(), ttl: 0 }, true),
      (state) => {
        if (state === 'disconnected' || state === 'failed' || state === 'closed') {
          endCall();
        }
      },
    );
    webrtcRef.current = mgr;

    try {
      const local = await mgr.startLocalMedia(offer.callType);
      setLocalStream(local);
      const answerSdp = await mgr.handleOffer(offer.sdp, offer.callType);
      for (const cand of earlyCandidatesRef.current) {
        await mgr.handleCandidate(cand);
      }
      earlyCandidatesRef.current = [];
      callStartTimeRef.current = Date.now();
      setCallSession({ peerId: offer.peerId, type: offer.callType, status: 'connected', isMuted: false, isVideoEnabled: offer.callType === 'video' });
      await sendControl(offer.peerId, { kind: 'call_signal', signal: { type: 'answer', sdp: answerSdp }, text: '', ts: Date.now(), ttl: 0 }, true);
      mgr.enableIceCandidates();
    } catch {
      setError('Could not access microphone/camera.');
      mgr.close();
      webrtcRef.current = null;
      setCallSession(null);
    }
  }, [sendControl, endCall]);

  const rejectCall = useCallback(async () => {
    earlyCandidatesRef.current = [];
    const offer = pendingOfferRef.current;
    if (offer) {
      void sendControl(offer.peerId, { kind: 'call_signal', signal: { type: 'reject' }, text: '', ts: Date.now(), ttl: 0 }, true);
      recordCallInChat(offer.peerId, offer.callType, false, 'declined', 0);
      pendingOfferRef.current = null;
    }
    setCallSession(null);
  }, [sendControl, recordCallInChat]);

  const toggleCallMute = useCallback(() => {
    if (webrtcRef.current && callSessionRef.current) {
      const isAud = webrtcRef.current.toggleAudio();
      setCallSession((cs) => (cs ? { ...cs, isMuted: !isAud } : null));
    }
  }, []);

  const toggleCallVideo = useCallback(() => {
    if (webrtcRef.current && callSessionRef.current) {
      const isVid = webrtcRef.current.toggleVideo();
      setCallSession((cs) => (cs ? { ...cs, isVideoEnabled: isVid } : null));
    }
  }, []);

  const switchCallCamera = useCallback(async () => {
    const updated = await webrtcRef.current?.switchCamera();
    if (updated) {
      setLocalStream(updated);
      setCallFacingMode(webrtcRef.current?.facingMode ?? 'user');
    }
  }, []);

  const toggleScreenShare = useCallback(async () => {
    if (!webrtcRef.current) return;
    if (isScreenSharing) {
      await webrtcRef.current.stopScreenShare();
      setIsScreenSharing(false);
    } else {
      const s = await webrtcRef.current.startScreenShare();
      if (s) {
        setIsScreenSharing(true);
        s.getVideoTracks()[0]?.addEventListener('ended', () => setIsScreenSharing(false));
      }
    }
  }, [isScreenSharing]);

  const notifyTyping = useCallback(
    (peerId: string) => {
      const now = Date.now();
      if (groupsRef.current[peerId] || !settingsRef.current.typing || now - lastTypingSent.current < 3000) return;
      lastTypingSent.current = now;
      void sendControl(peerId, { kind: 'typing', text: '', ts: now, ttl: 0 }, true);
    },
    [sendControl],
  );

  const createGroup = async (name: string, usernames: string[]) => {
    const names = [...new Set(usernames.map(cleanName).filter(Boolean))];
    if (!name.trim()) throw new Error('Give the group a name');
    if (!names.length) throw new Error('Add at least one member');
    if (names.length + 1 > MAX_GROUP) throw new Error(`Groups are limited to ${MAX_GROUP} members`);
    const ids: string[] = [];
    for (const u of names) {
      const peer = await lookupUser(u).catch(() => {
        throw new Error(`No user "${u}"`);
      });
      if (peer.id === user.id) continue;
      peerCache.current.set(peer.id, peer);
      await refreshPeer(peer.id, true);
      if (!ids.includes(peer.id)) ids.push(peer.id);
    }
    if (!ids.length) throw new Error('Add at least one other member');
    const g: Group = { id: crypto.randomUUID(), name: name.trim().slice(0, 60), members: [user.id, ...ids], admin: user.id, v: 1, ttl: 0 };
    putGroup(g);
    await broadcastGroup(g, ids);
    open(g.id);
  };

  const updateGroup = async (gid: string, patch: { name?: string; add?: string[]; removeIds?: string[] }) => {
    const g = groupsRef.current[gid];
    if (!g || g.admin !== user.id) throw new Error('Only the group admin can do that');
    let members = [...g.members];
    for (const u of (patch.add ?? []).map(cleanName).filter(Boolean)) {
      const peer = await lookupUser(u).catch(() => {
        throw new Error(`No user "${u}"`);
      });
      peerCache.current.set(peer.id, peer);
      await refreshPeer(peer.id, true);
      if (!members.includes(peer.id)) members.push(peer.id);
    }
    const removed = (patch.removeIds ?? []).filter((x) => x !== user.id && members.includes(x));
    members = members.filter((x) => !removed.includes(x));
    if (members.length > MAX_GROUP) throw new Error(`Groups are limited to ${MAX_GROUP} members`);
    const ng: Group = { ...g, name: patch.name?.trim().slice(0, 60) || g.name, members, v: g.v + 1 };
    putGroup(ng);
    await broadcastGroup(ng, [...new Set([...members.filter((x) => x !== user.id), ...removed])]);
  };

  const leaveGroup = async (gid: string) => {
    const g = groupsRef.current[gid];
    if (!g) return;
    await Promise.allSettled(
      g.members.filter((x) => x !== user.id).map((id) => sendControl(id, { kind: 'gleave', gid, text: '', ts: Date.now(), ttl: 0 }, false)),
    );
    dropGroup(gid);
  };

  const setGroupTtl = (gid: string, ttl: number) => {
    const g = groupsRef.current[gid];
    if (g) putGroup({ ...g, ttl });
  };

  const updateSettings = async (patch: Partial<Settings>) => {
    if (patch.notify && 'Notification' in window && Notification.permission === 'default') {
      await Notification.requestPermission();
    }
    const next = { ...settingsRef.current, ...patch };
    settingsRef.current = next;
    setSettings(next);
    saveSettings(user.id, next);
  };

  const togglePresence = (on: boolean) => {
    const ws = wsRef.current;
    if (ws?.readyState !== 1) return;
    ws.send(JSON.stringify({ t: 'set_presence', on }));
    setMyPresence(on);
    if (!on) setPresence({});
  };

  const saveProfile = async (name: string, nextBio?: string) => {
    await setProfile(name, nextBio);
    setDisplayName(name.trim());
    if (nextBio !== undefined) setBio(nextBio.trim());
  };

  const setBlock = async (id: string, on: boolean) => {
    await (on ? blockUser(id) : unblockUser(id));
    const next = new Set(blockedRef.current);
    if (on) next.add(id);
    else next.delete(id);
    blockedRef.current = next;
    setBlocked(next);
  };

  const setTtl = (id: string, ttl: number) => putContact({ ...contactsRef.current[id], ttl });
  const setVerified = (id: string, verified: boolean) => putContact({ ...contactsRef.current[id], verified });
  const acceptNewKey = (id: string) => {
    const c = contactsRef.current[id];
    if (c.latestKey) {
      ratchets.current.delete(id);
      void deleteRatchet(user, id);
      putContact({ ...c, publicKey: c.latestKey, latestKey: undefined, keyChanged: false, verified: false });
    }
  };

  const requestStoragePersistence = useCallback(async () => requestPersistentStorage(), []);
  const exportMyBackup = useCallback(async () => exportBackup(user, await vault()), [user, vault]);
  const importMyBackup = useCallback(async (b64: string) => importBackup(user, await vault(), b64), [user, vault]);

  return {
    contacts, groups, messages, active, online, error, unread, uploading, mediaStatus,
    settings, updateSettings, myPresence, togglePresence, presence, lastSeen, typing,
    blocked, setBlock, displayName, bio, saveProfile, refreshPeer, notifyTyping,
    startChat, select, send, sendMedia, getMediaBlob, retryMedia: downloadMedia,
    createGroup, updateGroup, leaveGroup, setGroupTtl,
    setTtl, setVerified, acceptNewKey,
    // Calling
    callSession, localStream, remoteStream, startCall, acceptCall, rejectCall, endCall, toggleCallMute, toggleCallVideo,
    isScreenSharing, toggleScreenShare, switchCallCamera, callFacingMode,
    // Reactions, Pin, Star, Delete, Edit
    reactToMsg, togglePin, toggleStar, deleteMsg, editMsg,
    // Stories
    stories, postStory, deleteStory: removeStory,
    // Polls & Tasks
    votePoll, toggleTask,
    // Storage & Backup
    requestStoragePersistence, exportMyBackup, importMyBackup,
    // In-app notification banner
    inAppNotif, clearInAppNotif: () => setInAppNotif(null),
  };
}
