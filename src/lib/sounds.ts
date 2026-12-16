/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Tiny Web Audio tone synthesizer used for the hourly-notifier and
// countdown-ending sounds. Synthesizing tones avoids shipping/licensing any
// audio asset files for a handful of short beeps.
export type SoundId = 'chime' | 'bell' | 'ding' | 'pop' | 'none';

export const SOUND_OPTIONS: { id: SoundId; label: string }[] = [
  { id: 'chime', label: 'Chime' },
  { id: 'bell', label: 'Bell' },
  { id: 'ding', label: 'Ding' },
  { id: 'pop', label: 'Pop' },
  { id: 'none', label: 'Silent' },
];

let ctx: AudioContext | null = null;
function getContext(): AudioContext {
  if (!ctx) {
    const AudioCtor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    ctx = new AudioCtor();
  }
  return ctx;
}

function tone(freq: number, start: number, duration: number, type: OscillatorType = 'sine', gainPeak = 0.2) {
  const audioCtx = getContext();
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.type = type;
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0, audioCtx.currentTime + start);
  gain.gain.linearRampToValueAtTime(gainPeak, audioCtx.currentTime + start + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + start + duration);
  osc.connect(gain);
  gain.connect(audioCtx.destination);
  osc.start(audioCtx.currentTime + start);
  osc.stop(audioCtx.currentTime + start + duration + 0.05);
}

export function playSound(id: string | undefined) {
  if (!id || id === 'none') return;
  try {
    switch (id) {
      case 'chime':
        tone(880, 0, 0.3);
        tone(1174.66, 0.12, 0.35);
        break;
      case 'bell':
        tone(523.25, 0, 0.6, 'triangle', 0.25);
        tone(1046.5, 0.05, 0.5, 'triangle', 0.12);
        break;
      case 'ding':
        tone(1318.51, 0, 0.25, 'sine', 0.25);
        break;
      case 'pop':
        tone(220, 0, 0.12, 'square', 0.15);
        break;
      default:
        tone(880, 0, 0.3);
    }
  } catch {
    // Playback can fail (autoplay restrictions, unsupported browser) — never block the feature it's attached to.
  }
}
