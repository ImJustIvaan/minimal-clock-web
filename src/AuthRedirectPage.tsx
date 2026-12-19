import { useEffect, useRef, useState } from 'react';
import { authgear, ensureAuthgearConfigured } from './lib/authgear';
import { supabase } from './lib/supabaseClient';

// Landed on after Authgear's hosted login page sends the browser back here
// (redirectURI set in lib/authgear.ts). Finishes the OAuth exchange with
// Authgear, then trades that for a real Supabase session via the
// authgear-exchange Edge Function, so the rest of the app (which only
// knows about Supabase sessions) just works.
export default function AuthRedirectPage() {
  const [error, setError] = useState<string | null>(null);
  // StrictMode double-invokes effects; the auth code is single-use, so a
  // second finishAuthentication() call would fail with invalid_grant.
  const ranRef = useRef(false);

  useEffect(() => {
    if (ranRef.current) return;
    ranRef.current = true;

    (async () => {
      try {
        await ensureAuthgearConfigured();
        await authgear.finishAuthentication();

        const accessToken = authgear.accessToken;
        if (!accessToken) throw new Error('No Authgear access token after login');

        const { data, error: fnError } = await supabase.functions.invoke('authgear-exchange', {
          body: { authgearAccessToken: accessToken },
        });
        if (fnError || !data?.email || !data?.hashedToken) {
          throw fnError || new Error('No session data returned');
        }

        const { error: otpError } = await supabase.auth.verifyOtp({
          email: data.email,
          token: data.hashedToken,
          type: 'magiclink',
        });
        if (otpError) throw otpError;

        window.location.replace('/');
      } catch (e) {
        console.error('Auth redirect failed', e);
        setError('Sign-in failed. Please try again.');
      }
    })();
  }, []);

  return (
    <div className="min-h-screen w-full flex items-center justify-center bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-50">
      {error ? (
        <div className="text-center px-6">
          <p className="mb-4 text-sm opacity-70">{error}</p>
          <a href="/" className="text-sm underline">Back to Minimal Clock</a>
        </div>
      ) : (
        <p className="text-sm opacity-50">Signing you in…</p>
      )}
    </div>
  );
}
