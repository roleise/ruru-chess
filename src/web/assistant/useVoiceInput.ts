/**
 * Hands-Free Continuous Live Voice Input hook for Ruru Assistant (Phase 4 + Local Whisper).
 * Priority order:
 * 1. PRIMARY (when installed): Local Offline Whisper (`whisper.cpp` warm server via 16kHz mono PCM WAV, zero ffmpeg,
 *    zero API quota, natural configurable pause patience so brief mid-sentence breaths never chop your prompt!).
 * 2. SECONDARY: Browser `SpeechRecognition` with smart sentence-accumulation debounce (`pauseMs` default 2.2s,
 *    fast 1.0s shortcut for pure legal chess move sequences, instant 0ms for spoken stop commands).
 * 3. FALLBACK: Cloud server transcription (`MediaRecorder` + VAD -> Gemini / OpenAI) when neither is available.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { isVoiceStopCommand, normalizeSpokenChessInPrompt, parseSpokenMoves } from '../../core/assistant/voiceChess.ts';
import { bytesToBase64, encodePcm16kWav } from '../../core/assistant/wav.ts';
import { api } from '../api.ts';
import { L, language } from '../i18n.ts';
import { neverSilent } from './moveMic.ts';

export type VoiceState = 'idle' | 'listening' | 'speaking' | 'transcribing';
export type VoiceEngineKind = 'whisper' | 'browser' | 'cloud' | 'none';

const SPEECH_LOCALE: Record<string, string> = {
  el: 'el-GR',
  en: 'en-US',
  fr: 'fr-FR',
  de: 'de-DE',
  es: 'es-ES',
  pt: 'pt-BR',
  ru: 'ru-RU',
  uk: 'uk-UA',
  tr: 'tr-TR',
  uz: 'uz-UZ',
  zh: 'zh-CN',
};

const DEFAULT_PAUSE_MS = 2200;
const FAST_MOVE_PAUSE_MS = 1000;
const INSTANT_INTERIM_DEBOUNCE_MS = 140;
const INSTANT_WHISPER_FLUSH_MS = 340;
const MIN_SPEECH_DURATION_MS = 240;
const MAX_UTTERANCE_MS = 30_000;
const IDLE_SHUTOFF_MS = 45_000;
const SILENT_ROLL_MS = 5000;
const PRE_ROLL_MS = 450;

/** Format elapsed recording seconds cleanly as M:SS (never 0:114). */
export function formatVoiceSeconds(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

interface BrowserSpeechRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

function getSpeechRecognitionCtor(): (new () => BrowserSpeechRecognition) | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as Record<string, unknown>;
  const ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  return typeof ctor === 'function' ? (ctor as new () => BrowserSpeechRecognition) : null;
}

export function supportsMicAudio(): boolean {
  return typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia);
}

export function supportsMediaRecorder(): boolean {
  return supportsMicAudio() && typeof MediaRecorder !== 'undefined';
}

export function supportsBrowserSpeech(): boolean {
  return getSpeechRecognitionCtor() !== null;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = typeof reader.result === 'string' ? reader.result : '';
      const idx = res.indexOf(',');
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(new Error('Audio read error'));
    reader.readAsDataURL(blob);
  });
}

function pickRecorderMime(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return '';
  for (const cand of ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']) {
    if (MediaRecorder.isTypeSupported(cand)) return cand;
  }
  return '';
}

