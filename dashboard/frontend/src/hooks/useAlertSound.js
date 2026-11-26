import { useCallback, useEffect, useRef, useState } from 'react';

const SOUND_STORAGE_KEY = 'parkai_gate_alert_sound';

function readStoredSoundPreference() {
  try {
    const raw = window.localStorage.getItem(SOUND_STORAGE_KEY);
    if (raw === null) return true;
    return raw === 'true';
  } catch {
    return true;
  }
}

function writeStoredSoundPreference(enabled) {
  try {
    window.localStorage.setItem(SOUND_STORAGE_KEY, String(enabled));
  } catch {
    // Ignore storage quota or private mode restrictions
  }
}

export function useAlertSound() {
  const [soundEnabled, setSoundEnabled] = useState(readStoredSoundPreference);
  const audioContextRef = useRef(null);

  const ensureAudioContext = useCallback(() => {
    if (typeof window === 'undefined') return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;

    if (!audioContextRef.current) {
      audioContextRef.current = new AudioCtx();
    }
    return audioContextRef.current;
  }, []);

  const scheduleTones = useCallback((ctx) => {
    const now = ctx.currentTime;
    const tones = [
      { freq: 880, start: 0, duration: 0.11 },
      { freq: 660, start: 0.14, duration: 0.14 },
    ];

    for (const tone of tones) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(tone.freq, now + tone.start);

      gain.gain.setValueAtTime(0.0001, now + tone.start);
      gain.gain.exponentialRampToValueAtTime(0.11, now + tone.start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + tone.start + tone.duration);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + tone.start);
      osc.stop(now + tone.start + tone.duration + 0.02);
    }
  }, []);

  const playAlertBeep = useCallback(() => {
    if (!soundEnabled) return;
    try {
      const ctx = ensureAudioContext();
      if (!ctx) return;

      if (ctx.state === 'suspended') {
        ctx.resume().then(() => scheduleTones(ctx)).catch(() => {});
        return;
      }

      scheduleTones(ctx);
    } catch {
      // Audio playback may be blocked prior to user interaction
    }
  }, [ensureAudioContext, scheduleTones, soundEnabled]);

  const toggleSound = useCallback(() => {
    setSoundEnabled((prev) => {
      const next = !prev;
      writeStoredSoundPreference(next);
      if (next) {
        const ctx = ensureAudioContext();
        if (ctx && ctx.state === 'suspended') {
          ctx.resume().catch(() => {});
        }
      }
      return next;
    });
  }, [ensureAudioContext]);

  useEffect(() => {
    return () => {
      const ctx = audioContextRef.current;
      audioContextRef.current = null;
      if (ctx && typeof ctx.close === 'function' && ctx.state !== 'closed') {
        ctx.close().catch(() => {});
      }
    };
  }, []);

  return {
    soundEnabled,
    toggleSound,
    playAlertBeep,
  };
}
