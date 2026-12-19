import authgear from '@authgear/web';

// Set these in the environment (.env / Vercel/host env vars):
//   VITE_AUTHGEAR_CLIENT_ID
//   VITE_AUTHGEAR_ENDPOINT     e.g. https://minimal.authgear.cloud or https://auth.gominimal.app
const CLIENT_ID = import.meta.env.VITE_AUTHGEAR_CLIENT_ID as string;
const ENDPOINT = import.meta.env.VITE_AUTHGEAR_ENDPOINT as string;
export const AUTHGEAR_REDIRECT_URL = `${window.location.origin}/auth-redirect`;

let configured: Promise<void> | null = null;

// Authgear's SDK needs a one-time async configure() before any other call.
// Every entry point (useAuth's init, the sign-in button, the redirect
// handler) awaits this same promise so it only runs once.
export function ensureAuthgearConfigured(): Promise<void> {
  if (!configured) {
    configured = authgear.configure({
      clientID: CLIENT_ID,
      endpoint: ENDPOINT,
      sessionType: 'refreshToken',
    });
  }
  return configured;
}

export async function startAuthgearLogin() {
  await ensureAuthgearConfigured();
  await authgear.startAuthentication({
    redirectURI: AUTHGEAR_REDIRECT_URL,
    // Authgear's own hosted page offers every configured login method
    // (password, Google, etc.) — no need to build that UI ourselves.
    prompt: 'login',
  });
}

export { authgear };
