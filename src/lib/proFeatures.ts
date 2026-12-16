/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Shared constants/helpers for the Minimal Clock Pro customization features
// (clock/timer/stopwatch themes, countdown ending animations, countdown
// background photos). These preferences are cosmetic and kept local-only
// (plain localStorage, like the existing font/theme settings elsewhere in
// the app) rather than synced to Supabase.
export type ClockThemeId = 'default' | 'sunset' | 'ocean' | 'forest' | 'berry' | 'mono';

export const CLOCK_THEMES: { id: ClockThemeId; label: string; color: string | null }[] = [
  { id: 'default', label: 'Default', color: null },
  { id: 'sunset', label: 'Sunset', color: '#f97316' },
  { id: 'ocean', label: 'Ocean', color: '#0ea5e9' },
  { id: 'forest', label: 'Forest', color: '#22c55e' },
  { id: 'berry', label: 'Berry', color: '#d946ef' },
  { id: 'mono', label: 'Graphite', color: '#71717a' },
];

export type CountdownAnimationId = 'confetti' | 'fireworks' | 'pulse' | 'none';

export const COUNTDOWN_ANIMATIONS: { id: CountdownAnimationId; label: string }[] = [
  { id: 'confetti', label: 'Confetti (default)' },
  { id: 'fireworks', label: 'Fireworks' },
  { id: 'pulse', label: 'Pulse' },
  { id: 'none', label: 'None' },
];

const MAX_PHOTO_WIDTH = 800;
const PHOTO_JPEG_QUALITY = 0.7;

// Resizes/compresses an image file client-side before it's stored as a data
// URL in localStorage, so a countdown's background photo doesn't blow past
// localStorage's per-origin size limit.
export function resizeImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => {
      const img = new window.Image();
      img.onerror = () => reject(new Error('Could not read that image.'));
      img.onload = () => {
        const scale = Math.min(1, MAX_PHOTO_WIDTH / img.width);
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const canvasCtx = canvas.getContext('2d');
        if (!canvasCtx) {
          reject(new Error('Canvas not supported'));
          return;
        }
        canvasCtx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', PHOTO_JPEG_QUALITY));
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  });
}
