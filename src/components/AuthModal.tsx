import { useState } from 'react';
import { motion } from 'motion/react';
import { X } from 'lucide-react';
import { startAuthgearLogin } from '../lib/authgear';

// Sign-in/sign-up itself now happens on Authgear's own hosted page (it
// already offers password, magic link, and Google — whatever's configured
// in the Authgear portal), reached via a redirect. This modal is just the
// entry point into that redirect; the actual form fields used to live
// here when this talked to Supabase Auth directly.
export default function AuthModal({ isDarkMode, onClose }: { isDarkMode: boolean; onClose: () => void }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const continueToSignIn = async () => {
    setLoading(true);
    setError(null);
    try {
      await startAuthgearLogin();
      // Browser is redirected to Authgear; nothing else to do here.
    } catch {
      setError('Could not start sign-in. Please try again.');
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
      <motion.div
        initial={{ scale: 0.9, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        exit={{ scale: 0.9, opacity: 0 }}
        className={`max-w-sm w-full p-8 rounded-3xl shadow-2xl relative text-center ${isDarkMode ? 'bg-zinc-900 text-zinc-50' : 'bg-white text-zinc-900'}`}
      >
        <button onClick={onClose} className="absolute top-4 right-4 opacity-50 hover:opacity-100 cursor-pointer" title="Close">
          <X size={20} />
        </button>

        <h2 className="text-xs font-mono uppercase tracking-widest opacity-40 mb-6">Sign In</h2>
        <p className="text-sm opacity-70 mb-8">
          Sign in to sync your countdowns and Pro status across devices.
        </p>

        {error && <p className="text-xs text-red-500 mb-4">{error}</p>}

        <button
          disabled={loading}
          onClick={continueToSignIn}
          className="w-full py-3 rounded-xl bg-zinc-900 text-zinc-50 dark:bg-zinc-50 dark:text-zinc-900 font-medium hover:scale-[1.02] active:scale-[0.98] transition-transform disabled:opacity-40 disabled:hover:scale-100 cursor-pointer"
        >
          {loading ? 'Redirecting…' : 'Continue'}
        </button>
      </motion.div>
    </div>
  );
}
