import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isVoiceStopCommand } from '../../src/core/assistant/voiceChess.ts';
import { bytesToBase64, encodePcm16kWav, WHISPER_SAMPLE_RATE } from '../../src/core/assistant/wav.ts';
import { createBoardTools } from '../../src/server/assistant/boardTools.ts';
import { buildWhisperChessPrompt, cleanWhisperTranscript, WHISPER_MODELS, WhisperManager } from '../../src/server/assistant/whisper.ts';
import { START_FEN } from '../../src/core/chess.ts';
import { formatVoiceSeconds } from '../../src/web/assistant/useVoiceInput.ts';

describe('16kHz mono PCM WAV encoder', () => {
  it('encodes 48kHz Float32 chunks into a valid 16kHz 16-bit mono RIFF/WAVE buffer', () => {
    // 0.5 second sine wave at 48kHz -> 8000 samples at 16kHz -> 16000 data bytes + 44 header bytes
    const c1 = new Float32Array(12_000);
    const c2 = new Float32Array(12_000);
    for (let i = 0; i < 12_000; i++) {
      c1[i] = Math.sin((2 * Math.PI * 440 * i) / 48_000) * 0.5;
      c2[i] = Math.sin((2 * Math.PI * 440 * (i + 12_000)) / 48_000) * 0.5;
    }
    const wav = encodePcm16kWav([c1, c2], 48_000);
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);

    expect(String.fromCharCode(wav[0], wav[1], wav[2], wav[3])).toBe('RIFF');
    expect(String.fromCharCode(wav[8], wav[9], wav[10], wav[11])).toBe('WAVE');
    expect(String.fromCharCode(wav[12], wav[13], wav[14], wav[15])).toBe('fmt ');
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(WHISPER_SAMPLE_RATE);
    expect(view.getUint16(34, true)).toBe(16); // 16-bit
    expect(String.fromCharCode(wav[36], wav[37], wav[38], wav[39])).toBe('data');
    expect(view.getUint32(40, true)).toBe(8_000 * 2);
    expect(wav.byteLength).toBe(44 + 16_000);

    const b64 = bytesToBase64(wav);
    expect(Buffer.from(b64, 'base64').byteLength).toBe(wav.byteLength);
  });

  it('keeps the voice and removes what 16 kHz cannot hold, instead of folding it back as a false tone', () => {
    for (const rate of [48_000, 44_100]) {
      const peak = (hz: number) => {
        const wav = encodePcm16kWav([Float32Array.from({ length: rate }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / rate))], rate);
        const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
        let max = 0;
        for (let i = 4000; i < 12_000; i++) max = Math.max(max, Math.abs(view.getInt16(44 + i * 2, true)) / 32768);
        return max;
      };
      expect(peak(300)).toBeCloseTo(0.5, 2);
      expect(peak(3400)).toBeCloseTo(0.5, 2);
      expect(peak(10_000)).toBeLessThan(0.002);
    }
  });

  it('handles empty audio cleanly with a valid 44-byte header', () => {
    const wav = encodePcm16kWav([], 48_000);
    expect(wav.byteLength).toBe(44);
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    expect(view.getUint32(40, true)).toBe(0);
  });
});

describe('voice timer formatting, natural stop phrases, and stop_voice tool action', () => {
  it('formats elapsed voice seconds as M:SS instead of 0:114', () => {
    expect(formatVoiceSeconds(0)).toBe('0:00');
    expect(formatVoiceSeconds(9)).toBe('0:09');
    expect(formatVoiceSeconds(59)).toBe('0:59');
    expect(formatVoiceSeconds(60)).toBe('1:00');
    expect(formatVoiceSeconds(114)).toBe('1:54');
    expect(formatVoiceSeconds(-5)).toBe('0:00');
  });

  it('recognizes natural Greek and English stop-voice commands without false positives', () => {
    expect(isVoiceStopCommand('I want to leave the voice ended.')).toBe(true);
    expect(isVoiceStopCommand('I want to leave voice mode')).toBe(true);
    expect(isVoiceStopCommand('exit voice mode')).toBe(true);
    expect(isVoiceStopCommand('turn off the microphone please')).toBe(true);
    expect(isVoiceStopCommand('θέλω να κλείσω τη φωνή')).toBe(true);
    expect(isVoiceStopCommand('βγες από τη φωνή')).toBe(true);
    expect(isVoiceStopCommand('κλείσε το record')).toBe(true);
    // Normal chess prompts must NOT trigger stop
    expect(isVoiceStopCommand('play e4 and stop Black from castling')).toBe(false);
    expect(isVoiceStopCommand('how do I stop the knight jump to d5?')).toBe(false);
  });

  it('board_controls emits stop_voice UI action when stopVoice is true', async () => {
    const tools = createBoardTools();
    const controls = tools.find((t) => t.schema.name === 'board_controls')!;
    const ctx = {
      lang: 'en' as const,
      seenFens: new Set<string>(),
      confirmations: [],
      uiActions: [],
    };
    const res = (await controls.execute({ stopVoice: true }, ctx as never)) as { ok: boolean; stoppedVoice: boolean };
    expect(res.ok).toBe(true);
    expect(res.stoppedVoice).toBe(true);
    expect(ctx.uiActions).toEqual([{ kind: 'stop_voice' }]);
  });
});

describe('WhisperManager status and hallucination cleaner', () => {
  it('uses German chess notation and honors explicit microphone stop commands', () => {
    expect(buildWhisperChessPrompt('de', START_FEN)).toContain('Sf3');
    expect(isVoiceStopCommand('Schalte das Mikrofon aus.')).toBe(true);
    expect(isVoiceStopCommand('Mikrofon ausschalten')).toBe(true);
    expect(isVoiceStopCommand('Ist das Mikrofon aus?')).toBe(false);
  });

  it('does not advertise a truncated model as installed', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-whisper-part-'));
    const mgr = new WhisperManager({ dir: tmp });
    try {
      const models = path.join(tmp, 'models');
      fs.mkdirSync(models);
      for (const spec of WHISPER_MODELS) {
        const file = path.join(models, spec.file);
        fs.writeFileSync(file, '');
        fs.truncateSync(file, spec.bytes - 1);
      }
      expect(mgr.installedModels()).toEqual([]);
    } finally {
      mgr.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('strips non-speech Whisper artifacts while preserving real chess text', () => {
    expect(cleanWhisperTranscript('[BLANK_AUDIO]')).toBe('');
    expect(cleanWhisperTranscript('  (music)  ... ')).toBe('');
    expect(cleanWhisperTranscript('Thank you.')).toBe('');
    expect(cleanWhisperTranscript('[SOUND] e4 e5 Nf3 (silence)')).toBe('e4 e5 Nf3');
    expect(cleanWhisperTranscript('Παίξε άλογο φ3 και εξήγησε το πλάνο.')).toBe('Παίξε άλογο φ3 και εξήγησε το πλάνο.');
  });

  it('reports uninstalled status cleanly in an isolated temp directory', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-whisper-test-'));
    try {
      const mgr = new WhisperManager({ dir: tmp });
      const st = mgr.getStatus();
      expect(st.ready).toBe(false);
      expect(st.installedModels).toEqual([]);
      expect(st.activeModel).toBeNull();
      expect(st.models.map((m) => m.id)).toEqual(['small', 'turbo']);
      mgr.close();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
