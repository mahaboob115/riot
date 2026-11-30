import { useCallback, useEffect, useState } from 'react';
import type { Session } from './types';
import { logout, restore } from './api';
import Auth from './Auth';
import Chat from './Chat';

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [note, setNote] = useState<string | undefined>();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    void restore().then((s) => {
      setSession(s);
      setReady(true);
    });
  }, []);

  const onLogout = useCallback(() => {
    void logout();
    setSession(null);
  }, []);

  if (!ready) return null;
  if (!session) return <Auth onSession={(s, n) => { setSession(s); setNote(n); }} />;
  return <Chat session={session} note={note} onLogout={onLogout} />;
}
