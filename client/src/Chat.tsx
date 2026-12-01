import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { CallRecord, Contact, Group, Msg, PollData, Session, Settings, Story, TaskData } from './types';
import { contactName } from './types';
import { safetyNumber } from './crypto';
import { reportUser, sendTestPush, subscribeWebPush } from './api';
import { activeKey, MAX_GROUP, useChat } from './useChat';
import { generateSmartReplies } from './ai';
import { playMessageSent, ringtone } from './ringtone';

type ChatApi = ReturnType<typeof useChat>;

const TTLS: [number, string][] = [[0, 'Off'], [10, '10 s'], [60, '1 min'], [3600, '1 hour'], [86400, '1 day']];
const IMG = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const AUDIO = ['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav'];
const fmtSize = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const fmtDur = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const safeName = (n: string) => n.replace(/[^\w.\- ]+/g, '_').slice(0, 100) || 'file';

const EMOJI_CATEGORIES = [
  {
    name: 'Smileys',
    emojis: ['😀', '😃', '😄', '😁', '😆', '😅', '😂', '🤣', '😊', '😇', '🙂', '😉', '😌', '😍', '🥰', '😘', '😗', '😙', '😚', '😋', '😛', '😜', '🤪', '😝', '🤑', '🤗', '🤭', '🤫', '🤔', '🤐', '🤨', '😐', '😑', '😶', '😏', '😒', '🙄', '😬', '🤥', '😔', '😪', '🤤', '😴', '😷', '🤒', '🤕', '🤢', '🤮', '🤧', '🥵', '🥶', '🥴', '😵', '🤯', '🤠', '🥳', '😎', '🤓', '🧐', '😕', '😟', '🙁', '😮', '😯', '😲', '😳', '🥺', '😦', '😧', '😨', '😰', '😥', '😢', '😭', '😱', '😖', '😣', '😞', '😓', '😩', '😫', '🥱', '😤', '😡', '😠', '🤬'],
  },
  {
    name: 'Gestures',
    emojis: ['👍', '👎', '👏', '🙌', '👐', '🤲', '🤝', '🙏', '✌️', '🤞', '🤟', '🤘', '🤙', '👈', '👉', '👆', '🖕', '👇', '☝️', '👋', '🤚', '🖐️', '✋', '🖖', '👌', '🤌', '🤏', '✍️', '💪', '👊', '✊', '🤛', '🤜', '👀', '👁️'],
  },
  {
    name: 'Hearts',
    emojis: ['❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '🤎', '💔', '❣️', '💕', '💞', '💓', '💗', '💖', '💘', '💝', '💟', '🔥', '✨', '⭐', '🌟', '💫', '💥', '💯', '💢', '💨', '💤'],
  },
  {
    name: 'Fun & Objects',
    emojis: ['🎉', '🎊', '🎂', '🎁', '☕', '🍕', '🍔', '🍟', '🍩', '🍺', '🍻', '🚀', '💻', '📱', '🔒', '🔑', '🎵', '🎶', '⚽', '🏀', '🏆', '💡', '📌', '🎯', '⚡', '⚠️', '🌈', '☀️', '🌙'],
  },
];

function Avatar({ name, online, group, hasStory, onClick }: { name: string; online?: boolean; group?: boolean; hasStory?: boolean; onClick?: () => void }) {
  return (
    <span
      onClick={onClick}
      className={`relative shrink-0 grid place-items-center h-10 w-10 rounded-full bg-neutral-800 text-sm uppercase ${
        hasStory ? 'ring-2 ring-emerald-500 cursor-pointer' : ''
      }`}
    >
      {group ? '👥' : name.replace('@', '').charAt(0) || '?'}
      {online && <span className="absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full bg-emerald-500 border-2 border-neutral-950" />}
    </span>
  );
}

function formatLastSeen(ts?: number): string {
  if (!ts) return 'offline';
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec >= 0 && diffSec < 60) return 'last seen just now';
  const date = new Date(ts);
  const timeStr = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: true });

  const today = new Date();
  const isToday = date.toDateString() === today.toDateString();

  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const isYesterday = date.toDateString() === yesterday.toDateString();

  if (isToday) return `last seen today at ${timeStr}`;
  if (isYesterday) return `last seen yesterday at ${timeStr}`;

  const dateStr = date.toLocaleDateString([], { month: 'short', day: 'numeric' });
  return `last seen ${dateStr} at ${timeStr}`;
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 bg-black/75 grid place-items-center p-4 z-50 backdrop-blur-xs" onClick={onClose}>
      <div className="w-full max-w-md max-h-[86dvh] overflow-y-auto rounded-2xl bg-neutral-900 border border-neutral-800 p-5 space-y-4 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex justify-between items-center sticky top-0 bg-neutral-900 pb-1 z-10">
          <h2 className="font-semibold text-neutral-100">{title}</h2>
          <button onClick={onClose} className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-neutral-400 hover:text-neutral-200 hover:bg-neutral-800 text-lg cursor-pointer">✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

function Toggle({ label, hint, on, onChange }: { label: string; hint: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-start justify-between gap-4 cursor-pointer select-none">
      <span>
        <span className="block text-sm text-neutral-200">{label}</span>
        <span className="block text-xs text-neutral-500">{hint}</span>
      </span>
      <input type="checkbox" className="mt-1 h-4 w-4 accent-emerald-500 rounded" checked={on} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

function Ticks({ m, verified }: { m: Msg; verified: boolean }) {
  if (!m.mine || m.call) return null;
  if (m.failed) return <span className="text-[10px] text-red-400 font-medium">Failed</span>;
  if (m.state === 'read') {
    return (
      <span title="Read" className="inline-flex items-center gap-0.5 text-[11px] font-extrabold text-sky-400 drop-shadow-[0_0_2px_rgba(56,189,248,0.6)]">
        ✓✓
      </span>
    );
  }
  if (m.state === 'delivered') {
    return (
      <span title={verified ? 'Delivered (Verified)' : 'Delivered'} className={`text-[11px] font-bold ${verified ? 'text-emerald-200' : 'text-neutral-300/80'}`}>
        ✓✓
      </span>
    );
  }
  if (m.state === 'sent') return <span title="Sent" className="text-[11px] text-neutral-300/80">✓</span>;
  return <span title="Sending…" className="text-[10px] text-neutral-400">🕒</span>;
}

const URL_REGEX = /(https?:\/\/[^\s]+)/g;

function RichLinkPreview({ text }: { text: string }) {
  const matches = text.match(URL_REGEX);
  if (!matches || matches.length === 0) return null;
  const firstUrl = matches[0];
  let domain = '';
  try {
    domain = new URL(firstUrl).hostname;
  } catch {
    domain = firstUrl;
  }

  return (
    <a
      href={firstUrl}
      target="_blank"
      rel="noopener noreferrer"
      className="mt-1 flex items-center gap-2 p-2 rounded-lg bg-black/25 hover:bg-black/40 border border-white/10 text-xs transition-colors group"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="w-6 h-6 rounded bg-emerald-500/20 text-emerald-400 grid place-items-center shrink-0 text-xs">
        🔗
      </div>
      <div className="flex-1 min-w-0">
        <p className="font-semibold text-neutral-100 truncate group-hover:text-emerald-300">{domain}</p>
        <p className="text-[10px] text-neutral-400 truncate">{firstUrl}</p>
      </div>
      <span className="text-[10px] text-neutral-400 group-hover:text-neutral-200">↗</span>
    </a>
  );
}

function AudioWavePlayer({ url, dur }: { url: string; dur?: number }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [speed, setSpeed] = useState<number>(1);

  const bars = useMemo(() => {
    const seed = (dur || 10) * 19;
    return Array.from({ length: 24 }, (_, i) => {
      const val = Math.abs(Math.sin((seed + i * 7) * 0.45)) * 0.75 + 0.25;
      return Math.round(val * 22);
    });
  }, [dur]);

  const togglePlay = () => {
    if (!audioRef.current) return;
    if (isPlaying) {
      audioRef.current.pause();
    } else {
      audioRef.current.play().catch(() => undefined);
    }
  };

  const cycleSpeed = () => {
    const next = speed === 1 ? 1.5 : speed === 1.5 ? 2 : 1;
    setSpeed(next);
    if (audioRef.current) audioRef.current.playbackRate = next;
  };

  const handleTimeUpdate = () => {
    if (!audioRef.current) return;
    const cur = audioRef.current.currentTime;
    const total = audioRef.current.duration || dur || 1;
    setCurrentTime(cur);
    setProgress(Math.min(1, cur / total));
  };

  return (
    <div className="flex items-center gap-2.5 py-1 min-w-[230px]">
      <audio
        ref={audioRef}
        src={url}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onEnded={() => {
          setIsPlaying(false);
          setProgress(0);
          setCurrentTime(0);
        }}
        onTimeUpdate={handleTimeUpdate}
      />
      <button
        type="button"
        onClick={togglePlay}
        className="w-8 h-8 rounded-full bg-emerald-500 hover:bg-emerald-400 text-black font-bold flex items-center justify-center text-xs shrink-0 cursor-pointer shadow transition-transform active:scale-95"
      >
        {isPlaying ? '⏸' : '▶'}
      </button>

      {/* Waveform Bars */}
      <div
        className="flex-1 flex items-center gap-[3px] h-7 cursor-pointer"
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const pos = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
          if (audioRef.current && (audioRef.current.duration || dur)) {
            audioRef.current.currentTime = pos * (audioRef.current.duration || dur || 1);
          }
        }}
      >
        {bars.map((h, i) => {
          const barPct = i / bars.length;
          const active = barPct <= progress;
          return (
            <div
              key={i}
              className={`w-[3px] rounded-full transition-all duration-75 ${
                active ? 'bg-emerald-300' : 'bg-neutral-600/70'
              }`}
              style={{ height: `${h}px` }}
            />
          );
        })}
      </div>

      {/* Time & Speed Switcher */}
      <div className="flex flex-col items-end shrink-0 gap-0.5">
        <span className="text-[10px] font-mono text-neutral-300">
          {fmtDur(Math.round(currentTime || dur || 0))}
        </span>
        <button
          type="button"
          onClick={cycleSpeed}
          className="text-[9px] px-1.5 py-0.5 rounded bg-black/30 hover:bg-black/50 text-emerald-300 font-mono font-bold cursor-pointer"
          title="Playback speed (1x, 1.5x, 2x)"
        >
          {speed}x
        </button>
      </div>
    </div>
  );
}

function MediaView({ m, chat }: { m: Msg; chat: ChatApi }) {
  const ref = m.media!;
  const status = chat.mediaStatus[ref.id];
  const [url, setUrl] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);
  useEffect(() => {
    let dead = false;
    let u: string | null = null;
    void chat.getMediaBlob(ref.id).then((b) => {
      if (!dead && b) {
        u = URL.createObjectURL(new Blob([b.data], { type: b.mime }));
        setUrl(u);
      }
      if (!dead) setChecked(true);
    });
    return () => {
      dead = true;
      if (u) URL.revokeObjectURL(u);
    };
  }, [ref.id, status]);

  if (!url) {
    if (!checked || status === 'loading') return <p className="text-sm text-neutral-300">⏳ Loading {ref.kind === 'audio' ? 'voice message' : ref.name}…</p>;
    return m.mine ? (
      <p className="text-sm text-neutral-300">Media no longer available</p>
    ) : (
      <button className="text-sm underline" onClick={() => void chat.retryMedia(ref)}>⚠ Couldn't download {ref.name}. Retry</button>
    );
  }
  if (ref.kind === 'image' && IMG.includes(ref.mime)) return <img src={url} alt={safeName(ref.name)} className="max-h-72 max-w-full rounded-lg object-contain" />;
  if (ref.kind === 'audio' && AUDIO.includes(ref.mime)) {
    return <AudioWavePlayer url={url} dur={ref.dur} />;
  }
  return (
    <a href={url} download={safeName(ref.name)} className="flex items-center gap-2 text-sm underline text-emerald-400">
      📎 {safeName(ref.name)} <span className="text-neutral-300 no-underline">({fmtSize(ref.size)})</span>
    </a>
  );
}

function PollCard({ poll, msgId, convId, myId, onVote }: { poll: PollData; msgId: string; convId: string; myId: string; onVote: (cId: string, mId: string, optId: string) => void }) {
  const totalVotes = poll.options.reduce((acc, opt) => acc + opt.voters.length, 0);
  return (
    <div className="space-y-2 min-w-[220px]">
      <p className="font-semibold text-sm text-neutral-100">{poll.question}</p>
      <div className="space-y-1.5">
        {poll.options.map((opt) => {
          const hasVoted = opt.voters.includes(myId);
          const pct = totalVotes > 0 ? Math.round((opt.voters.length / totalVotes) * 100) : 0;
          return (
            <button
              key={opt.id}
              onClick={() => onVote(convId, msgId, opt.id)}
              className={`w-full text-left p-2 rounded-lg text-xs relative overflow-hidden transition-all border ${
                hasVoted ? 'border-emerald-500/60 bg-emerald-950/30' : 'border-neutral-700 bg-neutral-900/60 hover:border-neutral-600'
              }`}
            >
              <div className="absolute top-0 bottom-0 left-0 bg-emerald-500/20 transition-all duration-300 pointer-events-none" style={{ width: `${pct}%` }} />
              <div className="relative flex justify-between items-center z-10">
                <span className="font-medium flex items-center gap-1.5">
                  <span className={`w-3 h-3 rounded-full border flex items-center justify-center text-[8px] ${hasVoted ? 'border-emerald-400 bg-emerald-500 text-black' : 'border-neutral-500'}`}>
                    {hasVoted ? '✓' : ''}
                  </span>
                  {opt.text}
                </span>
                <span className="text-neutral-400 font-mono">{pct}% ({opt.voters.length})</span>
              </div>
            </button>
          );
        })}
      </div>
      <p className="text-[10px] text-neutral-400 text-right">{totalVotes} vote{totalVotes === 1 ? '' : 's'}</p>
    </div>
  );
}

