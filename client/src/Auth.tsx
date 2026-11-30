import { useState, useMemo } from 'react';
import type { Session } from './types';
import { login, register, setProfile } from './api';

export default function Auth({ onSession }: { onSession: (s: Session, note?: string) => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const isSecure = typeof window !== 'undefined' ? (window.isSecureContext && !!window.crypto?.subtle) : true;

  // Password strength calculation
  const pwdStrength = useMemo(() => {
    if (!password) return { score: 0, label: '', color: 'bg-neutral-800' };
    let score = 0;
    if (password.length >= 8) score++;
    if (password.length >= 12) score++;
    if (/[0-9]/.test(password)) score++;
    if (/[^A-Za-z0-9]/.test(password)) score++;

    if (score <= 1) return { score: 1, label: 'Weak', color: 'bg-red-500' };
    if (score === 2) return { score: 2, label: 'Fair', color: 'bg-amber-500' };
    if (score === 3) return { score: 3, label: 'Strong', color: 'bg-emerald-500' };
    return { score: 4, label: 'Bulletproof', color: 'bg-teal-400' };
  }, [password]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (typeof window !== 'undefined' && !window.crypto?.subtle) {
      if (location.protocol === 'http:') {
        window.location.href = window.location.href.replace('http:', 'https:').replace(':5173', ':5174');
        return;
      }
      setError('Encryption is restricted on insecure connections. Please access via HTTPS.');
      return;
    }

    setBusy(true);
    try {
      const u = username.trim().toLowerCase();
      if (mode === 'register') {
        const session = await register(u, password);
        if (displayName.trim()) {
          try {
            await setProfile(displayName.trim());
            session.user.displayName = displayName.trim();
          } catch {
            // non-fatal
          }
        }
        onSession(session);
      } else {
        const r = await login(u, password);
        onSession(r.session);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="h-[100dvh] w-full overflow-y-auto bg-radial-[at_50%_0%] from-neutral-900 via-neutral-950 to-black relative select-none">
      {/* Background glowing ambient orbs */}
      <div className="fixed -top-32 left-1/2 -translate-x-1/2 w-96 h-96 bg-emerald-500/10 rounded-full blur-3xl pointer-events-none" />
      <div className="fixed -bottom-32 left-1/4 w-80 h-80 bg-teal-500/5 rounded-full blur-3xl pointer-events-none" />

      <div className="min-h-full flex items-center justify-center p-4 sm:p-6 pt-[max(1.5rem,env(safe-area-inset-top,1.5rem))] pb-[max(2rem,env(safe-area-inset-bottom,2rem))]">
      <div className="w-full max-w-md relative z-10">
        {/* Header / Brand */}
        <div className="text-center mb-6 space-y-2">
          <div className="inline-flex items-center justify-center w-20 h-20 rounded-2xl bg-gradient-to-tr from-emerald-600/30 to-teal-400/20 border border-emerald-500/30 shadow-xl shadow-emerald-950/60 mb-2 p-2">
            <img src="/logo.svg" alt="Riot Logo" className="w-full h-full object-contain" />
          </div>
          <h1 className="text-3xl font-extrabold tracking-tight text-white flex items-center justify-center gap-2">
            Riot
            <span className="text-[10px] font-semibold tracking-wider uppercase px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
              E2EE
            </span>
          </h1>
          <p className="text-xs text-neutral-400 max-w-xs mx-auto">
            Zero-knowledge encrypted messaging. Your keys and messages never leave your device unencrypted.
          </p>
        </div>

        {/* Insecure Connection Warning */}
        {!isSecure && (
          <div className="mb-4 rounded-xl bg-amber-950/60 border border-amber-800/80 p-3.5 text-xs text-amber-200 space-y-2 backdrop-blur-md">
            <p className="font-semibold flex items-center gap-1.5">
              ⚠️ Insecure Connection Detected
            </p>
            <p className="text-[11px] leading-relaxed opacity-90">
              Mobile browsers require HTTPS for native cryptographic encryption. Tap below to switch to HTTPS:
            </p>
            <button
              type="button"
              onClick={() => {
                window.location.href = window.location.href.replace('http:', 'https:').replace(':5173', ':5174');
              }}
              className="w-full rounded-lg bg-amber-500 hover:bg-amber-400 text-black font-semibold py-2 transition-all cursor-pointer shadow-md"
            >
              Switch to HTTPS (Secure)
            </button>
          </div>
        )}

        {/* Main Card */}
        <div className="bg-neutral-900/60 backdrop-blur-xl border border-white/10 rounded-2xl p-6 sm:p-7 shadow-2xl space-y-5">
          {/* Mode Switcher Tabs */}
          <div className="grid grid-cols-2 p-1 rounded-xl bg-neutral-950/80 border border-white/5 text-xs font-semibold">
            <button
              type="button"
              onClick={() => { setMode('login'); setError(''); }}
              className={`py-2 rounded-lg transition-all cursor-pointer ${
                mode === 'login'
                  ? 'bg-emerald-500 text-black shadow-md font-bold'
                  : 'text-neutral-400 hover:text-white'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => { setMode('register'); setError(''); }}
              className={`py-2 rounded-lg transition-all cursor-pointer ${
                mode === 'register'
                  ? 'bg-emerald-500 text-black shadow-md font-bold'
                  : 'text-neutral-400 hover:text-white'
              }`}
            >
              Create Account
            </button>
          </div>

          <form onSubmit={submit} className="space-y-4">
            {/* Display Name (Only in Register mode) */}
            {mode === 'register' && (
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-neutral-300">
                  Display Name <span className="text-neutral-500 font-normal">(Optional)</span>
                </label>
                <div className="relative">
                  <span className="absolute inset-y-0 left-0 flex items-center pl-3 text-neutral-500 text-sm">
                    👤
                  </span>
                  <input
                    type="text"
                    className="w-full rounded-xl bg-neutral-950/80 border border-neutral-800 pl-9 pr-3 py-2.5 text-sm text-white placeholder-neutral-500 outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 transition-all"
                    placeholder="Your Name (e.g. Alex Doe)"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    maxLength={50}
                  />
                </div>
              </div>
            )}

            {/* Username Input */}
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-neutral-300">Username</label>
              <div className="relative">
                <span className="absolute inset-y-0 left-0 flex items-center pl-3 text-neutral-500 font-mono text-sm">
                  @
                </span>
                <input
                  type="text"
                  className="w-full rounded-xl bg-neutral-950/80 border border-neutral-800 pl-8 pr-3 py-2.5 text-sm text-white placeholder-neutral-500 outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 transition-all font-mono"
                  placeholder="username (a-z, 0-9, _)"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  autoComplete="username"
                  required
                  pattern="[A-Za-z0-9_]{3,32}"
                  title="3-32 characters, letters, numbers, and underscores only"
                />
              </div>
            </div>

            {/* Password Input */}
            <div className="space-y-1.5">
              <div className="flex justify-between items-center">
                <label className="block text-xs font-medium text-neutral-300">Password</label>
                {mode === 'register' && pwdStrength.label && (
                  <span className={`text-[10px] font-semibold ${
                    pwdStrength.score >= 3 ? 'text-emerald-400' : pwdStrength.score === 2 ? 'text-amber-400' : 'text-red-400'
                  }`}>
                    {pwdStrength.label}
                  </span>
                )}
              </div>
              <div className="relative">
                <span className="absolute inset-y-0 left-0 flex items-center pl-3 text-neutral-500 text-sm">
                  🔑
                </span>
                <input
                  type={showPassword ? 'text' : 'password'}
                  className="w-full rounded-xl bg-neutral-950/80 border border-neutral-800 pl-9 pr-10 py-2.5 text-sm text-white placeholder-neutral-500 outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 transition-all"
                  placeholder={mode === 'register' ? 'Min 10 characters' : 'Enter your password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  required
                  minLength={mode === 'register' ? 10 : 1}
                  maxLength={128}
                />
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => setShowPassword((p) => !p)}
                  className="absolute inset-y-0 right-0 flex items-center pr-3 text-neutral-400 hover:text-neutral-200 transition-colors cursor-pointer"
                  title={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? (
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l18 18" />
                    </svg>
                  ) : (
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                    </svg>
                  )}
                </button>
              </div>

              {/* Password Strength Meter (Register mode) */}
              {mode === 'register' && password.length > 0 && (
                <div className="space-y-1 pt-1">
                  <div className="grid grid-cols-4 gap-1.5 h-1">
                    {[1, 2, 3, 4].map((i) => (
                      <div
                        key={i}
                        className={`rounded-full transition-all duration-300 ${
                          i <= pwdStrength.score ? pwdStrength.color : 'bg-neutral-800'
                        }`}
                      />
                    ))}
                  </div>
                  <p className="text-[10px] text-neutral-400">
                    Use 10+ characters with numbers and symbols for highest security.
                  </p>
                </div>
              )}
            </div>

            {/* Error Message Alert */}
            {error && (
              <div className="rounded-xl bg-red-950/50 border border-red-500/40 p-3 text-xs text-red-200 flex items-start gap-2">
                <span className="text-red-400">⚠️</span>
                <span>{error}</span>
              </div>
            )}

            {/* Submit Button */}
            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-xl bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 text-black font-bold py-2.5 text-sm shadow-lg shadow-emerald-950/60 transition-all duration-200 active:scale-[0.99] disabled:opacity-50 cursor-pointer flex items-center justify-center gap-2"
            >
              {busy ? (
                <>
                  <svg className="animate-spin h-4 w-4 text-black" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
                  </svg>
                  <span>Securing & Authenticating…</span>
                </>
              ) : (
                <span>{mode === 'login' ? 'Sign In' : 'Create Encrypted Account'}</span>
              )}
            </button>
          </form>

          {/* Quick Switch Footer */}
          <div className="pt-2 text-center space-y-2">
            <button
              type="button"
              onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setError(''); }}
              className="text-xs text-neutral-400 hover:text-emerald-400 transition-colors cursor-pointer"
            >
              {mode === 'login' ? (
                <>Don't have an account yet? <span className="text-emerald-400 font-semibold underline underline-offset-2">Create one</span></>
              ) : (
                <>Already have an account? <span className="text-emerald-400 font-semibold underline underline-offset-2">Sign in</span></>
              )}
            </button>

          </div>
        </div>

        {/* Security & Privacy Badges Footer */}
        <div className="mt-6 flex flex-wrap justify-center items-center gap-3 sm:gap-6 text-[11px] text-neutral-400">
          <div className="flex items-center gap-1.5">
            <span className="text-emerald-400">🛡️</span>
            <span>Zero-Knowledge E2EE</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-teal-400">⚡</span>
            <span>Multi-Device Sync</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-emerald-400">🔒</span>
            <span>No Phone # Needed</span>
          </div>
        </div>
      </div>
      </div>
    </div>
  );
}
