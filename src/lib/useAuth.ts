import { useEffect, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import { supabase } from './supabaseClient';
import { ensureAuthgearConfigured } from './authgear';

export function useAuth() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // Authgear is what the user actually signs in with now; the Supabase
    // session underneath (established by /auth-redirect via
    // authgear-exchange) is what the rest of the app — subscriptions,
    // countdowns, every existing Edge Function — still reads. `user` here
    // stays a Supabase User exactly as before so nothing downstream needs
    // to change.
    ensureAuthgearConfigured();

    supabase.auth.getSession().then(({ data }) => {
      setUser(data.session?.user ?? null);
      setLoading(false);
    });

    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null);
    });

    return () => sub.subscription.unsubscribe();
  }, []);

  return { user, loading };
}