function TaskCard({ task, msgId, convId, onToggle }: { task: TaskData; msgId: string; convId: string; onToggle: (cId: string, mId: string, itId: string) => void }) {
  const completed = task.items.filter((i) => i.done).length;
  return (
    <div className="space-y-2 min-w-[220px]">
      <div className="flex justify-between items-center text-xs">
        <span className="font-semibold text-neutral-100 flex items-center gap-1.5">📋 {task.title}</span>
        <span className="text-neutral-400 font-mono">{completed}/{task.items.length}</span>
      </div>
      <div className="space-y-1">
        {task.items.map((it) => (
          <div
            key={it.id}
            onClick={() => onToggle(convId, msgId, it.id)}
            className="flex items-center gap-2 p-1.5 rounded hover:bg-neutral-900/40 cursor-pointer text-xs select-none transition-colors"
          >
            <input type="checkbox" readOnly checked={it.done} className="rounded accent-emerald-500 cursor-pointer" />
            <span className={`flex-1 ${it.done ? 'line-through text-neutral-400' : 'text-neutral-200'}`}>{it.text}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function CallCard({ call, mine, onCallBack }: { call: CallRecord; mine: boolean; onCallBack: () => void }) {
  const isVideo = call.type === 'video';
  const isOk = call.status === 'completed';
  const mins = Math.floor(call.durationSec / 60);
  const secs = call.durationSec % 60;
  const durStr = call.durationSec > 0 ? (mins > 0 ? `${mins}m ${secs}s` : `${secs}s`) : null;

  return (
    <div className="flex items-center gap-3 py-1 min-w-[210px]">
      <div className={`w-9 h-9 rounded-full grid place-items-center text-base shrink-0 ${isOk ? 'bg-emerald-500/25 text-emerald-300' : 'bg-red-500/25 text-red-400'}`}>
        {isVideo ? '📹' : '📞'}
      </div>
      <div className="flex-1 min-w-0">
        <p className="font-semibold text-xs text-neutral-100">
          {isVideo ? 'Video Call' : 'Voice Call'}
        </p>
        <p className="text-[11px] text-neutral-400">
          {isOk ? (durStr ? `Connected (${durStr})` : 'Connected') : call.status === 'missed' ? (mine ? 'Unanswered' : 'Missed call') : 'Declined'}
        </p>
      </div>
      <button
        onClick={onCallBack}
        className="px-2.5 py-1 text-[11px] rounded bg-white/10 hover:bg-white/20 text-neutral-200 font-medium shrink-0 cursor-pointer"
        title="Call back"
      >
        Call
      </button>
    </div>
  );
}

function LiveCameraModal({
  onCapture,
  onClose,
}: {
  onCapture: (blob: Blob) => void;
  onClose: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [mirrored, setMirrored] = useState(true);
  const [capturedPhoto, setCapturedPhoto] = useState<string | null>(null);
  const [photoBlob, setPhotoBlob] = useState<Blob | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);

  const startCamera = async (mode: 'user' | 'environment') => {
    if (streamRef.current) {
      for (const t of streamRef.current.getTracks()) t.stop();
      streamRef.current = null;
    }
    setCameraError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: mode },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: false,
      });
      streamRef.current = stream;
      const trackFacing = stream.getVideoTracks()[0]?.getSettings?.()?.facingMode;
      if (trackFacing === 'environment') {
        setMirrored(false);
      } else if (trackFacing === 'user') {
        setMirrored(true);
      } else {
        setMirrored(mode === 'user');
      }
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.play().catch(() => undefined);
      }
    } catch {
      setCameraError('Camera access denied or unavailable.');
    }
  };

  useEffect(() => {
    void startCamera(facingMode);
    return () => {
      if (streamRef.current) {
        for (const t of streamRef.current.getTracks()) t.stop();
      }
    };
  }, [facingMode]);

  const switchCamera = () => {
    setFacingMode((m) => (m === 'user' ? 'environment' : 'user'));
  };

  const takePhoto = () => {
    if (!videoRef.current) return;
    const video = videoRef.current;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth || 640;
    canvas.height = video.videoHeight || 480;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    if (mirrored) {
      ctx.translate(canvas.width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(
      (blob) => {
        if (blob) {
          setPhotoBlob(blob);
          setCapturedPhoto(URL.createObjectURL(blob));
        }
      },
      'image/jpeg',
      0.95,
    );
  };

  const handleSend = () => {
    if (photoBlob) {
      onCapture(photoBlob);
      onClose();
    }
  };

  const retake = () => {
    if (capturedPhoto) URL.revokeObjectURL(capturedPhoto);
    setCapturedPhoto(null);
    setPhotoBlob(null);
    void startCamera(facingMode);
  };

  return (
    <div className="fixed inset-0 z-50 h-[100dvh] bg-black/95 flex flex-col justify-between p-4 pt-[max(1rem,env(safe-area-inset-top,1rem))] pb-[max(1.25rem,env(safe-area-inset-bottom,1.25rem))] backdrop-blur-md" onClick={onClose}>
      <div className="w-full max-w-md mx-auto flex-1 min-h-0 flex flex-col justify-between" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="flex justify-between items-center text-white py-2 shrink-0">
          <span className="font-semibold text-sm flex items-center gap-1.5">📷 Live Camera</span>
          <div className="flex items-center gap-2">
            {!capturedPhoto && (
              <button
                type="button"
                onClick={() => setMirrored((m) => !m)}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium border cursor-pointer transition-colors ${
                  mirrored
                    ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300'
                    : 'bg-neutral-800 border-neutral-700 text-neutral-300'
                }`}
                title="Mirror / Flip camera horizontally"
              >
                ⇄ {mirrored ? 'Mirrored' : 'Normal'}
              </button>
            )}
            <button onClick={onClose} className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-neutral-400 hover:text-white hover:bg-neutral-800 text-lg cursor-pointer">✕</button>
          </div>
        </div>

        {/* Viewfinder */}
        <div className="flex-1 min-h-0 my-2 relative rounded-2xl overflow-hidden bg-neutral-950 flex items-center justify-center border border-neutral-800">
          {cameraError ? (
            <div className="text-center p-4 text-red-400 text-sm">
              <p>📷 {cameraError}</p>
            </div>
          ) : capturedPhoto ? (
            <img src={capturedPhoto} alt="Snapshot" className="w-full h-full object-cover" />
          ) : (
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className={`w-full h-full object-cover transition-transform duration-200 ${
                mirrored ? '-scale-x-100' : 'scale-x-100'
              }`}
            />
          )}
        </div>

        {/* Controls */}
        <div className="py-3 flex justify-around items-center">
          {capturedPhoto ? (
            <>
              <button
                type="button"
                onClick={retake}
                className="px-4 py-2 rounded-full bg-neutral-800 hover:bg-neutral-700 text-white text-xs font-medium cursor-pointer"
              >
                🔄 Retake
              </button>
              <button
                type="button"
                onClick={handleSend}
                className="px-6 py-2.5 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold shadow-lg cursor-pointer flex items-center gap-1.5"
              >
                ✓ Send Photo
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={switchCamera}
                className="p-3 rounded-full bg-neutral-800 hover:bg-neutral-700 text-white text-lg cursor-pointer"
                title="Switch Camera"
              >
                🔄
              </button>
              <button
                type="button"
                onClick={takePhoto}
                className="w-16 h-16 rounded-full border-4 border-white bg-red-600 hover:bg-red-500 shadow-2xl flex items-center justify-center active:scale-95 transition-transform cursor-pointer"
                title="Snap Photo"
              >
                <div className="w-12 h-12 rounded-full bg-white" />
              </button>
              <button
                type="button"
                onClick={onClose}
                className="p-3 rounded-full bg-neutral-800 hover:bg-neutral-700 text-white text-xs font-medium cursor-pointer"
              >
                Cancel
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function VideoCallOverlay({
  callSession,
  localStream,
  remoteStream,
  onEnd,
  onToggleMute,
  onToggleVideo,
  isScreenSharing,
  onToggleScreenShare,
  onSwitchCamera,
  callFacingMode,
  senderName,
  peerOnline,
}: {
  callSession: ChatApi['callSession'];
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  onEnd: () => void;
  onToggleMute: () => void;
  onToggleVideo: () => void;
  isScreenSharing: boolean;
  onToggleScreenShare: () => void;
  onSwitchCamera: () => void;
  callFacingMode: 'user' | 'environment';
  senderName: string;
  peerOnline: boolean;
}) {
  const [speakerOn, setSpeakerOn] = useState(true);
  const [elapsed, setElapsed] = useState(0);
  const [swapped, setSwapped] = useState(false);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const bigVideoRef = useRef<HTMLVideoElement | null>(null);
  const pipVideoRef = useRef<HTMLVideoElement | null>(null);
  const callStatus = callSession?.status;
  const isVideo = callSession?.type === 'video';

  useEffect(() => {
    if (callStatus !== 'connected') {
      setElapsed(0);
      setSwapped(false);
      return;
    }
    const start = Date.now();
    const id = window.setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => window.clearInterval(id);
  }, [callStatus]);

  // Opposite person BIG by default, mine SMALL PiP (or swapped when user taps the PiP box)
  const bigStream = swapped ? localStream : (remoteStream || localStream);
  const bigIsLocal = swapped || !remoteStream;
  const pipStream = swapped ? remoteStream : (remoteStream ? localStream : null);
  const pipIsLocal = !swapped;

  useEffect(() => {
    const vol = speakerOn ? 1.0 : 0.35;
    if (remoteAudioRef.current) {
      if (remoteStream && remoteAudioRef.current.srcObject !== remoteStream) {
        remoteAudioRef.current.srcObject = remoteStream;
      }
      remoteAudioRef.current.volume = vol;
      if (remoteStream) void remoteAudioRef.current.play().catch(() => undefined);
    }
    if (bigVideoRef.current) {
      if (bigStream && bigVideoRef.current.srcObject !== bigStream) {
        bigVideoRef.current.srcObject = bigStream;
      }
      bigVideoRef.current.muted = bigIsLocal;
      bigVideoRef.current.volume = vol;
      if (bigStream) void bigVideoRef.current.play().catch(() => undefined);
    }
    if (pipVideoRef.current) {
      if (pipStream && pipVideoRef.current.srcObject !== pipStream) {
        pipVideoRef.current.srcObject = pipStream;
      }
      pipVideoRef.current.muted = pipIsLocal;
      pipVideoRef.current.volume = vol;
      if (pipStream) void pipVideoRef.current.play().catch(() => undefined);
    }
  }, [speakerOn, remoteStream, localStream, bigStream, pipStream, bigIsLocal, pipIsLocal, isVideo]);

  if (!callSession || callSession.status === 'incoming_ringing') return null;

  const callTimer = `${String(Math.floor(elapsed / 60)).padStart(2, '0')}:${String(elapsed % 60).padStart(2, '0')}`;
  const outgoingLabel = peerOnline ? 'Ringing…' : 'Calling…';
  const mirrorLocal = !isScreenSharing && callFacingMode === 'user';

  return (
    <div className="fixed inset-0 z-50 h-[100dvh] bg-black flex flex-col justify-between overflow-hidden">
      {/* Full-Screen Video Background (Opposite person BIG, or local preview while ringing) */}
      {isVideo && (
        <div className="absolute inset-0 bg-neutral-950">
          {bigStream ? (
            <video
              ref={bigVideoRef}
              autoPlay
              playsInline
              muted={bigIsLocal}
              className={`w-full h-full object-cover ${bigIsLocal && mirrorLocal ? '-scale-x-100' : ''}`}
            />
          ) : (
            <div className="w-full h-full flex flex-col items-center justify-center text-neutral-400">
              <Avatar name={senderName} />
              <p className="mt-3 text-sm">{callSession.status === 'outgoing_ringing' ? outgoingLabel : 'Connecting video…'}</p>
            </div>
          )}
          {/* Subtle top & bottom gradient scrims so header and buttons are always readable over video */}
          <div className="pointer-events-none absolute inset-x-0 top-0 h-28 bg-gradient-to-b from-black/75 to-transparent" />
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-36 bg-gradient-to-t from-black/85 to-transparent" />
        </div>
      )}

      {/* Small Floating PiP Window (My camera SMALL — tap to swap big/small) */}
      {isVideo && pipStream && (
        <button
          type="button"
          onClick={() => setSwapped((s) => !s)}
          title="Tap to swap camera views"
          className="absolute top-[max(4.5rem,calc(env(safe-area-inset-top,1rem)+3.75rem))] right-3.5 w-28 h-40 sm:w-36 sm:h-48 rounded-2xl overflow-hidden shadow-2xl border-2 border-white/30 bg-neutral-900 z-20 cursor-pointer active:scale-95 transition-transform"
        >
          <video
            ref={pipVideoRef}
            autoPlay
            playsInline
            muted={pipIsLocal}
            className={`w-full h-full object-cover ${pipIsLocal && mirrorLocal ? '-scale-x-100' : ''}`}
          />
          <span className="absolute bottom-1.5 left-1/2 -translate-x-1/2 px-1.5 py-0.5 rounded-full bg-black/60 text-[9px] text-white/90 font-medium">
            {pipIsLocal ? 'You' : senderName}
          </span>
        </button>
      )}

      {/* Top Header */}
      <div className="relative z-10 flex justify-between items-center text-white px-4 sm:px-6 pt-[max(1.25rem,env(safe-area-inset-top,1.25rem))] shrink-0">
        <div>
          <h2 className="text-lg font-semibold drop-shadow">{senderName}</h2>
          <p className="text-sm text-emerald-400 font-medium drop-shadow">
            {callSession.status === 'outgoing_ringing'
              ? outgoingLabel
              : `${isVideo ? 'Video Call' : 'Voice Call'} • ${callTimer}`}
          </p>
        </div>
        <span className="text-[11px] px-2.5 py-1 rounded-full bg-black/50 border border-emerald-500/40 text-emerald-300 font-medium backdrop-blur-sm">
          🔒 E2EE
        </span>
      </div>

      {/* Voice Call Center Avatar */}
      {!isVideo && (
        <div className="relative z-10 flex-1 min-h-0 flex items-center justify-center p-4">
          <div className="text-center space-y-4">
            <div className="w-28 h-28 rounded-full bg-neutral-800 text-3xl uppercase grid place-items-center mx-auto text-emerald-400 font-bold border-4 border-emerald-500/40 animate-pulse shadow-2xl shadow-emerald-950/60">
              {senderName.replace('@', '').charAt(0) || '📞'}
            </div>
            <p className="text-2xl font-bold text-white">{senderName}</p>
            <p className="text-sm text-neutral-400">
              {callSession.status === 'outgoing_ringing' ? outgoingLabel : `Connected • ${callTimer}`}
            </p>
            <audio ref={remoteAudioRef} autoPlay />
          </div>
        </div>
      )}

      {/* In-Call Controls */}
      <div className="relative z-10 flex justify-center items-start gap-3.5 sm:gap-6 px-4 pb-[max(1.75rem,env(safe-area-inset-bottom,1.75rem))] shrink-0">
        {/* Mute */}
        <button
          type="button"
          onClick={onToggleMute}
          className="flex flex-col items-center gap-1.5 cursor-pointer group"
        >
          <span
            className={`w-13 h-13 sm:w-14 sm:h-14 rounded-full inline-flex items-center justify-center text-xl transition-all shadow-lg backdrop-blur-md ${
              callSession.isMuted
                ? 'bg-red-600 text-white ring-2 ring-red-400/60'
                : 'bg-neutral-800/85 text-neutral-100 group-hover:bg-neutral-700'
            }`}
          >
            {callSession.isMuted ? '🔇' : '🎙️'}
          </span>
          <span className="text-[11px] text-neutral-200 font-medium drop-shadow">
            {callSession.isMuted ? 'Unmute' : 'Mute'}
          </span>
        </button>

        {/* Speaker */}
        <button
          type="button"
          onClick={() => setSpeakerOn((s) => !s)}
          className="flex flex-col items-center gap-1.5 cursor-pointer group"
        >
          <span
            className={`w-13 h-13 sm:w-14 sm:h-14 rounded-full inline-flex items-center justify-center text-xl transition-all shadow-lg backdrop-blur-md ${
              speakerOn
                ? 'bg-emerald-600 text-white ring-2 ring-emerald-400/60'
                : 'bg-neutral-800/85 text-neutral-300 group-hover:bg-neutral-700'
            }`}
          >
            {speakerOn ? '🔊' : '🔈'}
          </span>
          <span className="text-[11px] text-neutral-200 font-medium drop-shadow">
            {speakerOn ? 'Speaker' : 'Earpiece'}
          </span>
        </button>

        {/* Video-only controls */}
        {isVideo && (
          <>
            <button
              type="button"
              onClick={onToggleVideo}
              className="flex flex-col items-center gap-1.5 cursor-pointer group"
            >
              <span
                className={`w-13 h-13 sm:w-14 sm:h-14 rounded-full inline-flex items-center justify-center text-xl transition-all shadow-lg backdrop-blur-md ${
                  !callSession.isVideoEnabled
                    ? 'bg-red-600 text-white ring-2 ring-red-400/60'
                    : 'bg-neutral-800/85 text-neutral-100 group-hover:bg-neutral-700'
                }`}
              >
                {callSession.isVideoEnabled ? '📹' : '🚫'}
              </span>
              <span className="text-[11px] text-neutral-200 font-medium drop-shadow">
                {callSession.isVideoEnabled ? 'Camera' : 'Cam Off'}
              </span>
            </button>

            <button
              type="button"
              onClick={onSwitchCamera}
              className="flex flex-col items-center gap-1.5 cursor-pointer group"
            >
              <span className="w-13 h-13 sm:w-14 sm:h-14 rounded-full inline-flex items-center justify-center text-xl bg-neutral-800/85 text-neutral-100 group-hover:bg-neutral-700 transition-all shadow-lg backdrop-blur-md">
                🔄
              </span>
              <span className="text-[11px] text-neutral-200 font-medium drop-shadow">Flip</span>
            </button>

            <button
              type="button"
              onClick={onToggleScreenShare}
              className="hidden sm:flex flex-col items-center gap-1.5 cursor-pointer group"
            >
              <span
                className={`w-14 h-14 rounded-full inline-flex items-center justify-center text-xl transition-all shadow-lg backdrop-blur-md ${
                  isScreenSharing
                    ? 'bg-emerald-600 text-white ring-2 ring-emerald-400/60'
                    : 'bg-neutral-800/85 text-neutral-100 group-hover:bg-neutral-700'
                }`}
              >
                {isScreenSharing ? '🖥️' : '💻'}
              </span>
              <span className="text-[11px] text-neutral-200 font-medium drop-shadow">
                {isScreenSharing ? 'Sharing' : 'Share'}
              </span>
            </button>
          </>
        )}

        {/* End Call */}
        <button
          type="button"
          onClick={onEnd}
          className="flex flex-col items-center gap-1.5 cursor-pointer group"
        >
          <span className="w-13 h-13 sm:w-14 sm:h-14 rounded-full inline-flex items-center justify-center text-xl bg-red-600 hover:bg-red-500 text-white shadow-lg shadow-red-950/60 transition-all active:scale-95">
            📞
          </span>
          <span className="text-[11px] text-red-300 font-medium drop-shadow">End</span>
        </button>
      </div>
    </div>
  );
}

function SafetyPanel({ me, c, onVerify }: { me: string; c: Contact; onVerify: (v: boolean) => void }) {
  const [num, setNum] = useState('…');
  const key = activeKey(c);
  useEffect(() => {
    void safetyNumber(me, key).then(setNum);
  }, [me, key]);
  return (
    <div className="border-b border-neutral-800 bg-neutral-900 p-3 text-sm space-y-2">
      <p className="text-neutral-400">Compare this number with {contactName(c)} over a trusted channel. If it matches, no one is intercepting your chat.</p>
      <p className="font-mono text-lg tracking-wider text-emerald-400">{num}</p>
      <button className="rounded bg-neutral-800 px-3 py-1 hover:bg-neutral-700" onClick={() => onVerify(!c.verified)}>
        {c.verified ? 'Mark as unverified' : 'Mark as verified'}
      </button>
    </div>
  );
}

function GroupPanel({ g, me, chat, toast }: { g: Group; me: string; chat: ChatApi; toast: (s: string) => void }) {
  const isAdmin = g.admin === me;
  const [name, setName] = useState(g.name);
  const [add, setAdd] = useState('');
  const run = (p: Promise<unknown>, ok?: string) => p.then(() => ok && toast(ok)).catch((e: Error) => toast(e.message));
  const input = 'flex-1 rounded-md bg-neutral-950 border border-neutral-800 px-3 py-1.5 text-sm outline-none focus:border-emerald-500';
  return (
    <div className="border-b border-neutral-800 bg-neutral-900 p-3 text-sm space-y-3">
      <div className="flex items-center gap-2">
        <span className="text-neutral-400">⏳ Disappearing messages</span>
        <select className="bg-neutral-950 border border-neutral-800 rounded px-1 py-0.5" value={g.ttl} onChange={(e) => chat.setGroupTtl(g.id, Number(e.target.value))}>
          {TTLS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </div>
      {isAdmin && (
        <div className="flex gap-2">
          <input className={input} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          <button className="rounded bg-neutral-800 px-3 hover:bg-neutral-700" onClick={() => void run(chat.updateGroup(g.id, { name }), 'Renamed')}>Rename</button>
        </div>
      )}
      <ul className="space-y-1">
        {g.members.map((id) => {
          const c = chat.contacts[id];
          return (
            <li key={id} className="flex items-center justify-between">
              <span>
                {id === me ? 'You' : c ? contactName(c) : 'Unknown member'}
                {g.admin === id && <span className="ml-2 text-xs text-emerald-400">admin</span>}
                {c?.keyChanged && <span className="ml-2 text-xs text-red-300">⚠ key changed</span>}
              </span>
              {isAdmin && id !== me && <button className="text-xs text-neutral-400 hover:text-red-300" onClick={() => void run(chat.updateGroup(g.id, { removeIds: [id] }), 'Removed')}>Remove</button>}
            </li>
          );
        })}
      </ul>
      {isAdmin && g.members.length < MAX_GROUP && (
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (add.trim()) void run(chat.updateGroup(g.id, { add: add.split(/[\s,]+/) }), 'Members added').then(() => setAdd('')); }}>
          <input className={input} placeholder="Add exact usernames" value={add} onChange={(e) => setAdd(e.target.value)} />
          <button className="rounded bg-emerald-600 px-3 hover:bg-emerald-500">Add</button>
        </form>
      )}
      <button className="text-xs text-red-300 hover:text-red-200" onClick={() => void run(chat.leaveGroup(g.id))}>Leave group</button>
    </div>
  );
}

export default function Chat({ session, note, onLogout }: { session: Session; note?: string; onLogout: () => void }) {
  const chat = useChat(session, onLogout);
  const { contacts, groups, messages, active, online, error, unread, presence, lastSeen, typing, blocked, settings, stories, callSession, localStream, remoteStream } = chat;
  const [search, setSearch] = useState('');
  const [draft, setDraft] = useState('');
  const [showInfo, setShowInfo] = useState(false);
  const [banner, setBanner] = useState(note);
  const [modal, setModal] = useState<null | 'settings' | 'report' | 'group' | 'story_create' | 'story_view' | 'poll' | 'task' | 'contact_profile'>(null);
  const [nameDraft, setNameDraft] = useState(chat.displayName);
  const [bioDraft, setBioDraft] = useState(chat.bio);
  const [reason, setReason] = useState('spam');
  const [details, setDetails] = useState('');
  const [attach, setAttach] = useState(false);
  const [toast, setToast] = useState('');
  const [gName, setGName] = useState('');
  const [gMembers, setGMembers] = useState('');
  const [recSecs, setRecSecs] = useState<number | null>(null);

  // Poll state
  const [pollQ, setPollQ] = useState('');
  const [pollOpts, setPollOpts] = useState(['', '']);

  // Task state
  const [taskTitle, setTaskTitle] = useState('');
  const [taskItems, setTaskItems] = useState(['', '']);

  // Stories viewing & creating
  const [storyText, setStoryText] = useState('');
  const [activeStoryGroup, setActiveStoryGroup] = useState<Story[] | null>(null);
  const [storyIndex, setStoryIndex] = useState(0);

  // Search & Starred filters inside active chat
  const [filterStarred, setFilterStarred] = useState(false);
  const [showInChatSearch, setShowInChatSearch] = useState(false);
  const [inChatSearch, setInChatSearch] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [selectedEmojiCat, setSelectedEmojiCat] = useState(0);
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState('');
  const [cameraModalOpen, setCameraModalOpen] = useState(false);
  const [deleteTargetMsg, setDeleteTargetMsg] = useState<Msg | null>(null);
  const [selectedMsgId, setSelectedMsgId] = useState<string | null>(null);
  const [showAttachMenu, setShowAttachMenu] = useState(false);
  const [mobileTab, setMobileTab] = useState<'chats' | 'groups' | 'stories'>('chats');
  const [notifPerm, setNotifPerm] = useState<string>(() =>
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported',
  );
  const [pushState, setPushState] = useState<string>('');

  // Auto-subscribe push on native Android APK immediately, and on web whenever permission is granted
  useEffect(() => {
    const isNative = !!(window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.();
    if (isNative || notifPerm === 'granted') {
      void subscribeWebPush().then((res) => {
        setPushState(res.ok ? 'Active ✅' : (res.reason || 'Not subscribed'));
      });
    }
  }, [notifPerm]);

  const chatRef = useRef(chat);
  chatRef.current = chat;
  const pendingCallActionRef = useRef<{ action: string; callerId: string } | null>(null);
  const [autoAcceptingCall, setAutoAcceptingCall] = useState(false);

  // Capture ?callAction=accept|decline&caller=... ONCE on mount (never re-run on chat state changes!)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const action = params.get('callAction');
    const callerId = params.get('caller');
    if (action && callerId) {
      pendingCallActionRef.current = { action, callerId };
      if (action === 'accept') setAutoAcceptingCall(true);
      window.history.replaceState({}, '', window.location.pathname);
    }
    const onSwMsg = (ev: MessageEvent) => {
      if (ev.data?.type === 'call_action' && ev.data.callerId) {
        const act = ev.data.action as string;
        const cid = ev.data.callerId as string;
        const current = chatRef.current.callSession;
        if (act === 'decline') {
          pendingCallActionRef.current = null;
          setAutoAcceptingCall(false);
          if (current?.status === 'incoming_ringing') void chatRef.current.rejectCall();
          return;
        }
        if (act === 'accept') {
          if (current?.status === 'incoming_ringing') {
            setAutoAcceptingCall(true);
            void chatRef.current.acceptCall().finally(() => setAutoAcceptingCall(false));
          } else {
            pendingCallActionRef.current = { action: 'accept', callerId: cid };
            setAutoAcceptingCall(true);
          }
        }
      }
    };
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', onSwMsg);
      return () => navigator.serviceWorker.removeEventListener('message', onSwMsg);
    }
  }, []);

  // Auto-accept or auto-decline the instant the flushed call offer arrives from server
  useEffect(() => {
    const pending = pendingCallActionRef.current;
    if (!pending) return;
    if (callSession?.status === 'incoming_ringing' && callSession.peerId === pending.callerId) {
      pendingCallActionRef.current = null;
      if (pending.action === 'accept') {
        void chatRef.current.acceptCall().finally(() => setAutoAcceptingCall(false));
      } else if (pending.action === 'decline') {
        setAutoAcceptingCall(false);
        void chatRef.current.rejectCall();
      }
    }
  }, [callSession?.status, callSession?.peerId]);

  // Safety timeout: if auto-accept takes >8s (caller hung up), clear the connecting banner
  useEffect(() => {
    if (!autoAcceptingCall) return;
    const t = window.setTimeout(() => setAutoAcceptingCall(false), 8000);
    return () => window.clearTimeout(t);
  }, [autoAcceptingCall]);

  useEffect(() => {
    if (!chat.inAppNotif) return;
    const t = window.setTimeout(() => chat.clearInAppNotif(), 4500);
    return () => window.clearTimeout(t);
  }, [chat.inAppNotif]);

  const bottom = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const nativeCamRef = useRef<HTMLInputElement>(null);
  const storyFileRef = useRef<HTMLInputElement>(null);
  const backupImportRef = useRef<HTMLInputElement>(null);
  const recRef = useRef<{ mr: MediaRecorder; chunks: Blob[]; stream: MediaStream; start: number } | null>(null);

  const callPeerOnline = callSession ? !!presence[callSession.peerId] : false;
  useEffect(() => {
    if (callSession?.status === 'incoming_ringing') {
      ringtone.start();
    } else if (callSession?.status === 'outgoing_ringing' && callPeerOnline) {
      ringtone.startDialTone();
    } else {
      ringtone.stop();
    }
    return () => ringtone.stop();
  }, [callSession?.status, callPeerOnline]);

  const g = active ? groups[active] : undefined;
  const c = active && !g ? contacts[active] : undefined;
  const isBlocked = !!c && blocked.has(c.id);
  const thread = useMemo(() => messages.filter((m) => m.peerId === active), [messages, active]);
  const pinnedMsgs = useMemo(() => thread.filter((m) => m.pinned), [thread]);
  const displayedThread = useMemo(() => {
    let list = thread;
    if (filterStarred) {
      list = list.filter((m) => m.starred);
    }
    if (inChatSearch.trim()) {
      const q = inChatSearch.toLowerCase();
      list = list.filter((m) => m.text?.toLowerCase().includes(q) || m.media?.name.toLowerCase().includes(q));
    }
    return list;
  }, [thread, filterStarred, inChatSearch]);

  const themeClass = useMemo(() => {
    switch (settings.theme) {
      case 'oled': return 'theme-oled';
      case 'midnight': return 'theme-midnight';
      case 'cyberpunk': return 'theme-cyberpunk';
      default: return 'theme-emerald';
    }
  }, [settings.theme]);
  const last = (id: string) => messages.filter((m) => m.peerId === id).at(-1);
  const convs = [
    ...Object.values(contacts).filter((x) => !x.implicit).map((x) => ({ id: x.id, name: contactName(x), group: false, contact: x })),
    ...Object.values(groups).map((x) => ({ id: x.id, name: x.name, group: true, contact: undefined as Contact | undefined })),
  ].sort((a, b) => (last(b.id)?.ts ?? 0) - (last(a.id)?.ts ?? 0));
  const myName = chat.displayName || `@${session.user.username}`;
  const senderName = (id?: string) => (id && contacts[id] ? contactName(contacts[id]) : id === session.user.id ? 'You' : 'Unknown');
  const convReady = !!active && (g ? true : !!c && !c.keyChanged && !isBlocked);

  // Smart replies based on latest message
  const smartReplies = useMemo(() => {
    if (!thread.length) return [];
    const lastMsg = thread[thread.length - 1];
    if (lastMsg.mine || !lastMsg.text) return [];
    return generateSmartReplies(lastMsg.text);
  }, [thread]);

  useEffect(() => {
    if (!active && convs.length > 0 && typeof window !== 'undefined' && window.innerWidth >= 768) {
      chat.select(convs[0].id);
    }
  }, [active, convs]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [thread.length, active]);
  useEffect(() => {
    setShowInfo(false);
    setMenuOpen(false);
    setShowEmojiPicker(false);
    setShowAttachMenu(false);
    setSelectedMsgId(null);
    void stopRecRef.current(false);
  }, [active]);
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(''), 3000);
    return () => window.clearTimeout(t);
  }, [toast]);

  // Voice recording
  const stopRec = (sendIt: boolean) =>
    new Promise<void>((resolve) => {
      const r = recRef.current;
      if (!r) return resolve();
      recRef.current = null;
      setRecSecs(null);
      const target = active;
      r.mr.onstop = () => {
        r.stream.getTracks().forEach((t) => t.stop());
        if (sendIt && target && r.chunks.length) {
          const mime = (r.mr.mimeType || 'audio/webm').split(';')[0];
          const ext = mime.includes('ogg') ? 'ogg' : mime.includes('mp4') ? 'm4a' : 'webm';
          void chat.sendMedia(target, new Blob(r.chunks, { type: mime }), { name: `voice-${Date.now()}.${ext}`, mime, kind: 'audio', dur: Math.round((Date.now() - r.start) / 1000) });
        }
        resolve();
      };
      r.mr.stop();
    });
  const stopRecRef = useRef(stopRec);
  stopRecRef.current = stopRec;

  const startRec = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mr = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      mr.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data);
      };
      recRef.current = { mr, chunks, stream, start: Date.now() };
      mr.start();
      setRecSecs(0);
    } catch {
      setToast('Microphone unavailable or permission denied');
    }
  };

  useEffect(() => {
    if (recSecs === null) return;
    const t = window.setInterval(() => {
      const r = recRef.current;
      if (!r) return;
      const s = Math.floor((Date.now() - r.start) / 1000);
      setRecSecs(s);
      if (s >= 120) void stopRecRef.current(true);
    }, 500);
    return () => window.clearInterval(t);
  }, [recSecs === null]);

  const optimizeCameraPhoto = async (f: File): Promise<File> => {
    if (f.size <= 6 * 1024 * 1024) return f;
    try {
      const bmp = await createImageBitmap(f);
      const maxDim = 2048;
      const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(bmp.width * scale);
      canvas.height = Math.round(bmp.height * scale);
      const ctx = canvas.getContext('2d');
      if (!ctx) return f;
      ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
      bmp.close();
      const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', 0.94));
      if (!blob) return f;
      return new File([blob], f.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' });
    } catch {
      return f;
    }
  };

  const onFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f || !active) return;
    const mime = f.type || 'application/octet-stream';
    if (IMG.includes(mime)) {
      void optimizeCameraPhoto(f).then((opt) => {
        void chat.sendMedia(active, opt, { name: opt.name, mime: opt.type || mime, kind: 'image' }, draft);
      });
    } else {
      void chat.sendMedia(active, f, { name: f.name, mime, kind: 'file' }, draft);
    }
    setDraft('');
  };

  const onNativeCameraFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f || !active) return;
    void optimizeCameraPhoto(f).then((opt) => {
      void chat.sendMedia(active, opt, { name: opt.name || `photo_${Date.now()}.jpg`, mime: opt.type || 'image/jpeg', kind: 'image' }, draft);
    });
    setDraft('');
  };

  const openCamera = () => {
    const isMobile = typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    if (isMobile && nativeCamRef.current) {
      nativeCamRef.current.click();
    } else {
      setCameraModalOpen(true);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!active || !draft.trim()) return;
    const text = draft;
    setDraft('');
    playMessageSent();
    await chat.send(active, text);
  };

  const submitReport = async () => {
    if (!c) return;
    const evidence = attach
      ? thread
          .filter((m) => !m.failed)
          .slice(-5)
          .map((m) => `[${new Date(m.ts).toISOString()}] ${m.mine ? 'reporter' : 'reported'}: ${m.text}`)
          .join('\n')
          .slice(0, 4000)
      : undefined;
    try {
      await reportUser(c.id, reason, details, evidence);
      setModal(null);
      setDetails('');
      setAttach(false);
      setToast('Report sent');
    } catch (e) {
      setToast(e instanceof Error ? e.message : 'Report failed');
    }
  };

  const handleCreatePoll = () => {
    if (!active || !pollQ.trim()) return;
    const clean = pollOpts.map((o) => o.trim()).filter(Boolean);
    if (clean.length < 2) return setToast('Please enter at least 2 options');
    const pollObj: PollData = {
      question: pollQ.trim(),
      options: clean.map((txt, idx) => ({ id: String(idx + 1), text: txt, voters: [] })),
      multi: false,
    };
    void chat.send(active, '', undefined, pollObj);
    setModal(null);
    setPollQ('');
    setPollOpts(['', '']);
  };

  const handleCreateTask = () => {
    if (!active || !taskTitle.trim()) return;
    const clean = taskItems.map((o) => o.trim()).filter(Boolean);
    if (!clean.length) return setToast('Please enter at least 1 checklist item');
    const taskObj: TaskData = {
      title: taskTitle.trim(),
      items: clean.map((txt, idx) => ({ id: String(idx + 1), text: txt, done: false })),
    };
    void chat.send(active, '', undefined, undefined, taskObj);
    setModal(null);
    setTaskTitle('');
    setTaskItems(['', '']);
  };

  const handlePostStory = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    try {
      await chat.postStory(storyText, f);
      setModal(null);
      setStoryText('');
      setToast('Story published! (Expires in 24h)');
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'Failed to post story');
    }
  };

  const handleBackupExport = async () => {
    try {
      const b64 = await chat.exportMyBackup();
      const blob = new Blob([b64], { type: 'text/plain' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `secure-chat-backup-${new Date().toISOString().slice(0, 10)}.secbackup`;
      a.click();
      setToast('Backup exported successfully! 📦');
    } catch {
      setToast('Could not export backup');
    }
  };

  const handleBackupImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    try {
      const txt = await f.text();
      const count = await chat.importMyBackup(txt.trim());
      setToast(`Restored ${count} messages from backup! ✅`);
    } catch {
      setToast('Invalid backup file');
    }
  };

  const field = 'w-full rounded-md bg-neutral-950 border border-neutral-800 px-3 py-2 text-sm outline-none focus:border-emerald-500 text-neutral-100';
  const canRecord = typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;

  return (
    <div className={`h-[100dvh] max-h-[100dvh] w-full flex overflow-hidden select-none ${themeClass}`}>
      {/* In-App Floating Message Notification Banner */}
      {chat.inAppNotif && (
        <button
          type="button"
          onClick={() => {
            chat.select(chat.inAppNotif!.convId);
            chat.clearInAppNotif();
          }}
          className="fixed top-[max(0.75rem,env(safe-area-inset-top,0.75rem))] left-1/2 -translate-x-1/2 z-50 w-[calc(100%-1.5rem)] max-w-sm rounded-2xl bg-neutral-900/95 border border-emerald-500/40 px-4 py-3 shadow-2xl backdrop-blur-md flex items-center gap-3 text-left cursor-pointer active:scale-[0.98] transition-transform"
        >
          <img src="/icon-192.png" alt="Riot" className="w-9 h-9 rounded-xl shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-bold text-emerald-400 truncate">{chat.inAppNotif.sender}</p>
            <p className="text-xs text-neutral-200 truncate">{chat.inAppNotif.body}</p>
          </div>
          <span className="text-[10px] text-neutral-400 shrink-0">View</span>
        </button>
      )}

      {/* Video / Voice Call Overlay */}
      <VideoCallOverlay
        callSession={callSession}
        localStream={localStream}
        remoteStream={remoteStream}
        onEnd={chat.endCall}
        onToggleMute={chat.toggleCallMute}
        onToggleVideo={chat.toggleCallVideo}
        isScreenSharing={chat.isScreenSharing}
        onToggleScreenShare={chat.toggleScreenShare}
        onSwitchCamera={chat.switchCallCamera}
        callFacingMode={chat.callFacingMode}
        senderName={callSession ? senderName(callSession.peerId) : ''}
        peerOnline={callPeerOnline}
      />

      {/* Incoming Call Ringing Modal (hidden when auto-accepting directly from notification bar) */}
      {callSession?.status === 'incoming_ringing' && !autoAcceptingCall && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-neutral-900 border border-neutral-800 rounded-2xl p-6 max-w-sm w-full text-center space-y-4 shadow-2xl animate-bounce">
            <Avatar name={senderName(callSession.peerId)} />
            <div>
              <h3 className="font-bold text-lg text-neutral-100">{senderName(callSession.peerId)}</h3>
              <p className="text-sm text-emerald-400">Incoming {callSession.type === 'video' ? 'Video' : 'Voice'} Call…</p>
            </div>
            <div className="flex justify-center gap-6 pt-2">
              <button onClick={() => void chat.rejectCall()} className="px-5 py-2.5 rounded-full bg-red-600 hover:bg-red-500 text-white font-medium text-sm flex items-center gap-1.5 shadow-lg">
                ✕ Decline
              </button>
              <button onClick={() => void chat.acceptCall()} className="px-5 py-2.5 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white font-medium text-sm flex items-center gap-1.5 shadow-lg">
                ✓ Accept
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Left Sidebar / Mobile App Home */}
      <aside className={`w-full md:w-80 h-full overflow-hidden shrink-0 border-r border-neutral-800 flex-col bg-neutral-950 ${active ? 'hidden md:flex' : 'flex'}`}>
        {/* Top App Bar */}
        <div className="px-4 py-3 pt-[max(0.75rem,env(safe-area-inset-top,0.75rem))] border-b border-neutral-800/80 flex items-center gap-3 shrink-0 bg-neutral-950/95 backdrop-blur-md">
          {/* Mobile Brand Logo */}
          <img src="/logo.svg" alt="Riot" className="w-8 h-8 rounded-lg md:hidden shrink-0 shadow-md" />
          <div className="hidden md:block">
            <Avatar name={myName} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <p className="font-bold text-lg md:text-base md:font-medium truncate text-white md:text-neutral-200 tracking-tight">
                <span className="md:hidden">Riot</span>
                <span className="hidden md:inline">{myName}</span>
              </p>
              <span className={`md:hidden inline-block w-2 h-2 rounded-full ${online ? 'bg-emerald-400' : 'bg-amber-400 animate-pulse'}`} title={online ? 'Connected' : 'Connecting…'} />
            </div>
            <p className="hidden md:block text-xs">
              <span className={online ? 'text-emerald-400' : 'text-amber-400'}>{online ? '● connected' : '○ connecting…'}</span>
            </p>
            <p className="md:hidden text-[11px] text-neutral-400 truncate">{myName}</p>
          </div>
          <button title="New group" className="w-9 h-9 inline-flex items-center justify-center rounded-xl hover:bg-neutral-800 text-neutral-300 hover:text-white leading-none cursor-pointer transition-colors" onClick={() => setModal('group')}>👥</button>
          <button title="Settings & Backup" className="w-9 h-9 inline-flex items-center justify-center rounded-xl hover:bg-neutral-800 text-neutral-300 hover:text-white leading-none cursor-pointer transition-colors" onClick={() => { setNameDraft(chat.displayName); setModal('settings'); }}>⚙</button>
        </div>

        {/* One-tap Notification Permission Prompt */}
        {notifPerm === 'default' && (
          <div className="px-3 py-2 bg-emerald-950/50 border-b border-emerald-800/40 flex items-center justify-between gap-2 shrink-0">
            <span className="text-xs text-emerald-200">🔔 Enable message notifications</span>
            <button
              type="button"
              onClick={async () => {
                if ('Notification' in window) {
                  const res = await Notification.requestPermission();
                  setNotifPerm(res);
                  if (res === 'granted') {
                    await chat.updateSettings({ notify: true });
                    setToast('Notifications enabled! 🔔');
                  }
                }
              }}
              className="px-3 py-1 rounded-full bg-emerald-500 hover:bg-emerald-400 text-black text-xs font-bold cursor-pointer shrink-0"
            >
              Allow
            </button>
          </div>
        )}

        {/* Desktop Stories Tray (always shown on desktop; on mobile shown inside Stories tab) */}
        <div className={`${mobileTab === 'stories' ? 'block' : 'hidden md:block'} p-3 border-b border-neutral-800 bg-neutral-900/40 shrink-0`}>
          <div className="flex items-center gap-2 mb-2 justify-between">
            <span className="text-[11px] font-semibold text-neutral-400 uppercase tracking-wider">Stories (24h)</span>
            <button
              onClick={() => setModal('story_create')}
              className="text-xs text-emerald-400 hover:text-emerald-300 font-semibold cursor-pointer"
            >
              + Add Story
            </button>
          </div>
          <div className="flex gap-3 overflow-x-auto pb-1 scrollbar-none items-center">
            {/* My Story */}
            <div
              className="flex flex-col items-center shrink-0 cursor-pointer"
              onClick={() => {
                const myStories = stories[session.user.id];
                if (myStories && myStories.length) {
                  setActiveStoryGroup(myStories);
                  setStoryIndex(0);
                  setModal('story_view');
                } else {
                  setModal('story_create');
                }
              }}
            >
              <div className={`h-12 w-12 md:h-11 md:w-11 rounded-full grid place-items-center text-sm uppercase ${stories[session.user.id]?.length ? 'ring-2 ring-emerald-500 bg-neutral-800 text-white font-bold' : 'border-2 border-dashed border-neutral-700 bg-neutral-900 text-emerald-400 font-bold'}`}>
                {stories[session.user.id]?.length ? myName.charAt(0) : '+'}
              </div>
              <span className="text-[11px] md:text-[10px] text-neutral-300 mt-1 truncate max-w-[56px]">My Story</span>
            </div>

            {/* Contacts Stories */}
            {Object.entries(stories).filter(([authId, sList]) => authId !== session.user.id && sList.length > 0).map(([authId, sList]) => (
              <div
                key={authId}
                className="flex flex-col items-center shrink-0 cursor-pointer"
                onClick={() => {
                  setActiveStoryGroup(sList);
                  setStoryIndex(0);
                  setModal('story_view');
                }}
              >
                <div className="h-12 w-12 md:h-11 md:w-11 rounded-full grid place-items-center text-sm uppercase ring-2 ring-emerald-500 bg-neutral-800 text-neutral-100 font-semibold">
                  {senderName(authId).charAt(0)}
                </div>
                <span className="text-[11px] md:text-[10px] text-neutral-300 mt-1 truncate max-w-[56px]">{senderName(authId)}</span>
              </div>
            ))}
          </div>
        </div>

        {/* Mobile Stories Full View (only when Stories tab active on mobile) */}
        {mobileTab === 'stories' && (
          <div className="flex-1 overflow-y-auto p-4 space-y-3 md:hidden">
            <button
              type="button"
              onClick={() => setModal('story_create')}
              className="w-full py-3 px-4 rounded-2xl bg-emerald-600/15 border border-emerald-500/40 text-emerald-300 font-semibold text-sm flex items-center justify-center gap-2 cursor-pointer"
            >
              <span>➕</span>
              <span>Post a 24h Encrypted Story</span>
            </button>
            <p className="text-xs text-neutral-500 text-center pt-2">
              Tap any story circle above to view. Stories vanish automatically after 24 hours.
            </p>
          </div>
        )}

        {/* Search & New Chat */}
        <form
          className={`${mobileTab === 'stories' ? 'hidden md:block' : 'block'} px-3 py-2.5 shrink-0 space-y-1`}
          onSubmit={(e) => { e.preventDefault(); if (search.trim()) { void chat.startChat(search); setSearch(''); } }}
        >
          <div className="flex gap-2">
            <input
              className="flex-1 rounded-full bg-neutral-900 border border-neutral-800 px-4 py-2 text-sm outline-none focus:border-emerald-500 text-neutral-100 placeholder-neutral-500"
              placeholder="Search exact username…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {search.trim() && (
              <button
                type="submit"
                className="px-4 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer shrink-0"
              >
                Chat
              </button>
            )}
          </div>
          {error && <p className="text-xs text-red-400 px-2">{error}</p>}
        </form>

        {/* Mobile Groups Action Button */}
        {mobileTab === 'groups' && (
          <div className="px-3 pb-2 md:hidden shrink-0">
            <button
              type="button"
              onClick={() => setModal('group')}
              className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-sm flex items-center justify-center gap-2 shadow-md cursor-pointer"
            >
              <span>👥</span>
              <span>Create New Group</span>
            </button>
          </div>
        )}

        {/* Chats / Groups List */}
        <ul className={`${mobileTab === 'stories' ? 'hidden md:block' : 'block'} flex-1 min-h-0 overflow-y-auto`}>
          {convs
            .filter((x) => (mobileTab === 'groups' ? x.group : true))
            .map((x) => {
              const lastMsg = last(x.id);
              const count = unread[x.id] || 0;
              return (
            <li key={x.id}>
              <button onClick={() => chat.select(x.id)} className={`w-full text-left px-4 py-3 hover:bg-neutral-900/70 active:bg-neutral-900 flex gap-3 items-center border-b border-neutral-900/60 transition-colors ${x.id === active ? 'bg-neutral-900' : ''}`}>
                <Avatar name={x.name} group={x.group} online={!x.group && presence[x.id]} />
                <span className="min-w-0 flex-1">
                  <span className="flex justify-between items-center gap-2">
                    <span className={`truncate text-[15px] md:text-sm ${count ? 'font-bold text-white' : 'font-medium text-neutral-100'}`}>{x.name}</span>
                    <span className={`text-[11px] shrink-0 ${count ? 'text-emerald-400 font-semibold' : 'text-neutral-500'}`}>
                      {lastMsg ? new Date(lastMsg.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}
                    </span>
                  </span>
                  <span className="flex justify-between items-center gap-2 mt-0.5">
                    <span className={`block text-xs truncate ${count ? 'text-neutral-200 font-medium' : 'text-neutral-400'}`}>
                      {typing[x.id] ? <span className="text-emerald-400 font-medium">typing…</span> : (() => {
                        if (!lastMsg) return x.group ? 'Group chat' : 'No messages yet';
                        if (lastMsg.poll) return '📊 Poll: ' + lastMsg.poll.question;
                        if (lastMsg.task) return '📋 Task: ' + lastMsg.task.title;
                        if (lastMsg.call) return lastMsg.call.type === 'video' ? '📹 Video call' : '📞 Voice call';
                        if (lastMsg.media) return lastMsg.media.kind === 'audio' ? '🎤 Voice message' : lastMsg.media.kind === 'image' ? '🖼 Photo' : '📎 File';
                        return lastMsg.text;
                      })()}
                    </span>
                    <span className="text-xs flex items-center gap-1 shrink-0">
                      {x.contact?.keyChanged ? '⚠️' : x.contact?.verified ? '✅' : ''}
                      {!x.group && blocked.has(x.id) ? '🚫' : ''}
                      {count > 0 && (
                        <span className="min-w-[22px] h-[22px] px-1.5 rounded-full bg-emerald-500 text-black text-[11px] font-extrabold inline-flex items-center justify-center shadow-sm shadow-emerald-950">
                          {count > 99 ? '99+' : count}
                        </span>
                      )}
                    </span>
                  </span>
                </span>
              </button>
            </li>
              );
            })}
          {convs.filter((x) => (mobileTab === 'groups' ? x.group : true)).length === 0 && (
            <li className="p-8 text-center text-xs text-neutral-500">
              {mobileTab === 'groups'
                ? 'No groups yet. Tap "Create New Group" above!'
                : 'No chats yet. Search an exact username above to start chatting.'}
            </li>
          )}
        </ul>

        {/* Native Mobile Bottom Navigation Bar */}
        <nav className="md:hidden shrink-0 border-t border-neutral-800 bg-neutral-950/95 backdrop-blur-md grid grid-cols-4 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom,0.5rem))]">
          <button
            type="button"
            onClick={() => setMobileTab('chats')}
            className={`relative flex flex-col items-center justify-center py-1 gap-0.5 text-[11px] font-medium cursor-pointer transition-colors ${
              mobileTab === 'chats' ? 'text-emerald-400' : 'text-neutral-400'
            }`}
          >
            <span className="relative text-lg leading-none">
              💬
              {Object.values(unread).reduce((a, b) => a + b, 0) > 0 && (
                <span className="absolute -top-1.5 -right-3 min-w-[18px] h-[18px] px-1 rounded-full bg-emerald-500 text-black text-[10px] font-extrabold inline-flex items-center justify-center">
                  {Object.values(unread).reduce((a, b) => a + b, 0) > 99 ? '99+' : Object.values(unread).reduce((a, b) => a + b, 0)}
                </span>
              )}
            </span>
            <span>Chats</span>
          </button>
          <button
            type="button"
            onClick={() => setMobileTab('groups')}
            className={`flex flex-col items-center justify-center py-1 gap-0.5 text-[11px] font-medium cursor-pointer transition-colors ${
              mobileTab === 'groups' ? 'text-emerald-400' : 'text-neutral-400'
            }`}
          >
            <span className="text-lg leading-none">👥</span>
            <span>Groups</span>
          </button>
          <button
            type="button"
            onClick={() => setMobileTab('stories')}
            className={`flex flex-col items-center justify-center py-1 gap-0.5 text-[11px] font-medium cursor-pointer transition-colors ${
              mobileTab === 'stories' ? 'text-emerald-400' : 'text-neutral-400'
            }`}
          >
            <span className="text-lg leading-none">⭕</span>
            <span>Stories</span>
          </button>
          <button
            type="button"
            onClick={() => { setNameDraft(chat.displayName); setModal('settings'); }}
            className="flex flex-col items-center justify-center py-1 gap-0.5 text-[11px] font-medium text-neutral-400 hover:text-white cursor-pointer transition-colors"
          >
            <span className="text-lg leading-none">⚙️</span>
            <span>Settings</span>
          </button>
        </nav>
      </aside>

      {/* Main Conversation Window */}
      <main className={`flex-1 flex-col min-w-0 bg-neutral-950 h-full overflow-hidden ${active ? 'flex' : 'hidden md:flex'}`}>
        {banner && (
          <div className="bg-amber-900/40 text-amber-200 text-sm p-2 flex justify-between gap-2 border-b border-amber-800/50">
            <span>{banner}</span>
            <button onClick={() => setBanner(undefined)}>✕</button>
          </div>
        )}
        {!g && !c ? (
          <div className="flex-1 grid place-items-center text-neutral-500 text-sm p-4 text-center">
            Search an exact username, or create a group 👥, to start an encrypted chat.
          </div>
        ) : (
          <>
            {/* Header */}
            <header className="p-3 pt-[max(0.75rem,env(safe-area-inset-top,0.75rem))] border-b border-neutral-800 flex items-center justify-between gap-2 sm:gap-3 bg-neutral-900/50 shrink-0">
              <div className="flex items-center gap-2 sm:gap-3 min-w-0">
                <button
                  type="button"
                  onClick={() => chat.select(null)}
                  className="md:hidden w-9 h-9 -ml-1 inline-flex items-center justify-center text-neutral-300 hover:text-white rounded-lg hover:bg-neutral-800 cursor-pointer text-lg font-bold leading-none transition-colors shrink-0"
                  title="Back to chats"
                >
                  ←
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (g) {
                      setShowInfo((s) => !s);
                    } else if (c) {
                      void chat.refreshPeer(c.id).catch(() => undefined);
                      setModal('contact_profile');
                    }
                  }}
                  className="flex items-center gap-2 sm:gap-3 min-w-0 text-left cursor-pointer group"
                  title={g ? 'Group info' : 'View contact profile'}
                >
                  <Avatar name={g ? g.name : contactName(c!)} group={!!g} online={c ? presence[c.id] : false} />
                  <div className="min-w-0">
                    <p className="font-medium truncate text-neutral-100 group-hover:text-emerald-300 transition-colors">
                      {g ? g.name : contactName(c!)} {c?.displayName && <span className="text-xs text-neutral-500">@{c.username}</span>}
                    </p>
                    <p className="text-xs text-neutral-400">
                      {g ? (
                        `${g.members.length} members`
                      ) : typing[c!.id] ? (
                        <span className="text-emerald-400 font-medium">typing…</span>
                      ) : presence[c!.id] ? (
                        <span className="text-emerald-400 font-medium flex items-center gap-1.5">
                          <span className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                          online
                        </span>
                      ) : (
                        <span className="text-neutral-400">{formatLastSeen(lastSeen[c!.id])}</span>
                      )}
                    </p>
                  </div>
                </button>
              </div>
              <div className="flex items-center gap-1 sm:gap-2 text-xs text-neutral-400 shrink-0 relative">
                {c && (
                  <>
                    <button
                      title="Voice Call"
                      className="w-9 h-9 inline-flex items-center justify-center rounded-lg hover:bg-neutral-800 text-neutral-200 text-base leading-none cursor-pointer transition-colors"
                      onClick={() => void chat.startCall(c.id, 'audio')}
                    >
                      📞
                    </button>
                    <button
                      title="Video Call"
                      className="w-9 h-9 inline-flex items-center justify-center rounded-lg hover:bg-neutral-800 text-neutral-200 text-base leading-none cursor-pointer transition-colors"
                      onClick={() => void chat.startCall(c.id, 'video')}
                    >
                      📹
                    </button>
                  </>
                )}

                {/* 3-dots Menu Button */}
                <button
                  title="More options"
                  onClick={() => setMenuOpen((s) => !s)}
                  className={`w-9 h-9 inline-flex items-center justify-center rounded-lg hover:bg-neutral-800 text-neutral-200 text-base font-bold leading-none cursor-pointer transition-colors ${
                    menuOpen ? 'bg-neutral-800 text-white' : ''
                  }`}
                >
                  ⋮
                </button>

                {/* Dropdown Menu */}
                {menuOpen && (
                  <>
                    <div
                      className="fixed inset-0 z-30"
                      onClick={() => setMenuOpen(false)}
                    />
                    <div className="absolute right-0 top-11 w-48 rounded-xl bg-neutral-900 border border-neutral-800 shadow-2xl py-1.5 z-40 text-xs text-neutral-200 space-y-0.5 backdrop-blur-md">
                      <button
                        onClick={() => {
                          setShowInChatSearch((s) => !s);
                          if (showInChatSearch) setInChatSearch('');
                          setMenuOpen(false);
                        }}
                        className="w-full text-left px-3.5 py-2 hover:bg-neutral-800/80 flex items-center gap-2.5 transition-colors cursor-pointer"
                      >
                        <span className="text-sm">🔍</span>
                        <span>{showInChatSearch ? 'Hide search' : 'Search in chat'}</span>
                      </button>

                      <button
                        onClick={() => {
                          setFilterStarred((s) => !s);
                          setMenuOpen(false);
                        }}
                        className="w-full text-left px-3.5 py-2 hover:bg-neutral-800/80 flex items-center gap-2.5 transition-colors cursor-pointer"
                      >
                        <span className="text-sm">⭐</span>
                        <span>{filterStarred ? 'Show all messages' : 'Starred messages'}</span>
                      </button>

                      <button
                        onClick={() => {
                          if (pinnedMsgs.length === 0) {
                            setToast('No pinned messages yet. Click 📌 on any message to pin.');
                          } else {
                            const latestPinned = pinnedMsgs[pinnedMsgs.length - 1];
                            const el = document.getElementById(`msg-${latestPinned.id}`);
                            el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                            setToast(`Jumped to pinned message (${pinnedMsgs.length} pinned)`);
                          }
                          setMenuOpen(false);
                        }}
                        className="w-full text-left px-3.5 py-2 hover:bg-neutral-800/80 flex items-center gap-2.5 transition-colors cursor-pointer"
                      >
                        <span className="text-sm">📌</span>
                        <span>Pinned messages {pinnedMsgs.length > 0 ? `(${pinnedMsgs.length})` : ''}</span>
                      </button>

                      {g && (
                        <button
                          onClick={() => {
                            setShowInfo((s) => !s);
                            setMenuOpen(false);
                          }}
                          className="w-full text-left px-3.5 py-2 hover:bg-neutral-800/80 flex items-center gap-2.5 transition-colors cursor-pointer"
                        >
                          <span className="text-sm">👥</span>
                          <span>Group info</span>
                        </button>
                      )}

                      {c && (
                        <>
                          <div className="h-px bg-neutral-800 my-1" />
                          <button
                            onClick={() => {
                              void chat.setBlock(c.id, !isBlocked);
                              setMenuOpen(false);
                            }}
                            className="w-full text-left px-3.5 py-2 hover:bg-neutral-800/80 flex items-center gap-2.5 transition-colors cursor-pointer"
                          >
                            <span className="text-sm">🚫</span>
                            <span>{isBlocked ? 'Unblock user' : 'Block user'}</span>
                          </button>

                          <button
                            onClick={() => {
                              setModal('report');
                              setMenuOpen(false);
                            }}
                            className="w-full text-left px-3.5 py-2 hover:bg-neutral-800/80 flex items-center gap-2.5 text-red-400 hover:text-red-300 transition-colors cursor-pointer"
                          >
                            <span className="text-sm">🚩</span>
                            <span>Report user</span>
                          </button>
                        </>
                      )}
                    </div>
                  </>
                )}
              </div>
            </header>

            {/* In-Chat Search Bar */}
            {showInChatSearch && (
              <div className="bg-neutral-900/90 border-b border-neutral-800 px-4 py-2 flex items-center gap-2 backdrop-blur-xs">
                <span className="text-neutral-400 text-xs">🔍</span>
                <input
                  className="flex-1 bg-transparent text-xs text-neutral-100 placeholder-neutral-500 outline-none"
                  placeholder="Search messages in this conversation…"
                  value={inChatSearch}
                  onChange={(e) => setInChatSearch(e.target.value)}
                  autoFocus
                />
                {inChatSearch && (
                  <span className="text-[10px] text-neutral-400 font-mono">
                    {displayedThread.length} match{displayedThread.length === 1 ? '' : 'es'}
                  </span>
                )}
                <button
                  onClick={() => { setShowInChatSearch(false); setInChatSearch(''); }}
                  className="text-neutral-400 hover:text-neutral-200 text-xs px-1 cursor-pointer"
                >
                  ✕
                </button>
              </div>
            )}

            {/* Starred Messages View Filter Alert */}
            {filterStarred && (
              <div className="bg-amber-950/40 border-b border-amber-800/60 px-4 py-1.5 flex items-center justify-between text-xs text-amber-200">
                <span>⭐ Viewing starred messages ({displayedThread.length})</span>
                <button
                  onClick={() => setFilterStarred(false)}
                  className="underline hover:text-amber-100 text-[11px] cursor-pointer"
                >
                  Show all
                </button>
              </div>
            )}

            {/* Pinned Message Banner */}
            {pinnedMsgs.length > 0 && !filterStarred && (
              <div className="bg-neutral-900/95 border-b border-neutral-800 px-4 py-1.5 flex items-center justify-between text-xs text-neutral-200 backdrop-blur-xs">
                <div
                  className="flex items-center gap-2 truncate cursor-pointer hover:text-emerald-300"
                  onClick={() => {
                    const latestPinned = pinnedMsgs[pinnedMsgs.length - 1];
                    const el = document.getElementById(`msg-${latestPinned.id}`);
                    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  }}
                >
                  <span className="text-emerald-400 font-bold">📌 Pinned:</span>
                  <span className="truncate max-w-md text-neutral-300">
                    {pinnedMsgs[pinnedMsgs.length - 1].text || (pinnedMsgs[pinnedMsgs.length - 1].media ? '📎 Media' : '📌 Pinned Message')}
                  </span>
                  {pinnedMsgs.length > 1 && (
                    <span className="text-[10px] text-neutral-500 font-mono">+{pinnedMsgs.length - 1} more</span>
                  )}
                </div>
                <button
                  onClick={() => active && void chat.togglePin(active, pinnedMsgs[pinnedMsgs.length - 1].id)}
                  className="text-neutral-400 hover:text-neutral-200 text-xs px-1.5 py-0.5 rounded bg-neutral-800 cursor-pointer"
                  title="Unpin message"
                >
                  Unpin
                </button>
              </div>
            )}

            {c?.keyChanged && (
              <div className="bg-red-950/80 border-b border-red-800 text-red-200 text-sm p-3 flex items-center justify-between gap-3">
                <span>⚠ {contactName(c)}'s safety number changed (new device or possible interception). Verify it before continuing. Sending is blocked.</span>
                <button className="shrink-0 rounded bg-red-800 px-3 py-1 hover:bg-red-700 text-white font-medium cursor-pointer" onClick={() => chat.acceptNewKey(c.id)}>Accept new key</button>
              </div>
            )}

            {showInfo && g && <GroupPanel g={g} me={session.user.id} chat={chat} toast={setToast} />}

            {/* Messages Thread */}
            <div
              className="flex-1 min-h-0 overflow-y-auto p-3 sm:p-4 space-y-3"
              onClick={() => setSelectedMsgId(null)}
            >
              {displayedThread.map((m) => (
                <div key={m.id} id={`msg-${m.id}`} className={`group relative flex ${m.mine ? 'justify-end' : 'justify-start'}`}>
                  {/* Floating Action Menu (hover on desktop, tap message on mobile) */}
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className={`absolute -top-9 sm:-top-4 z-30 ${
                      selectedMsgId === m.id ? 'flex' : 'hidden group-hover:flex'
                    } items-center gap-1.5 px-2.5 py-1 rounded-full bg-neutral-900 border border-neutral-700/90 shadow-2xl text-sm backdrop-blur-md ${
                      m.mine ? 'right-1' : 'left-1'
                    }`}
                  >
                    {/* Edit button on left side for sender's own text messages */}
                    {m.mine && m.text && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingMsgId(m.id);
                            setEditingDraft(m.text);
                            setSelectedMsgId(null);
                          }}
                          className="hover:scale-125 active:scale-95 transition-transform p-1 cursor-pointer text-sm text-neutral-200 hover:text-emerald-300 leading-none"
                          title="Edit message"
                        >
                          ✏️
                        </button>
                        <span className="w-px h-4 bg-neutral-700" />
                      </>
                    )}
                    {['❤️', '👍', '😂', '🔥', '😮', '👏'].map((emoji) => (
                      <button
                        key={emoji}
                        type="button"
                        onClick={() => {
                          if (active) void chat.reactToMsg(active, m.id, emoji);
                          setSelectedMsgId(null);
                        }}
                        className="hover:scale-125 active:scale-95 transition-transform p-0.5 cursor-pointer text-sm leading-none"
                        title={`React with ${emoji}`}
                      >
                        {emoji}
                      </button>
                    ))}
                    <span className="w-px h-4 bg-neutral-700" />
                    <button
                      type="button"
                      onClick={() => {
                        if (active) void chat.togglePin(active, m.id);
                        setSelectedMsgId(null);
                      }}
                      className={`hover:scale-110 active:scale-95 p-1 cursor-pointer text-sm leading-none ${m.pinned ? 'text-emerald-400 font-bold' : 'text-neutral-300 hover:text-white'}`}
                      title={m.pinned ? 'Unpin message' : 'Pin message'}
                    >
                      📌
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        chat.toggleStar(m.id);
                        setSelectedMsgId(null);
                      }}
                      className={`hover:scale-110 active:scale-95 p-1 cursor-pointer text-sm leading-none ${m.starred ? 'text-amber-400 font-bold' : 'text-neutral-300 hover:text-white'}`}
                      title={m.starred ? 'Unstar message' : 'Star message'}
                    >
                      ⭐
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDeleteTargetMsg(m);
                        setSelectedMsgId(null);
                      }}
                      className="hover:scale-110 active:scale-95 p-1 cursor-pointer text-sm leading-none text-neutral-300 hover:text-red-400"
                      title="Delete message"
                    >
                      🗑️
                    </button>
                  </div>

                  <div
                    onClick={(e) => {
                      e.stopPropagation();
                      if (editingMsgId !== m.id) {
                        setSelectedMsgId((prev) => (prev === m.id ? null : m.id));
                      }
                    }}
                    className={`max-w-[82%] rounded-2xl px-3.5 py-2.5 shadow-sm space-y-1.5 relative cursor-pointer transition-all ${
                      selectedMsgId === m.id ? 'ring-2 ring-emerald-400/70' : ''
                    } ${m.failed && !m.mine ? 'bg-red-950 text-red-300' : m.mine ? 'bg-emerald-700 text-white' : 'bg-neutral-800 text-neutral-100'}`}
                  >
                    {/* Pinned Badge */}
                    {m.pinned && (
                      <span className="inline-flex items-center gap-1 text-[10px] bg-black/30 border border-white/10 text-emerald-300 px-1.5 py-0.2 rounded-full font-semibold">
                        📌 Pinned
                      </span>
                    )}
                    {g && !m.mine && <p className="text-xs font-semibold text-emerald-300">{senderName(m.from)}</p>}
                    {m.media && <MediaView m={m} chat={chat} />}
                    {m.poll && <PollCard poll={m.poll} msgId={m.id} convId={m.peerId} myId={session.user.id} onVote={chat.votePoll} />}
                    {m.task && <TaskCard task={m.task} msgId={m.id} convId={m.peerId} onToggle={chat.toggleTask} />}
                    {m.call && <CallCard call={m.call} mine={m.mine} onCallBack={() => void chat.startCall(m.peerId, m.call!.type)} />}
                    {editingMsgId === m.id ? (
                      <div className="space-y-1.5 pt-1">
                        <textarea
                          className="w-full rounded-md bg-black/40 border border-white/20 p-2 text-xs text-white outline-none focus:border-emerald-400"
                          rows={2}
                          value={editingDraft}
                          onChange={(e) => setEditingDraft(e.target.value)}
                          autoFocus
                        />
                        <div className="flex justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setEditingMsgId(null)}
                            className="px-2 py-0.5 rounded text-[11px] bg-black/30 hover:bg-black/50 text-neutral-300 cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (editingDraft.trim() && active) {
                                void chat.editMsg(active, m.id, editingDraft.trim());
                              }
                              setEditingMsgId(null);
                            }}
                            className="px-2.5 py-0.5 rounded text-[11px] bg-emerald-600 hover:bg-emerald-500 text-white font-medium cursor-pointer"
                          >
                            Save
                          </button>
                        </div>
                      </div>
                    ) : (
                      m.text && <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{m.text}</p>
                    )}
                    {m.text && <RichLinkPreview text={m.text} />}

                    {/* Reactions Row */}
                    {m.reactions && Object.keys(m.reactions).length > 0 && (
                      <div className="flex flex-wrap gap-1 pt-1">
                        {Object.entries(m.reactions).map(([emoji, users]) => {
                          const hasMine = users.includes(session.user.id);
                          return (
                            <button
                              key={emoji}
                              type="button"
                              onClick={() => active && void chat.reactToMsg(active, m.id, emoji)}
                              className={`flex items-center gap-1 px-1.5 py-0.5 rounded-full text-xs border transition-all cursor-pointer ${
                                hasMine
                                  ? 'bg-emerald-950/80 border-emerald-500/70 text-emerald-300 font-bold scale-105'
                                  : 'bg-black/30 border-white/10 text-neutral-300 hover:bg-black/50'
                              }`}
                              title={`${users.length} reaction${users.length > 1 ? 's' : ''}`}
                            >
                              <span>{emoji}</span>
                              <span className="text-[10px]">{users.length}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    <div className="flex justify-end gap-2 items-center text-[10px] text-neutral-300 pt-0.5">
                      {m.edited && <span className="text-[9px] opacity-70 italic">(edited)</span>}
                      {m.failed && (
                        <button
                          type="button"
                          onClick={() => active && void chat.deleteMsg(active, m.id, false)}
                          className="text-[10px] text-red-300 underline hover:text-red-200 cursor-pointer"
                        >
                          Dismiss
                        </button>
                      )}
                      {m.starred && <span title="Starred message" className="text-amber-300 font-bold">⭐</span>}
                      {m.expiresAt && <span title="Disappearing message">⏳</span>}
                      <span>{new Date(m.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                      <Ticks m={m} verified={!!c?.verified} />
                    </div>
                  </div>
                </div>
              ))}
              <div ref={bottom} />
            </div>

            {/* Input Bar */}
            {isBlocked ? (
              <div className="p-3 pb-[max(0.75rem,env(safe-area-inset-bottom,0.75rem))] border-t border-neutral-800 text-sm text-neutral-400 flex items-center justify-between bg-neutral-900/40 shrink-0">
                <span>You blocked this user. They cannot message you.</span>
                <button className="rounded bg-neutral-800 px-3 py-1 hover:bg-neutral-700 text-neutral-200" onClick={() => void chat.setBlock(c!.id, false)}>Unblock</button>
              </div>
            ) : recSecs !== null ? (
              <div className="p-3 pb-[max(0.75rem,env(safe-area-inset-bottom,0.75rem))] border-t border-neutral-800 flex items-center gap-3 bg-neutral-900 shrink-0">
                <span className="text-red-400 animate-pulse text-sm font-medium">● Recording voice… {fmtDur(recSecs)}</span>
                <span className="flex-1" />
                <button className="rounded bg-neutral-800 px-3 py-1.5 text-xs text-neutral-300 hover:bg-neutral-700" onClick={() => void stopRec(false)}>Cancel</button>
                <button className="rounded-md bg-emerald-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-emerald-500" onClick={() => void stopRec(true)}>Send Voice</button>
              </div>
            ) : (
              <form onSubmit={submit} className="px-2 py-2 sm:px-3 sm:py-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom,0.75rem))] border-t border-neutral-800 flex gap-1.5 sm:gap-2 items-center bg-neutral-900/95 backdrop-blur-md relative shrink-0">
                {/* Emoji Popover */}
                {showEmojiPicker && (
                  <>
                    <div className="fixed inset-0 z-30" onClick={() => setShowEmojiPicker(false)} />
                    <div className="absolute bottom-16 left-2 sm:left-4 right-2 sm:right-auto sm:w-80 max-h-72 rounded-2xl bg-neutral-900 border border-neutral-800 shadow-2xl p-3 z-40 flex flex-col space-y-2 backdrop-blur-md">
                      {/* Category Header */}
                      <div className="flex gap-1 border-b border-neutral-800 pb-1.5 overflow-x-auto text-[11px] scrollbar-none">
                        {EMOJI_CATEGORIES.map((cat, idx) => (
                          <button
                            key={cat.name}
                            type="button"
                            onClick={() => setSelectedEmojiCat(idx)}
                            className={`px-2 py-1 rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                              selectedEmojiCat === idx
                                ? 'bg-emerald-600 text-white font-medium'
                                : 'text-neutral-400 hover:text-neutral-200 hover:bg-neutral-800'
                            }`}
                          >
                            {cat.name}
                          </button>
                        ))}
                      </div>

                      {/* Emoji Grid */}
                      <div className="flex-1 overflow-y-auto grid grid-cols-7 gap-1 p-1 max-h-52">
                        {EMOJI_CATEGORIES[selectedEmojiCat].emojis.map((emoji) => (
                          <button
                            key={emoji}
                            type="button"
                            onClick={() => {
                              setDraft((prev) => prev + emoji);
                            }}
                            className="w-8 h-8 rounded-lg hover:bg-neutral-800 text-lg flex items-center justify-center transition-transform hover:scale-125 cursor-pointer active:scale-95"
                          >
                            {emoji}
                          </button>
                        ))}
                      </div>
                    </div>
                  </>
                )}

                {/* + Attach / Poll / Checklist Menu Popover */}
                {showAttachMenu && (
                  <>
                    <div className="fixed inset-0 z-30" onClick={() => setShowAttachMenu(false)} />
                    <div className="absolute bottom-16 left-2 sm:left-3 w-52 rounded-2xl bg-neutral-900 border border-neutral-800 shadow-2xl py-1.5 z-40 text-xs text-neutral-200 space-y-0.5 backdrop-blur-md">
                      <button
                        type="button"
                        onClick={() => {
                          setShowAttachMenu(false);
                          fileRef.current?.click();
                        }}
                        className="w-full text-left px-3.5 py-2.5 hover:bg-neutral-800/80 flex items-center gap-2.5 transition-colors cursor-pointer"
                      >
                        <span className="text-base">📎</span>
                        <span className="font-medium">Photo or File</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowAttachMenu(false);
                          setModal('poll');
                        }}
                        className="w-full text-left px-3.5 py-2.5 hover:bg-neutral-800/80 flex items-center gap-2.5 transition-colors cursor-pointer"
                      >
                        <span className="text-base">📊</span>
                        <span className="font-medium">Create Poll</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowAttachMenu(false);
                          setModal('task');
                        }}
                        className="w-full text-left px-3.5 py-2.5 hover:bg-neutral-800/80 flex items-center gap-2.5 transition-colors cursor-pointer"
                      >
                        <span className="text-base">📋</span>
                        <span className="font-medium">Create Checklist</span>
                      </button>
                    </div>
                  </>
                )}

                <input ref={fileRef} type="file" className="hidden" onChange={onFile} />
                <input ref={nativeCamRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={onNativeCameraFile} />
                <button
                  type="button"
                  title="Attach, Poll, or Checklist"
                  disabled={!online || !convReady || chat.uploading}
                  className={`w-10 h-10 inline-flex items-center justify-center rounded-xl text-xl font-bold leading-none disabled:opacity-40 cursor-pointer shrink-0 transition-all ${
                    showAttachMenu ? 'bg-emerald-500/20 text-emerald-400 rotate-45' : 'text-neutral-300 hover:text-white hover:bg-neutral-800'
                  }`}
                  onClick={() => {
                    setShowEmojiPicker(false);
                    setShowAttachMenu((s) => !s);
                  }}
                >
                  +
                </button>
                <button type="button" title="Create Poll" disabled={!online || !convReady} className="hidden sm:inline-flex w-10 h-10 items-center justify-center rounded-xl text-lg leading-none text-neutral-300 hover:text-white hover:bg-neutral-800 disabled:opacity-40 cursor-pointer shrink-0 transition-colors" onClick={() => setModal('poll')}>📊</button>
                <button type="button" title="Create Checklist" disabled={!online || !convReady} className="hidden sm:inline-flex w-10 h-10 items-center justify-center rounded-xl text-lg leading-none text-neutral-300 hover:text-white hover:bg-neutral-800 disabled:opacity-40 cursor-pointer shrink-0 transition-colors" onClick={() => setModal('task')}>📋</button>
                <button
                  type="button"
                  title="Choose emoji"
                  disabled={!online || !convReady}
                  className={`w-10 h-10 inline-flex items-center justify-center rounded-xl text-lg leading-none cursor-pointer shrink-0 transition-all ${showEmojiPicker ? 'bg-emerald-500/20 text-emerald-400 scale-105' : 'text-neutral-300 hover:text-white hover:bg-neutral-800'}`}
                  onClick={() => setShowEmojiPicker((s) => !s)}
                >
                  😀
                </button>
                <input
                  className="flex-1 min-w-0 h-10 rounded-xl bg-neutral-950 border border-neutral-800 px-3 outline-none focus:border-emerald-500 text-sm text-neutral-100 placeholder-neutral-500"
                  placeholder={c?.keyChanged ? 'Blocked until key accepted' : chat.uploading ? 'Encrypting & uploading…' : 'Message…'}
                  value={draft}
                  maxLength={2000}
                  onChange={(e) => { setDraft(e.target.value); if (e.target.value && active) chat.notifyTyping(active); }}
                  disabled={!!c?.keyChanged}
                />
                <button
                  type="button"
                  title="Open camera (HD)"
                  disabled={!online || !convReady || chat.uploading}
                  className="w-10 h-10 inline-flex items-center justify-center rounded-xl bg-neutral-800 text-base leading-none hover:bg-neutral-700 disabled:opacity-40 cursor-pointer text-neutral-200 hover:text-white shrink-0 transition-colors"
                  onClick={openCamera}
                >
                  📷
                </button>
                {canRecord && !draft.trim() ? (
                  <button type="button" title="Record voice message" disabled={!online || !convReady || chat.uploading} className="w-10 h-10 inline-flex items-center justify-center rounded-xl bg-neutral-800 text-base leading-none hover:bg-neutral-700 disabled:opacity-40 cursor-pointer text-neutral-200 hover:text-white shrink-0 transition-colors" onClick={() => void startRec()}>🎤</button>
                ) : (
                  <button disabled={!online || !convReady} className="h-10 inline-flex items-center justify-center rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-40 shadow-sm cursor-pointer shrink-0 transition-colors">Send</button>
                )}
              </form>
            )}
          </>
        )}
      </main>

      {/* Story Viewer Modal */}
      {modal === 'story_view' && activeStoryGroup && activeStoryGroup[storyIndex] && (
        <div className="fixed inset-0 z-50 bg-black/95 flex flex-col justify-between p-4" onClick={() => setModal(null)}>
          <div className="flex items-center gap-3 z-10 text-white" onClick={(e) => e.stopPropagation()}>
            <Avatar name={activeStoryGroup[storyIndex].authorName} />
            <div>
              <p className="font-semibold text-sm">{activeStoryGroup[storyIndex].authorName}</p>
              <p className="text-[11px] text-neutral-400">{new Date(activeStoryGroup[storyIndex].ts).toLocaleTimeString()}</p>
            </div>
            <span className="flex-1" />
            {activeStoryGroup[storyIndex].authorId === session.user.id && (
              <button
                onClick={async () => {
                  await chat.deleteStory(activeStoryGroup[storyIndex].id);
                  setModal(null);
                  setToast('Story deleted');
                }}
                className="px-2.5 py-1 rounded bg-red-600/80 hover:bg-red-500 text-white text-xs font-medium flex items-center gap-1 mr-2"
                title="Delete this story"
              >
                🗑️ Delete
              </button>
            )}
            <button onClick={() => setModal(null)} className="text-neutral-400 hover:text-white text-lg">✕</button>
          </div>

          <div className="flex-1 flex items-center justify-center my-4" onClick={(e) => e.stopPropagation()}>
            <div className="max-w-md w-full text-center space-y-4">
              {activeStoryGroup[storyIndex].media && (
                <div className="max-h-[60vh] flex items-center justify-center overflow-hidden rounded-xl">
                  <MediaView m={{ id: activeStoryGroup[storyIndex].id, peerId: activeStoryGroup[storyIndex].authorId, mine: false, text: '', ts: activeStoryGroup[storyIndex].ts, state: 'delivered', media: activeStoryGroup[storyIndex].media }} chat={chat} />
                </div>
              )}
              {activeStoryGroup[storyIndex].text && (
                <p className="text-xl font-medium text-white bg-neutral-900/80 p-4 rounded-xl backdrop-blur-xs">{activeStoryGroup[storyIndex].text}</p>
              )}
            </div>
          </div>

          <div className="flex justify-between items-center text-xs text-neutral-400 z-10" onClick={(e) => e.stopPropagation()}>
            <button
              disabled={storyIndex <= 0}
              onClick={() => setStoryIndex((i) => Math.max(0, i - 1))}
              className="px-4 py-2 rounded bg-neutral-900 disabled:opacity-30"
            >
              ← Prev
            </button>
            <span>{storyIndex + 1} of {activeStoryGroup.length}</span>
            <button
              disabled={storyIndex >= activeStoryGroup.length - 1}
              onClick={() => setStoryIndex((i) => Math.min(activeStoryGroup.length - 1, i + 1))}
              className="px-4 py-2 rounded bg-neutral-900 disabled:opacity-30"
            >
              Next →
            </button>
          </div>
        </div>
      )}

      {/* Story Creator Modal */}
      {modal === 'story_create' && (
        <Modal title="Create Story (24h Status)" onClose={() => setModal(null)}>
          <textarea
            className={field}
            rows={3}
            placeholder="Share an encrypted update or thought with contacts…"
            value={storyText}
            onChange={(e) => setStoryText(e.target.value)}
          />
          <input ref={storyFileRef} type="file" accept="image/*" className="hidden" onChange={handlePostStory} />
          <div className="flex justify-between items-center pt-2">
            <button
              type="button"
              className="px-3 py-1.5 rounded-md bg-neutral-800 text-xs text-neutral-200 hover:bg-neutral-700 flex items-center gap-1.5"
              onClick={() => storyFileRef.current?.click()}
            >
              🖼 Add Photo
            </button>
            <div className="flex gap-2">
              <button className="rounded px-3 py-1.5 text-xs text-neutral-400 hover:text-neutral-200" onClick={() => setModal(null)}>Cancel</button>
              <button
                disabled={!storyText.trim()}
                className="rounded-md bg-emerald-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-40"
                onClick={() => void handlePostStory({ target: { files: [] } } as never)}
              >
                Post Text Story
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Poll Creator Modal */}
      {modal === 'poll' && (
        <Modal title="Create Poll" onClose={() => setModal(null)}>
          <input className={field} placeholder="Ask a question…" value={pollQ} onChange={(e) => setPollQ(e.target.value)} />
          <div className="space-y-2">
            <label className="text-xs text-neutral-400">Options:</label>
            {pollOpts.map((opt, idx) => (
              <input
                key={idx}
                className={field}
                placeholder={`Option ${idx + 1}`}
                value={opt}
                onChange={(e) => {
                  const arr = [...pollOpts];
                  arr[idx] = e.target.value;
                  setPollOpts(arr);
                }}
              />
            ))}
          </div>
          {pollOpts.length < 5 && (
            <button className="text-xs text-emerald-400 hover:text-emerald-300" onClick={() => setPollOpts([...pollOpts, ''])}>+ Add Option</button>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button className="rounded px-3 py-1.5 text-xs text-neutral-400" onClick={() => setModal(null)}>Cancel</button>
            <button className="rounded-md bg-emerald-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-emerald-500" onClick={handleCreatePoll}>Create Poll</button>
          </div>
        </Modal>
      )}

      {/* Task Creator Modal */}
      {modal === 'task' && (
        <Modal title="Create Shared Checklist" onClose={() => setModal(null)}>
          <input className={field} placeholder="Checklist Title (e.g. Project Goals)" value={taskTitle} onChange={(e) => setTaskTitle(e.target.value)} />
          <div className="space-y-2">
            <label className="text-xs text-neutral-400">Items:</label>
            {taskItems.map((it, idx) => (
              <input
                key={idx}
                className={field}
                placeholder={`Item ${idx + 1}`}
                value={it}
                onChange={(e) => {
                  const arr = [...taskItems];
                  arr[idx] = e.target.value;
                  setTaskItems(arr);
                }}
              />
            ))}
          </div>
          {taskItems.length < 8 && (
            <button className="text-xs text-emerald-400 hover:text-emerald-300" onClick={() => setTaskItems([...taskItems, ''])}>+ Add Item</button>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button className="rounded px-3 py-1.5 text-xs text-neutral-400" onClick={() => setModal(null)}>Cancel</button>
            <button className="rounded-md bg-emerald-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-emerald-500" onClick={handleCreateTask}>Create Checklist</button>
          </div>
        </Modal>
      )}

      {/* Group Creator Modal */}
      {modal === 'group' && (
        <Modal title="New group" onClose={() => setModal(null)}>
          <input className={field} placeholder="Group name" maxLength={60} value={gName} onChange={(e) => setGName(e.target.value)} />
          <textarea className={field} rows={3} placeholder="Exact usernames, separated by spaces or commas" value={gMembers} onChange={(e) => setGMembers(e.target.value)} />
          <p className="text-xs text-neutral-500">Up to {MAX_GROUP} members. Every message is encrypted separately for each member; the server doesn't know the group exists. You'll be the admin.</p>
          <div className="flex justify-end gap-2">
            <button className="rounded bg-neutral-800 px-3 py-1.5 text-sm hover:bg-neutral-700" onClick={() => setModal(null)}>Cancel</button>
            <button
              className="rounded bg-emerald-600 px-3 py-1.5 text-sm hover:bg-emerald-500 text-white font-medium"
              onClick={() => void chat.createGroup(gName, gMembers.split(/[\s,]+/)).then(() => { setModal(null); setGName(''); setGMembers(''); }).catch((e: Error) => setToast(e.message))}
            >
              Create
            </button>
          </div>
        </Modal>
      )}

      {/* Settings & Profile Modal */}
      {modal === 'settings' && (
        <Modal title="Settings & Profile" onClose={() => setModal(null)}>
          <div className="space-y-3">
            <div className="space-y-1">
              <label className="text-xs text-neutral-400">Display Name</label>
              <input className={field} value={nameDraft} maxLength={40} placeholder={`@${session.user.username}`} onChange={(e) => setNameDraft(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs text-neutral-400">About / Tagline</label>
              <input className={field} value={bioDraft} maxLength={140} placeholder="Hey there! I am using Riot." onChange={(e) => setBioDraft(e.target.value)} />
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {['Hey there! I am using Riot.', 'Available', 'Busy', 'At work', 'In a meeting'].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setBioDraft(preset)}
                    className="text-[10px] px-2 py-0.5 rounded-full bg-neutral-800 hover:bg-neutral-700 text-neutral-300 cursor-pointer"
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>
            <button
              type="button"
              className="w-full py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold cursor-pointer shadow-sm"
              onClick={() => void chat.saveProfile(nameDraft, bioDraft).then(() => setToast('Profile & tagline saved ✅')).catch((e: Error) => setToast(e.message))}
            >
              Save Profile
            </button>
          </div>

          <div className="space-y-3 pt-2 border-t border-neutral-800">
            <p className="text-xs font-semibold text-neutral-400 uppercase tracking-wider">Privacy & Notifications</p>
            <Toggle label="Online & Last Seen" hint="Show when you're online, and see when contacts are." on={chat.myPresence} onChange={chat.togglePresence} />
            <Toggle label="Typing indicators" hint="Show when you are typing a message." on={settings.typing} onChange={(v) => void chat.updateSettings({ typing: v })} />
            <Toggle label="Read receipts (Blue ticks)" hint="Show when messages are read in 1:1 chats." on={settings.readReceipts} onChange={(v) => void chat.updateSettings({ readReceipts: v })} />
            <Toggle label="Message notifications & sound" hint="Receive alerts with sound even when Riot is closed." on={settings.notify} onChange={(v) => {
              void chat.updateSettings({ notify: v });
              if (v) void subscribeWebPush().then((r) => setPushState(r.ok ? 'Active ✅' : (r.reason || 'Failed')));
            }} />
            <div className="rounded-xl bg-neutral-950 border border-neutral-800 p-2.5 flex items-center justify-between gap-2 text-xs">
              <span className={pushState.includes('✅') ? 'text-emerald-400 font-semibold' : 'text-amber-400'}>
                Push: {pushState || (notifPerm === 'granted' ? 'Active ✅' : `Tap Enable`)}
              </span>
              <button
                type="button"
                onClick={async () => {
                  if ('Notification' in window && Notification.permission !== 'granted') {
                    const p = await Notification.requestPermission();
                    setNotifPerm(p);
                  }
                  const res = await subscribeWebPush();
                  setPushState(res.ok ? 'Active ✅' : (res.reason || 'Failed'));
                  setToast(res.ok ? 'Notifications & push enabled! 🔔' : `Push: ${res.reason}`);
                }}
                className="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold cursor-pointer"
              >
                🔔 Enable / Sync
              </button>
            </div>
          </div>

          <div className="pt-2 border-t border-neutral-800 space-y-2">
            <p className="text-xs font-semibold text-neutral-400 uppercase tracking-wider">Appearance & Themes</p>
            <div className="grid grid-cols-2 gap-2">
              {[
                { id: 'emerald', label: '🌿 Emerald', desc: 'Standard dark theme' },
                { id: 'oled', label: '🌑 OLED Black', desc: 'Pure #000000 black' },
                { id: 'midnight', label: '🌌 Midnight', desc: 'Deep navy blue' },
                { id: 'cyberpunk', label: '🔮 Cyberpunk', desc: 'Neon violet tint' },
              ].map((th) => (
                <button
                  key={th.id}
                  type="button"
                  onClick={() => void chat.updateSettings({ theme: th.id as Settings['theme'] })}
                  className={`p-2 rounded-lg border text-left text-xs transition-all cursor-pointer ${
                    settings.theme === th.id
                      ? 'border-emerald-500 bg-emerald-950/40 text-emerald-200 font-semibold ring-1 ring-emerald-500/50'
                      : 'border-neutral-800 bg-neutral-900/60 text-neutral-300 hover:border-neutral-700'
                  }`}
                >
                  <p className="font-medium">{th.label}</p>
                  <p className="text-[10px] text-neutral-500 font-normal">{th.desc}</p>
                </button>
              ))}
            </div>
          </div>

          <div className="pt-3 border-t border-neutral-800 flex justify-between items-center">
            <span className="text-[11px] text-neutral-500">Logged in as @{session.user.username}</span>
            <button className="px-3.5 py-1.5 rounded-lg bg-red-600/20 hover:bg-red-600/30 border border-red-500/30 text-xs font-semibold text-red-400 cursor-pointer" onClick={onLogout}>Log out</button>
          </div>
        </Modal>
      )}

      {/* WhatsApp-style Opposite User Profile Modal */}
      {modal === 'contact_profile' && c && (() => {
        const sharedMedia = thread.filter((m) => m.media);
        const sharedLinks = thread
          .filter((m) => m.text && URL_REGEX.test(m.text))
          .flatMap((m) => m.text.match(URL_REGEX) || []);
        return (
          <Modal title="Contact Info" onClose={() => setModal(null)}>
            {/* Profile Hero */}
            <div className="flex flex-col items-center text-center space-y-2 pb-2">
              <div className="w-20 h-20 rounded-full bg-gradient-to-tr from-emerald-600/40 to-teal-500/30 border-2 border-emerald-500/50 grid place-items-center text-3xl font-bold uppercase text-white shadow-xl">
                {contactName(c).replace('@', '').charAt(0)}
              </div>
              <div>
                <h3 className="text-lg font-bold text-white">{contactName(c)}</h3>
                <p className="text-xs text-neutral-400">@{c.username}</p>
                <p className="text-xs mt-1">
                  {presence[c.id] ? (
                    <span className="text-emerald-400 font-medium">● online</span>
                  ) : (
                    <span className="text-neutral-500">{formatLastSeen(lastSeen[c.id])}</span>
                  )}
                </p>
              </div>
            </div>

            {/* Quick Action Buttons */}
            <div className="grid grid-cols-4 gap-2 py-2 border-y border-neutral-800">
              <button
                type="button"
                onClick={() => { setModal(null); void chat.startCall(c.id, 'audio'); }}
                className="flex flex-col items-center gap-1 py-2 rounded-xl bg-neutral-950 hover:bg-neutral-800 text-xs text-neutral-200 cursor-pointer"
              >
                <span className="text-lg">📞</span>
                <span>Audio</span>
              </button>
              <button
                type="button"
                onClick={() => { setModal(null); void chat.startCall(c.id, 'video'); }}
                className="flex flex-col items-center gap-1 py-2 rounded-xl bg-neutral-950 hover:bg-neutral-800 text-xs text-neutral-200 cursor-pointer"
              >
                <span className="text-lg">📹</span>
                <span>Video</span>
              </button>
              <button
                type="button"
                onClick={() => { setModal(null); setShowInChatSearch(true); }}
                className="flex flex-col items-center gap-1 py-2 rounded-xl bg-neutral-950 hover:bg-neutral-800 text-xs text-neutral-200 cursor-pointer"
              >
                <span className="text-lg">🔍</span>
                <span>Search</span>
              </button>
              <button
                type="button"
                onClick={() => { void chat.setBlock(c.id, !isBlocked); setModal(null); }}
                className="flex flex-col items-center gap-1 py-2 rounded-xl bg-neutral-950 hover:bg-neutral-800 text-xs text-red-400 cursor-pointer"
              >
                <span className="text-lg">🚫</span>
                <span>{isBlocked ? 'Unblock' : 'Block'}</span>
              </button>
            </div>

            {/* About / Tagline */}
            <div className="rounded-xl bg-neutral-950 border border-neutral-800 p-3 space-y-1">
              <p className="text-[11px] font-semibold text-neutral-400 uppercase tracking-wider">About</p>
              <p className="text-sm text-neutral-100">{c.bio || 'Hey there! I am using Riot.'}</p>
            </div>

            {/* Shared Media, Docs & Links */}
            <div className="rounded-xl bg-neutral-950 border border-neutral-800 p-3 space-y-2">
              <div className="flex justify-between items-center">
                <p className="text-[11px] font-semibold text-neutral-400 uppercase tracking-wider">Media, Links & Docs</p>
                <span className="text-[11px] text-emerald-400 font-semibold">{sharedMedia.length + sharedLinks.length}</span>
              </div>
              {sharedMedia.length === 0 && sharedLinks.length === 0 ? (
                <p className="text-xs text-neutral-500">No photos, files, or links shared yet.</p>
              ) : (
                <div className="space-y-2 max-h-40 overflow-y-auto">
                  {sharedMedia.slice(-6).reverse().map((m) => (
                    <div key={m.id} className="flex items-center gap-2 text-xs text-neutral-200 bg-neutral-900 rounded-lg px-2.5 py-1.5">
                      <span>{m.media?.kind === 'image' ? '🖼️' : m.media?.kind === 'audio' ? '🎤' : '📎'}</span>
                      <span className="truncate flex-1">{m.media?.name || 'Media'}</span>
                      <span className="text-[10px] text-neutral-500 shrink-0">{new Date(m.ts).toLocaleDateString()}</span>
                    </div>
                  ))}
                  {sharedLinks.slice(-4).reverse().map((url, idx) => (
                    <a
                      key={idx}
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-2 text-xs text-emerald-400 hover:underline bg-neutral-900 rounded-lg px-2.5 py-1.5 truncate"
                    >
                      <span>🔗</span>
                      <span className="truncate">{url}</span>
                    </a>
                  ))}
                </div>
              )}
            </div>

            {/* Disappearing Messages & E2EE Verification */}
            <div className="rounded-xl bg-neutral-950 border border-neutral-800 p-3 space-y-3">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-neutral-300 font-medium">⏳ Disappearing messages</span>
                <select
                  className="rounded-lg bg-neutral-900 border border-neutral-700 px-2 py-1 text-xs text-neutral-100 outline-none"
                  value={c.ttl}
                  onChange={(e) => chat.setTtl(c.id, Number(e.target.value))}
                >
                  <option value={0}>Off</option>
                  <option value={60}>1 minute</option>
                  <option value={3600}>1 hour</option>
                  <option value={86400}>24 hours</option>
                  <option value={604800}>7 days</option>
                </select>
              </div>
              <div className="flex items-center justify-between gap-2 text-xs pt-2 border-t border-neutral-800">
                <span className="text-neutral-300">🔒 End-to-End Encrypted</span>
                <button
                  type="button"
                  onClick={() => chat.setVerified(c.id, !c.verified)}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer ${
                    c.verified ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40' : 'bg-neutral-800 text-neutral-300 hover:bg-neutral-700'
                  }`}
                >
                  {c.verified ? '✅ Verified' : 'Mark Verified'}
                </button>
              </div>
            </div>
          </Modal>
        );
      })()}

      {/* Report Modal */}
      {modal === 'report' && c && (
        <Modal title={`Report ${contactName(c)}`} onClose={() => setModal(null)}>
          <select className={field} value={reason} onChange={(e) => setReason(e.target.value)}>
            <option value="spam">Spam</option>
            <option value="harassment">Harassment</option>
            <option value="impersonation">Impersonation</option>
            <option value="other">Other</option>
          </select>
          <textarea className={field} rows={3} maxLength={500} placeholder="What happened? (optional)" value={details} onChange={(e) => setDetails(e.target.value)} />
          <label className="flex items-start gap-2 text-sm cursor-pointer select-none">
            <input type="checkbox" className="mt-1 accent-emerald-500 rounded" checked={attach} onChange={(e) => setAttach(e.target.checked)} />
            <span>
              Include the last 5 messages
              <span className="block text-xs text-amber-300">They will be sent to server operators in readable form for review.</span>
            </span>
          </label>
          <div className="flex justify-end gap-2">
            <button className="rounded bg-neutral-800 px-3 py-1.5 text-sm hover:bg-neutral-700 text-neutral-300" onClick={() => setModal(null)}>Cancel</button>
            <button className="rounded bg-red-700 px-3 py-1.5 text-sm hover:bg-red-600 text-white font-medium" onClick={() => void submitReport()}>Send report</button>
          </div>
        </Modal>
      )}

      {/* Live Camera Viewfinder Modal */}
      {cameraModalOpen && (
        <LiveCameraModal
          onCapture={(blob) => {
            if (active) {
              void chat.sendMedia(active, blob, { name: `photo-${Date.now()}.jpg`, mime: 'image/jpeg', kind: 'image' });
            }
          }}
          onClose={() => setCameraModalOpen(false)}
        />
      )}

      {/* Delete Confirmation Modal */}
      {deleteTargetMsg && (
        <Modal title="Delete message?" onClose={() => setDeleteTargetMsg(null)}>
          <p className="text-xs text-neutral-300">
            Choose how you want to delete this message:
          </p>
          <div className="flex flex-col gap-2 pt-2">
            {deleteTargetMsg.mine && (
              <button
                type="button"
                onClick={() => {
                  if (active) void chat.deleteMsg(active, deleteTargetMsg.id, true);
                  setDeleteTargetMsg(null);
                }}
                className="w-full py-2.5 px-3 rounded-lg bg-red-600/90 hover:bg-red-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer shadow transition-colors"
              >
                🗑️ Delete for everyone
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                if (active) void chat.deleteMsg(active, deleteTargetMsg.id, false);
                setDeleteTargetMsg(null);
              }}
              className="w-full py-2 px-3 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-xs font-medium cursor-pointer transition-colors"
            >
              Delete for me
            </button>
            <button
              type="button"
              onClick={() => setDeleteTargetMsg(null)}
              className="w-full py-1 text-xs text-neutral-400 hover:text-neutral-200 cursor-pointer text-center"
            >
              Cancel
            </button>
          </div>
        </Modal>
      )}

      {toast && <div className="fixed bottom-4 left-1/2 -translate-x-1/2 rounded-full bg-neutral-800 border border-neutral-700 px-4 py-2 text-xs font-medium text-white shadow-2xl z-50">{toast}</div>}
    </div>
  );
}