export function useVoiceInput(opts: {
  whisperReady: boolean;
  canServerTranscribe: boolean;
  voiceLang?: 'el' | 'en' | 'de';
  pauseMs?: number;
  instantMoves?: boolean;
  fen?: string;
  onTranscript: (text: string) => void;
  onNotice?: (message: string) => void;
  onError: (message: string) => void;
}) {
  const [state, setState] = useState<VoiceState>('idle');
  const [seconds, setSeconds] = useState(0);
  const [interimText, setInterimText] = useState('');

  const activeRef = useRef(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const speechRef = useRef<BrowserSpeechRecognition | null>(null);
  const vadTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const speechFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const interimMoveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSpeechRef = useRef('');
  const flushManualRef = useRef<(() => void) | null>(null);
  const inFlightRef = useRef(0);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const clearSpeechBuffer = useCallback(() => {
    if (speechFlushTimerRef.current) {
      clearTimeout(speechFlushTimerRef.current);
      speechFlushTimerRef.current = null;
    }
    if (interimMoveTimerRef.current) {
      clearTimeout(interimMoveTimerRef.current);
      interimMoveTimerRef.current = null;
    }
    pendingSpeechRef.current = '';
  }, []);

  const cleanupHardware = useCallback(() => {
    flushManualRef.current = null;
    clearSpeechBuffer();
    if (vadTimerRef.current) {
      clearInterval(vadTimerRef.current);
      vadTimerRef.current = null;
    }
    if (idleTimerRef.current) {
      clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
    if (speechRef.current) {
      try {
        speechRef.current.abort();
      } catch {
        // ignore
      }
      speechRef.current = null;
    }
    if (processorRef.current) {
      try {
        processorRef.current.disconnect();
      } catch {
        // ignore
      }
      processorRef.current.onaudioprocess = null;
      processorRef.current = null;
    }
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try {
        recorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    recorderRef.current = null;
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      streamRef.current = null;
    }
  }, [clearSpeechBuffer]);

  const stopSession = useCallback(
    (notice?: string) => {
      activeRef.current = false;
      cleanupHardware();
      setInterimText('');
      setState(inFlightRef.current > 0 ? 'transcribing' : 'idle');
      setSeconds(0);
      if (notice) optsRef.current.onNotice?.(notice);
    },
    [cleanupHardware],
  );

  useEffect(
    () => () => {
      activeRef.current = false;
      cleanupHardware();
    },
    [cleanupHardware],
  );

  const handleRecognizedText = useCallback(
    (rawText: string) => {
      const text = rawText.trim();
      if (!text) return;
      if (isVoiceStopCommand(text)) {
        stopSession(L('Έκλεισε το μικρόφωνο.', 'Microphone turned off.'));
        return;
      }
      optsRef.current.onTranscript(text);
    },
    [stopSession],
  );

  const reportMicError = useCallback((err: unknown) => {
    const name = (err as { name?: string })?.name ?? '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      optsRef.current.onError(L('Δεν δόθηκε άδεια χρήσης μικροφώνου.', 'Microphone permission was denied.'));
    } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      optsRef.current.onError(L('Δεν βρέθηκε μικρόφωνο στη συσκευή.', 'No microphone device was found.'));
    } else {
      optsRef.current.onError((err as Error).message || L('Αποτυχία έναρξης μικροφώνου.', 'Could not start microphone.'));
    }
  }, []);

  /**
   * Engine #1: Local Offline Whisper (16kHz mono PCM WAV capture with pre-roll + generous pause patience).
   * Zero ffmpeg, zero external API calls, zero 429 quota limits!
   */
  const startLocalWhisper = useCallback(async () => {
    if (!supportsMicAudio()) {
      optsRef.current.onError(L('Δεν υποστηρίζεται μικρόφωνο σε αυτόν τον browser.', 'Microphone input is not supported in this browser.'));
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      streamRef.current = stream;
      activeRef.current = true;

      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      audioCtxRef.current = ctx;
      const sampleRate = ctx.sampleRate || 48000;
      const src = ctx.createMediaStreamSource(stream);
      const bufSize = optsRef.current.instantMoves ? 1024 : 2048;
      const processor = ctx.createScriptProcessor(bufSize, 1, 1);
      const silentGain = ctx.createGain();
      silentGain.gain.value = 0;
      src.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(ctx.destination);
      neverSilent(ctx);
      processorRef.current = processor;

      const maxPreRollChunks = Math.max(3, Math.ceil(((PRE_ROLL_MS / 1000) * sampleRate) / bufSize));
      const preRoll: Float32Array[] = [];
      let utteranceChunks: Float32Array[] = [];
      let noiseFloor = 0.012;
      let speechDetected = false;
      let speechMsAccum = 0;
      let speechStartedAt = 0;
      let lastSpeechAt = Date.now();
      let lastActivityAt = Date.now();
      const sessionStart = Date.now();
      const frameMs = (bufSize / sampleRate) * 1000;

      const sendWavUtterance = (chunks: Float32Array[]) => {
        if (!chunks.length) return;
        const wav = encodePcm16kWav(chunks, sampleRate);
        const audioBase64 = bytesToBase64(wav);
        inFlightRef.current++;
        setState('transcribing');
        void api
          .post<{ ok: boolean; text: string }>('/api/assistant/transcribe', {
            audioBase64,
            mimeType: 'audio/wav',
            lang: optsRef.current.voiceLang ?? language(),
            ...(optsRef.current.fen ? { fen: optsRef.current.fen } : {}),
          })
          .then((res) => {
            const txt = (res.text ?? '').trim();
            if (txt) {
              lastActivityAt = Date.now();
              handleRecognizedText(txt);
            }
          })
          .catch((err) => {
            optsRef.current.onError((err as Error).message);
          })
          .finally(() => {
            inFlightRef.current = Math.max(0, inFlightRef.current - 1);
            if (!activeRef.current) {
              setState(inFlightRef.current > 0 ? 'transcribing' : 'idle');
            } else if (inFlightRef.current === 0) {
              setState(speechDetected ? 'speaking' : 'listening');
            }
          });
      };

      const flushCurrentUtterance = (allowShort = false) => {
        const hadSpeech = speechDetected && (allowShort || speechMsAccum >= MIN_SPEECH_DURATION_MS);
        const toSend = hadSpeech ? utteranceChunks : [];
        utteranceChunks = [];
        speechDetected = false;
        speechMsAccum = 0;
        speechStartedAt = 0;
        if (toSend.length) {
          sendWavUtterance(toSend);
        } else if (activeRef.current && inFlightRef.current === 0) {
          setState('listening');
        }
      };

      flushManualRef.current = () => {
        const hadSpeech = speechDetected && utteranceChunks.length > 0 && speechMsAccum >= 140;
        const toSend = hadSpeech ? utteranceChunks : [];
        utteranceChunks = [];
        speechDetected = false;
        speechMsAccum = 0;
        activeRef.current = false;
        cleanupHardware();
        setInterimText('');
        setSeconds(0);
        if (toSend.length) {
          sendWavUtterance(toSend);
        } else {
          setState(inFlightRef.current > 0 ? 'transcribing' : 'idle');
        }
      };

      processor.onaudioprocess = (ev) => {
        if (!activeRef.current) return;
        const input = ev.inputBuffer.getChannelData(0);
        const copy = new Float32Array(input.length);
        copy.set(input);

        let sum = 0;
        for (let i = 0; i < copy.length; i++) sum += copy[i] * copy[i];
        const rms = Math.sqrt(sum / copy.length);
        const now = Date.now();

        const threshold = Math.max(0.018, Math.min(0.07, noiseFloor * 2.4));
        if (rms >= threshold) {
          speechMsAccum += frameMs;
          lastSpeechAt = now;
          lastActivityAt = now;
          if (!speechDetected) {
            preRoll.push(copy);
            if (preRoll.length > maxPreRollChunks) preRoll.shift();
            const onsetMs = optsRef.current.instantMoves ? 85 : 140;
            if (speechMsAccum >= onsetMs) {
              speechDetected = true;
              speechStartedAt = now;
              utteranceChunks = [...preRoll];
              preRoll.length = 0;
              if (inFlightRef.current === 0) setState('speaking');
            }
          } else {
            utteranceChunks.push(copy);
          }
        } else if (speechDetected) {
          utteranceChunks.push(copy);
        } else {
          noiseFloor = noiseFloor * 0.94 + Math.min(rms, 0.025) * 0.06;
          speechMsAccum = Math.max(0, speechMsAccum - frameMs * 1.5);
          preRoll.push(copy);
          if (preRoll.length > maxPreRollChunks) preRoll.shift();
        }
      };

      setState('listening');
      vadTimerRef.current = setInterval(() => {
        if (!activeRef.current) return;
        const now = Date.now();
        setSeconds(Math.floor((now - sessionStart) / 1000));
        const pauseLimit = optsRef.current.instantMoves ? INSTANT_WHISPER_FLUSH_MS : (optsRef.current.pauseMs ?? DEFAULT_PAUSE_MS);

        if (speechDetected && (now - lastSpeechAt >= pauseLimit || now - speechStartedAt >= MAX_UTTERANCE_MS)) {
          flushCurrentUtterance(Boolean(optsRef.current.instantMoves));
          return;
        }
        if (!speechDetected && inFlightRef.current === 0 && now - lastActivityAt >= IDLE_SHUTOFF_MS) {
          stopSession(L('Το μικρόφωνο έκλεισε λόγω αδράνειας.', 'Microphone stopped due to inactivity.'));
        }
      }, 60);
    } catch (err) {
      cleanupHardware();
      activeRef.current = false;
      setState('idle');
      reportMicError(err);
    }
  }, [cleanupHardware, handleRecognizedText, reportMicError, stopSession]);

  /**
   * Engine #3 Fallback: Cloud provider transcription via MediaRecorder + VAD (Gemini / OpenAI).
   */
  const startServerFallback = useCallback(async () => {
    const { canServerTranscribe, onError } = optsRef.current;
    if (!canServerTranscribe || !supportsMediaRecorder()) {
      onError(
        L(
          'Εγκατέστησε το τοπικό Whisper στις Ρυθμίσεις Βοηθού AI ή ρύθμισε Gemini / OpenAI (ή άνοιξε σε Chrome/Edge).',
          'Install local Whisper in AI Assistant Settings or configure Gemini / OpenAI (or use Chrome/Edge).',
        ),
      );
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      activeRef.current = true;

      const mime = pickRecorderMime();
      let analyser: AnalyserNode | null = null;
      let samples: Float32Array<ArrayBuffer> | null = null;
      try {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          audioCtxRef.current = ctx;
          const src = ctx.createMediaStreamSource(stream);
          analyser = ctx.createAnalyser();
          analyser.fftSize = 1024;
          src.connect(analyser);
          samples = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
        }
      } catch {
        analyser = null;
      }

      let noiseFloor = 0.015;
      let speechDetected = false;
      let speechMsAccum = 0;
      let speechStartedAt = 0;
      let lastSpeechAt = Date.now();
      let lastActivityAt = Date.now();
      let segmentStartedAt = Date.now();
      let discardNextStop = false;
      let manualFlushRequested = false;

      const beginSegment = () => {
        if (!activeRef.current || !streamRef.current) return;
        const chunks: Blob[] = [];
        const rec = mime ? new MediaRecorder(streamRef.current, { mimeType: mime }) : new MediaRecorder(streamRef.current);
        recorderRef.current = rec;
        speechDetected = false;
        speechMsAccum = 0;
        speechStartedAt = 0;
        segmentStartedAt = Date.now();
        discardNextStop = false;
        manualFlushRequested = false;

        rec.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) chunks.push(ev.data);
        };

        rec.onstop = () => {
          const hasRealSpeech = speechDetected && speechMsAccum >= MIN_SPEECH_DURATION_MS;
          const shouldDiscard = discardNextStop || (!hasRealSpeech && !manualFlushRequested);
          const actualMime = rec.mimeType || mime || 'audio/webm';
          const elapsed = Date.now() - segmentStartedAt;
          if (recorderRef.current === rec) recorderRef.current = null;

          if (activeRef.current) beginSegment();

          if (shouldDiscard || !chunks.length || elapsed < 300) {
            if (!activeRef.current && inFlightRef.current === 0) setState('idle');
            return;
          }

          inFlightRef.current++;
          if (!activeRef.current) setState('transcribing');
          const blob = new Blob(chunks, { type: actualMime });
          void blobToBase64(blob)
            .then((audioBase64) =>
              api.post<{ ok: boolean; text: string }>('/api/assistant/transcribe', {
                audioBase64,
                mimeType: actualMime,
                lang: optsRef.current.voiceLang ?? language(),
                ...(optsRef.current.fen ? { fen: optsRef.current.fen } : {}),
              }),
            )
            .then((res) => {
              const txt = (res.text ?? '').trim();
              if (txt) {
                lastActivityAt = Date.now();
                handleRecognizedText(txt);
              }
            })
            .catch((err) => {
              optsRef.current.onError((err as Error).message);
              if (/HTTP 429/i.test((err as Error).message)) stopSession();
            })
            .finally(() => {
              inFlightRef.current = Math.max(0, inFlightRef.current - 1);
              if (!activeRef.current) setState(inFlightRef.current > 0 ? 'transcribing' : 'idle');
            });
        };

        rec.start(250);
        setState('listening');
      };

      flushManualRef.current = () => {
        const rec = recorderRef.current;
        activeRef.current = false;
        if (vadTimerRef.current) {
          clearInterval(vadTimerRef.current);
          vadTimerRef.current = null;
        }
        if (rec && rec.state === 'recording' && speechDetected && speechMsAccum >= MIN_SPEECH_DURATION_MS) {
          manualFlushRequested = true;
          discardNextStop = false;
          try {
            rec.stop();
          } catch {
            // ignore
          }
          if (audioCtxRef.current) {
            void audioCtxRef.current.close().catch(() => {});
            audioCtxRef.current = null;
          }
          if (streamRef.current) {
            for (const t of streamRef.current.getTracks()) {
              try {
                t.stop();
              } catch {
                // ignore
              }
            }
            streamRef.current = null;
          }
          setState('transcribing');
          setSeconds(0);
        } else {
          stopSession();
        }
      };

      beginSegment();
      const sessionStart = Date.now();

      vadTimerRef.current = setInterval(() => {
        if (!activeRef.current) return;
        const now = Date.now();
        setSeconds(Math.floor((now - sessionStart) / 1000));
        const pauseLimit = optsRef.current.pauseMs ?? DEFAULT_PAUSE_MS;

        let rms = 0;
        if (analyser && samples) {
          analyser.getFloatTimeDomainData(samples);
          let sum = 0;
          for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
          rms = Math.sqrt(sum / samples.length);
        }

        const threshold = Math.max(0.022, Math.min(0.075, noiseFloor * 2.5));
        if (rms >= threshold) {
          speechMsAccum += 80;
          if (!speechDetected && speechMsAccum >= 160) {
            speechDetected = true;
            speechStartedAt = now;
            setState('speaking');
          }
          lastSpeechAt = now;
          lastActivityAt = now;
        } else if (!speechDetected) {
          noiseFloor = noiseFloor * 0.92 + Math.min(rms, 0.03) * 0.08;
        }

        const rec = recorderRef.current;
        if (!rec || rec.state !== 'recording') return;

        if (speechDetected && (now - lastSpeechAt >= pauseLimit || now - speechStartedAt >= MAX_UTTERANCE_MS)) {
          discardNextStop = false;
          try {
            rec.stop();
          } catch {
            // ignore
          }
          return;
        }

        if (!speechDetected && now - segmentStartedAt >= SILENT_ROLL_MS) {
          if (now - lastActivityAt >= IDLE_SHUTOFF_MS) {
            stopSession(L('Το μικρόφωνο έκλεισε λόγω αδράνειας.', 'Microphone stopped due to inactivity.'));
            return;
          }
          discardNextStop = true;
          try {
            rec.stop();
          } catch {
            // ignore
          }
          return;
        }

        if (!speechDetected && now - lastActivityAt >= IDLE_SHUTOFF_MS) {
          stopSession(L('Το μικρόφωνο έκλεισε λόγω αδράνειας.', 'Microphone stopped due to inactivity.'));
        }
      }, 80);
    } catch (err) {
      cleanupHardware();
      activeRef.current = false;
      setState('idle');
      reportMicError(err);
    }
  }, [cleanupHardware, handleRecognizedText, reportMicError, stopSession]);

  const start = useCallback(async () => {
    if (activeRef.current) return;

    const Ctor = getSpeechRecognitionCtor();

    // 1. PRIMARY: Local Offline Whisper (unless user explicitly selected ultra-fast 0.2s Instant Moves streaming on Chrome/Edge!)
    if (optsRef.current.whisperReady && supportsMicAudio() && !(optsRef.current.instantMoves && Ctor)) {
      await startLocalWhisper();
      return;
    }

    // 2. STREAMING Browser SpeechRecognition:
    //    - In `instantMoves` (0.2s) mode: executes legal chess moves directly from live interim words (~150-200ms!)
    //    - In standard mode (fallback when Whisper isn't installed): buffers full sentences over `pauseMs` (default 2.2s)
    if (Ctor) {
      const bumpIdle = () => {
        if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
        idleTimerRef.current = setTimeout(() => {
          if (activeRef.current) {
            stopSession(L('Το μικρόφωνο έκλεισε λόγω αδράνειας.', 'Microphone stopped due to inactivity.'));
          }
        }, IDLE_SHUTOFF_MS);
      };

      // Tracks how many words in each SpeechRecognition result index were already played live in `instantMoves` mode
      const consumedByIndex = new Map<number, number>();

      const flushBufferedSpeech = () => {
        if (speechFlushTimerRef.current) {
          clearTimeout(speechFlushTimerRef.current);
          speechFlushTimerRef.current = null;
        }
        const buf = pendingSpeechRef.current.trim();
        pendingSpeechRef.current = '';
        setInterimText('');
        if (activeRef.current) setState('listening');
        if (buf) {
          handleRecognizedText(normalizeSpokenChessInPrompt(buf, optsRef.current.fen));
        }
      };

      const scheduleBufferedFlush = () => {
        if (speechFlushTimerRef.current) clearTimeout(speechFlushTimerRef.current);
        const buf = pendingSpeechRef.current.trim();
        if (!buf) return;
        if (isVoiceStopCommand(buf)) {
          flushBufferedSpeech();
          return;
        }
        const basePause = optsRef.current.instantMoves ? 1100 : (optsRef.current.pauseMs ?? DEFAULT_PAUSE_MS);
        const isPureMoves = parseSpokenMoves(buf, optsRef.current.fen) !== null;
        const delay = isPureMoves ? (optsRef.current.instantMoves ? 0 : Math.min(basePause, FAST_MOVE_PAUSE_MS)) : basePause;
        if (delay <= 0) {
          flushBufferedSpeech();
          return;
        }
        speechFlushTimerRef.current = setTimeout(() => {
          flushBufferedSpeech();
        }, delay);
      };

      try {
        activeRef.current = true;
        pendingSpeechRef.current = '';
        const sr = new Ctor();
        speechRef.current = sr;
        const langCode = optsRef.current.voiceLang ?? language();
        sr.lang = SPEECH_LOCALE[langCode] ?? 'en-US';
        sr.continuous = true;
        sr.interimResults = true;
        sr.maxAlternatives = 1;
        const startedAt = Date.now();

        flushManualRef.current = () => {
          const buf = pendingSpeechRef.current.trim();
          stopSession();
          if (buf) {
            handleRecognizedText(normalizeSpokenChessInPrompt(buf, optsRef.current.fen));
          }
        };

        sr.onresult = (ev) => {
          if (!activeRef.current) return;
          bumpIdle();
          const instant = Boolean(optsRef.current.instantMoves);
          const finals: string[] = [];
          const interims: string[] = [];
          let liveInterimIdx = -1;
          let liveInterimUnconsumedWords: string[] = [];

          for (let i = ev.resultIndex ?? 0; i < ev.results.length; i++) {
            const r = ev.results[i];
            const raw = (r?.[0]?.transcript ?? '').trim();
            if (!raw) continue;
            const words = raw.split(/\s+/).filter(Boolean);
            const already = consumedByIndex.get(i) ?? 0;
            const remaining = already > 0 ? words.slice(already) : words;
            if (!remaining.length) {
              if (r.isFinal) consumedByIndex.delete(i);
              continue;
            }
            const restText = remaining.join(' ');
            if (r.isFinal) {
              consumedByIndex.delete(i);
              finals.push(restText);
            } else {
              interims.push(restText);
              liveInterimIdx = i;
              liveInterimUnconsumedWords = remaining;
            }
          }

          const finalPart = finals.join(' ').trim();
          const interimPart = interims.join(' ').trim();

          if (finalPart) {
            pendingSpeechRef.current = pendingSpeechRef.current
              ? `${pendingSpeechRef.current} ${finalPart}`
              : finalPart;
          }

          if (interimPart && speechFlushTimerRef.current) {
            clearTimeout(speechFlushTimerRef.current);
            speechFlushTimerRef.current = null;
          }

          // Instant 0.2s move streaming: as soon as an interim phrase is a 100% legal move sequence, execute after 140ms!
          if (instant && interimPart && !pendingSpeechRef.current && liveInterimIdx >= 0) {
            if (interimMoveTimerRef.current) clearTimeout(interimMoveTimerRef.current);
            const snapIdx = liveInterimIdx;
            const snapWords = liveInterimUnconsumedWords;
            const snapText = snapWords.join(' ');
            if (isVoiceStopCommand(snapText)) {
              consumedByIndex.set(snapIdx, (consumedByIndex.get(snapIdx) ?? 0) + snapWords.length);
              stopSession(L('Έκλεισε το μικρόφωνο.', 'Microphone turned off.'));
              return;
            }
            const candidate = parseSpokenMoves(snapText, optsRef.current.fen);
            if (candidate && candidate.ucis.length > 0) {
              interimMoveTimerRef.current = setTimeout(() => {
                interimMoveTimerRef.current = null;
                if (!activeRef.current) return;
                // Re-verify against the latest board FEN in case another move arrived
                const fresh = parseSpokenMoves(snapText, optsRef.current.fen);
                if (!fresh || !fresh.ucis.length) return;
                consumedByIndex.set(snapIdx, (consumedByIndex.get(snapIdx) ?? 0) + snapWords.length);
                setInterimText('');
                handleRecognizedText(fresh.sans.join(' '));
              }, INSTANT_INTERIM_DEBOUNCE_MS);
            }
          } else if (interimMoveTimerRef.current) {
            clearTimeout(interimMoveTimerRef.current);
            interimMoveTimerRef.current = null;
          }

          const combinedPreview = [pendingSpeechRef.current, interimPart].filter(Boolean).join(' ').trim();
          setInterimText(combinedPreview);
          setState(combinedPreview ? 'speaking' : 'listening');

          if (pendingSpeechRef.current && !interimPart) {
            scheduleBufferedFlush();
          }
        };

        sr.onerror = (ev) => {
          if (!activeRef.current) return;
          if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
            stopSession();
            optsRef.current.onError(L('Δεν δόθηκε άδεια χρήσης μικροφώνου.', 'Microphone permission was denied.'));
          } else if (ev.error === 'network' && optsRef.current.canServerTranscribe && supportsMediaRecorder()) {
            cleanupHardware();
            activeRef.current = false;
            setInterimText('');
            void startServerFallback();
          } else if (ev.error !== 'no-speech' && ev.error !== 'aborted') {
            optsRef.current.onError(`${L('Σφάλμα φωνής:', 'Voice error:')} ${ev.error}`);
          }
        };

        sr.onend = () => {
          if (activeRef.current && speechRef.current === sr) {
            // Preserve pendingSpeechRef across automatic Chrome SpeechRecognition restarts!
            if (pendingSpeechRef.current && !speechFlushTimerRef.current) {
              scheduleBufferedFlush();
            }
            try {
              sr.start();
            } catch {
              stopSession();
            }
          }
        };

        sr.start();
        setState('listening');
        bumpIdle();
        vadTimerRef.current = setInterval(() => {
          if (activeRef.current) setSeconds(Math.floor((Date.now() - startedAt) / 1000));
        }, 300);
        return;
      } catch {
        cleanupHardware();
        activeRef.current = false;
      }
    }

    // 3. FALLBACK: Cloud provider transcription via MediaRecorder + VAD (Gemini / OpenAI)
    await startServerFallback();
  }, [cleanupHardware, handleRecognizedText, startLocalWhisper, startServerFallback, stopSession]);

  const stop = useCallback(() => {
    if (flushManualRef.current) {
      flushManualRef.current();
      return;
    }
    stopSession();
  }, [stopSession]);

  const cancel = useCallback(() => {
    stopSession();
  }, [stopSession]);

  const toggle = useCallback(() => {
    if (activeRef.current) stop();
    else void start();
  }, [start, stop]);

  const engine: VoiceEngineKind =
    opts.instantMoves && supportsBrowserSpeech()
      ? 'browser'
      : opts.whisperReady && supportsMicAudio()
        ? 'whisper'
        : supportsBrowserSpeech()
          ? 'browser'
          : opts.canServerTranscribe && supportsMediaRecorder()
            ? 'cloud'
            : 'none';

  return {
    state,
    seconds,
    interimText,
    engine,
    active: state === 'listening' || state === 'speaking',
    available: engine !== 'none',
    start,
    stop,
    cancel,
    toggle,
  };
}
