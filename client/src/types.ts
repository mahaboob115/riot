export interface User {
  id: string;
  username: string;
  publicKey: string;
  displayName?: string;
  bio?: string;
}

export interface Contact {
  id: string;
  username: string;
  displayName?: string;
  bio?: string;
  /** Pinned public key (trust on first use). */
  publicKey: string;
  /** Key the server currently reports, if it differs from the pinned one. */
  latestKey?: string;
  keyChanged: boolean;
  verified: boolean;
  /** Disappearing-message timer in seconds for messages I send. 0 = off. */
  ttl: number;
  /** Known only through a group; hidden from the chat list until you message them directly. */
  implicit?: boolean;
}

/** Group membership lives only on members' devices (sent as E2EE control messages); the server never sees it. */
export interface Group {
  id: string;
  name: string;
  members: string[]; // user ids, including me
  admin: string | null;
  v: number;
  /** Disappearing timer (seconds) for messages I send in this group. */
  ttl: number;
}

export interface MediaRef {
  id: string; // server blob id
  key: string; // base64 AES-GCM-256 file key (only ever inside E2EE payloads)
  iv: string;
  name: string;
  mime: string;
  size: number;
  kind: 'image' | 'audio' | 'file';
  dur?: number; // seconds, voice messages
}

export interface PollOption {
  id: string;
  text: string;
  voters: string[]; // user ids
}

export interface PollData {
  question: string;
  options: PollOption[];
  multi: boolean;
}

export interface TaskItem {
  id: string;
  text: string;
  done: boolean;
  doneBy?: string;
}

export interface TaskData {
  title: string;
  items: TaskItem[];
}

export type CallType = 'audio' | 'video';

export interface CallSession {
  peerId: string;
  type: CallType;
  status: 'outgoing_ringing' | 'incoming_ringing' | 'connected' | 'ended';
  isMuted: boolean;
  isVideoEnabled: boolean;
}

export type CallSignal =
  | { type: 'offer'; sdp: string; callType: CallType }
  | { type: 'answer'; sdp: string }
  | { type: 'candidate'; candidate: RTCIceCandidateInit }
  | { type: 'reject' }
  | { type: 'busy' }
  | { type: 'end' };

export interface Story {
  id: string;
  authorId: string;
  authorName: string;
  text?: string;
  media?: MediaRef;
  ts: number;
  expiresAt: number; // ts + 24 hours
}

export type MsgState = 'sending' | 'sent' | 'delivered' | 'read';

export interface CallRecord {
  type: CallType;
  durationSec: number;
  status: 'completed' | 'missed' | 'declined';
}

export interface Msg {
  id: string;
  /** Conversation id: the other user's id for 1:1, the group id for groups. */
  peerId: string;
  /** Sender's user id (set for incoming messages). */
  from?: string;
  mine: boolean;
  text: string;
  ts: number;
  state: MsgState;
  expiresAt?: number;
  failed?: boolean;
  /** Incoming only: a read receipt has been sent for this message. */
  rcpt?: boolean;
  media?: MediaRef;
  poll?: PollData;
  task?: TaskData;
  call?: CallRecord;
  reactions?: Record<string, string[]>; // emoji -> array of user IDs
  pinned?: boolean;
  starred?: boolean;
  edited?: boolean;
}

export interface Session {
  user: User;
  token: string;
  privateKey: CryptoKey;
}

export interface Settings {
  readReceipts: boolean;
  typing: boolean;
  notify: boolean;
  theme?: 'emerald' | 'oled' | 'midnight' | 'cyberpunk';
}

export const contactName = (c: { username: string; displayName?: string }) => c.displayName || `@${c.username}`;
