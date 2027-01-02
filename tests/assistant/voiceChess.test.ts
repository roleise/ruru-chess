import { describe, expect, it, vi } from 'vitest';
import { Position, START_FEN } from '../../src/core/chess.ts';
import { germanBoardJump, germanStudyCommand, germanVariationCommand, isVoiceStopCommand, normalizeSpokenChessInPrompt, parseSpokenMoves } from '../../src/core/assistant/voiceChess.ts';
import { tryFastPathBoardMoves } from '../../src/server/assistant/agent.ts';
import { providerSupportsAudioTranscription, transcribeAudioWithProvider } from '../../src/server/assistant/providers.ts';

describe('Phase 4 Voice Control: Multilingual Spoken Chess & Audio Transcription', () => {
  it('parses Greek spoken chess moves (pieces, files, ranks, castling, captures) with board legality verification', () => {
    const r1 = parseSpokenMoves('έψιλον τέσσερα έψιλον πέντε άλογο φ3', START_FEN);
    expect(r1).not.toBeNull();
    expect(r1!.sans).toEqual(['e4', 'e5', 'Nf3']);
    expect(r1!.ucis).toEqual(['e2e4', 'e7e5', 'g1f3']);

    const r2 = parseSpokenMoves('ε4 ε5 ίππος φ3 ίππος γ6 αξιωματικός γ4', START_FEN);
    expect(r2).not.toBeNull();
    expect(r2!.sans).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Bc4']);

    // STT-capitalized & Greek phonetic English letters ("E4 E5 NF3 NC6 BC4", "τζι 3", "εν εφ 3")
    expect(parseSpokenMoves('E4 E5 NF3 NC6 BC4', START_FEN)?.sans).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Bc4']);
    expect(parseSpokenMoves('G3', START_FEN)?.sans).toEqual(['g3']);
    expect(parseSpokenMoves('τζι 3', START_FEN)?.sans).toEqual(['g3']);
    expect(parseSpokenMoves('ε4 ε5 εν φ3', START_FEN)?.sans).toEqual(['e4', 'e5', 'Nf3']);

    // Castling position
    const castleFen = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
    const rCastle = parseSpokenMoves('μικρό ροκέ', castleFen);
    expect(rCastle).not.toBeNull();
    expect(rCastle!.sans).toEqual(['O-O']);
  });

  it('parses English and European (German, French, Spanish, Russian) spoken chess moves cleanly', () => {
    const rEn = parseSpokenMoves('e four e five knight f3 knight c6 bishop c4', START_FEN);
    expect(rEn).not.toBeNull();
    expect(rEn!.sans).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Bc4']);

    // Capture in Sicilian
    const sic = Position.fromFen(START_FEN);
    for (const san of ['e4', 'c5', 'Nf3', 'd6', 'd4']) sic.makeMove(sic.parseSan(san)!);
    const rCap = parseSpokenMoves('c takes d4 knight takes d4', sic.fen());
    expect(rCap).not.toBeNull();
    expect(rCap!.sans).toEqual(['cxd4', 'Nxd4']);

    // Multilingual piece names after 1. e4 e5
    const afterE5 = Position.fromFen(START_FEN);
    afterE5.makeMove(afterE5.parseSan('e4')!);
    afterE5.makeMove(afterE5.parseSan('e5')!);
    expect(parseSpokenMoves('Springer f3', afterE5.fen())?.sans).toEqual(['Nf3']);
    expect(parseSpokenMoves('cavalier f3', afterE5.fen())?.sans).toEqual(['Nf3']);
    expect(parseSpokenMoves('caballo f3', afterE5.fen())?.sans).toEqual(['Nf3']);
    expect(parseSpokenMoves('конь f3', afterE5.fen())?.sans).toEqual(['Nf3']);
  });

  it('recognizes a German half-move jump only as a complete command', () => {
    expect(germanBoardJump('Gehe zu Halbzug 59.')).toBe(59);
    expect(germanBoardJump('Springe zum Halbzug 0')).toBe(0);
    expect(germanBoardJump('Gehe zu Halbzug 59?')).toBeUndefined();
    expect(germanBoardJump('Erkläre Halbzug 59')).toBeUndefined();
  });

  it('recognizes complete German variation commands and leaves questions alone', () => {
    expect(germanVariationCommand('Zurück zur Hauptvariante.')).toBe('mainline');
    expect(germanVariationCommand('Nächste Variante')).toBe('nextVariation');
    expect(germanVariationCommand('Bitte zur nächsten Variante?')).toBeUndefined();
    expect(germanVariationCommand('Nächste Variante?')).toBeUndefined();
    expect(germanVariationCommand('Erkläre die nächste Variante')).toBeUndefined();
  });

  it('maps complete German study commands, including the Whisper spelling of Weiß', () => {
    expect(germanStudyCommand('Hat der Gegner die Chance genutzt?')).toBe('opponent');
    expect(germanStudyCommand('Zeige die Variante.')).toBe('line');
    expect(germanStudyCommand('Zurück zur Ausgangsstellung.')).toBe('start');
    expect(germanStudyCommand('Diese Stellung üben.')).toBe('train');
    expect(germanStudyCommand('Zeige den Plan für Weiß.')).toBe('white');
    expect(germanStudyCommand('Zeige den Plan für Weiss.')).toBe('white');
    expect(germanStudyCommand('Zeige den zweiten Gegenzug.')).toBe('second');
    expect(germanStudyCommand('Vergleiche beide Fortsetzungen.')).toBe('compare');
    expect(germanStudyCommand('Soll ich diese Stellung üben?')).toBeUndefined();
  });

  it('recognizes German move commands and fused words without executing questions', () => {
    const pos = Position.fromFen(START_FEN);
    for (const san of ['e4', 'e5', 'Nf3', 'Nc6']) pos.makeMove(pos.parseSan(san));
    expect(normalizeSpokenChessInPrompt('Ziehe den Läufer nach C4.', pos.fen())).toBe('Bc4');
    expect(normalizeSpokenChessInPrompt('Spiele-Springer f3', START_FEN)).toBe('Nf3');
    expect(normalizeSpokenChessInPrompt('Spielebauer e4', START_FEN)).toBe('e4');
    expect(parseSpokenMoves('Ziehe den Läufer nach c4?', pos.fen())).toBeNull();
    expect(parseSpokenMoves('Siehe den Läufen nach c4.', pos.fen())).toBeNull();
  });

  it('normalizes inline spoken chess phrases inside longer prompts without misclassifying them as bare moves', () => {
    const prompt = 'παίξε άλογο φ3 και βάλε πράσινο βελάκι στο ε5';
    expect(parseSpokenMoves(prompt, START_FEN)).toBeNull();
    const afterE5 = Position.fromFen(START_FEN);
    afterE5.makeMove(afterE5.parseSan('e4')!);
    afterE5.makeMove(afterE5.parseSan('e5')!);
    expect(normalizeSpokenChessInPrompt(prompt, afterE5.fen())).toBe('παίξε Nf3 και βάλε πράσινο βελάκι στο e5');

    // Questions must NEVER hijack fast-path
    expect(parseSpokenMoves('ε4;', START_FEN)).toBeNull();
    expect(tryFastPathBoardMoves('ε4 ε5 άλογο φ3', { fen: START_FEN }, 'el')?.reply.uiActions).toEqual([
      { kind: 'play_moves', ucis: ['e2e4', 'e7e5', 'g1f3'] },
    ]);
  });

  it('plays an order at once, whichever words stand around the move', () => {
    const sans = (text: string, fen = START_FEN) => parseSpokenMoves(text, fen, true)?.sans ?? null;
    for (const text of ['παίξε e4', 'παίξε το e4', 'κάνε ε4', 'πάμε e4 παρακαλώ', 'βάλε το πιόνι στο e4', 'πιόνι ε4', 'play e4', 'Play the pawn to e4', 'e2-e4', 'e2 e4', 'e2e4']) {
      expect(sans(text), text).toEqual(['e4']);
    }
    for (const text of ['παίξε τον ίππο στο f3', 'βάλε το άλογο στο φ3', 'play the knight to f3', 'Ng1-f3', 'spiele Springer f3']) expect(sans(text), text).toEqual(['Nf3']);
    expect(sans('παίξε e4 e5 και ίππο f3')).toEqual(['e4', 'e5', 'Nf3']);
    expect(sans('πιόνι παίρνει δ5', 'rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2')).toEqual(['exd5']);
    // Anything more than moves goes to the AI
    for (const text of ['παίξε', 'παίξε το καλύτερο', 'παίξε e4 και εξήγησέ μου το σχέδιο', 'play e4 and explain the plan', 'παίξε με φίλο', 'πάμε στην κίνηση 5', 'βάλε βελάκι από e2 στο e4']) expect(sans(text), text).toBeNull();
  });

  it('reads a move in plain English, however it is said', () => {
    const after = (line: string) => {
      const pos = Position.fromFen(START_FEN);
      for (const san of line.split(' ')) pos.makeMove(pos.parseSan(san));
      return pos.fen();
    };
    const spanish = after('e4 e5 Nf3 Nc6 Bb5 a6');
    const sicilian = after('e4 c5 Nf3 d6 d4 cxd4');
    const indian = after('d4 Nf6 c4 g6 Nc3 Bg7 e4 d6 Nf3');
    const long = 'r3kbnr/pppq1ppp/2np4/4p3/4P3/2NPB2b/PPPQ1PPP/R3KBNR w KQkq - 0 7';
    const promotion = '8/P6k/8/8/8/8/8/K7 w - - 0 1';
    const rooks = '4k3/8/8/8/8/8/4K3/R6R w - - 0 1';
    const cases: Array<[fen: string, sans: string, ...texts: string[]]> = [
      [START_FEN, 'e4', '1 e4', 'please play e4', "let's play e4", "I'll play e4", 'move my pawn to e4', 'push the pawn to e4', 'from e2 to e4', 'the e pawn to e4', 'white plays e4', 'e4 please', '"e4"'],
      [START_FEN, 'Nf3', 'N f3', 'move my knight to f3', 'put the knight on f3', 'knight from g1 to f3', 'kinght f3'],
      [START_FEN, 'e4 e5 Nf3', 'white plays e4, black replies e5 and then knight f3', '1 e4 e5 2 Nf3'],
      [after('e4'), 'e5', '...e5', 'black plays e5', 'answer with e5'],
      [after('e4 d5'), 'exd5', 'exd', 'e takes d', 'takes d5', 'take on d5', 'pawn takes pawn', 'take the pawn', 'e4 takes d5'],
      [after('e4 e6 e5 d5'), 'exd6', 'e takes d6 en passant'],
      [spanish, 'O-O', 'castle', 'I castle', 'castle on the kingside', 'OO'],
      [spanish, 'Bxc6', 'bishop takes knight', 'take the knight with the bishop', 'capture on c6 with the bishop', 'bxc6'],
      [spanish, 'Bxc6 dxc6', 'bishop captures the knight on c6 and d takes c6'],
      [sicilian, 'Nxd4', 'knight takes', 'recapture with the knight'],
      [indian, 'Nbd7', 'knight b to d7', 'knight on b8 to d7', 'knight bd7'],
      [long, 'O-O-O', 'castle long', 'castle queenside', 'castle'],
      [promotion, 'a8=Q', 'a8 queen', 'a8Q', 'promote to a queen', 'pawn to a8'],
      [promotion, 'a8=N', 'a8 knight', 'promote to a knight'],
      [rooks, 'Rad1', 'rook a to d1', 'the a rook to d1', 'rook a1 to d1'],
    ];
    for (const [fen, sans, ...texts] of cases) for (const text of texts) expect(parseSpokenMoves(text, fen, true)?.sans.join(' '), text).toBe(sans);

    // It can mean two: the user chooses
    const ask = (text: string, fen: string) => tryFastPathBoardMoves(text, { fen }, 'en')?.reply.text;
    expect(ask('take the pawn', spanish)).toBe('Which move do you mean: ⟨Nxe5⟩ or ⟨Bxa6⟩?');
    expect(ask('R1d1', rooks)).toBe('Which move do you mean: ⟨Rad1⟩ or ⟨Rhd1⟩?');

    // Not a move for this side, or more than moves: the AI answers
    for (const text of ['black plays d4', 'put a knight on f3', 'he 4', 'is e4 good', 'e4 is best', "don't play e4", 'e4 or d4', 'go to move 5', 'e4 5', 'play', 'white', 'white to move', 'castle', 'take', 'Dd4']) {
      expect(parseSpokenMoves(text, START_FEN, true), text).toBeNull();
    }
  });

  it('asks which piece when a move can mean two, and never picks one by itself', () => {
    // Knights on b1 and f3, both can go to d2
    const fen = 'rnbqkbnr/ppp2ppp/4p3/3p4/3P4/5N2/PPP1PPPP/RNBQKB1R w KQkq - 0 3';
    const ask = (text: string, lang: 'el' | 'en' = 'en') => tryFastPathBoardMoves(text, { fen }, lang)?.reply;
    for (const text of ['Nd2', 'knight d2', 'παίξε ίππο δ2']) {
      expect(ask(text)?.text, text).toBe('Which move do you mean: ⟨Nbd2⟩ or ⟨Nfd2⟩?');
      expect(ask(text)?.uiActions, text).toBeUndefined();
      expect(ask(text)?.verifiedMoves?.map((m) => m.uci), text).toEqual(['b1d2', 'f3d2']);
    }
    expect(ask('ίππος δ2', 'el')?.text).toBe('Ποια κίνηση εννοείς: ⟨Nbd2⟩ ή ⟨Nfd2⟩;');
    for (const text of ['Nbd2', 'nbd2', 'b1d2', 'b1-d2', 'knight b d2']) expect(ask(text)?.uiActions?.[0], text).toEqual({ kind: 'play_moves', ucis: ['b1d2'] });
    // Among other words or moves the AI has to ask
    expect(ask('Nd2 e5')).toBeUndefined();
    expect(ask('knight d2 looks strange')).toBeUndefined();
    expect(parseSpokenMoves('knight d2', fen)).toBeNull();
  });

  it('does not take a typed letter of another language for a misheard move', () => {
    const fen = 'rnbqkbnr/ppp1pppp/8/3p4/3P4/4P3/PPP2PPP/RNBQKBNR b KQkq - 0 2';
    const white = 'rnbqkbnr/ppp2ppp/4p3/3p4/3P4/4P3/PPP2PPP/RNBQKBNR w KQkq - 0 3';
    expect(parseSpokenMoves('Db5', white)?.sans).toEqual(['Bb5+']);
    expect(parseSpokenMoves('Db5', white, true)).toBeNull();
    expect(parseSpokenMoves('i5', fen, true)).toBeNull();
  });

  it('transcribeAudioWithProvider supports Gemini native inlineData and OpenAI Whisper with strict validation', async () => {
    expect(providerSupportsAudioTranscription('gemini')).toBe(true);
    expect(providerSupportsAudioTranscription('openai')).toBe(true);
    expect(providerSupportsAudioTranscription('ollama')).toBe(false);

    const fakeAudio = Buffer.from('0'.repeat(256)).toString('base64');
    const origFetch = globalThis.fetch;

    // 1. Gemini native audio path (MUST include /v1beta/models/...:generateContent even when baseUrl omits /v1beta!)
    globalThis.fetch = vi.fn(async (url, init) => {
      expect(String(url)).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { contents: Array<{ parts: Array<Record<string, unknown>> }> };
      expect(parsed.contents[0].parts[1]).toEqual({ inlineData: { mimeType: 'audio/webm', data: fakeAudio } });
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: 'e4 e5 Nf3' }] } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    try {
      const gRes = await transcribeAudioWithProvider({
        provider: 'gemini',
        model: 'gemini-3.5-flash-lite',
        baseUrl: 'https://generativelanguage.googleapis.com',
        apiKey: 'AIzaTestSecret123456',
        audioBase64: fakeAudio,
        mimeType: 'audio/webm;codecs=opus',
      });
      expect(gRes).toEqual({ text: 'e4 e5 Nf3', engine: 'gemini' });

      // 2. OpenAI Whisper multipart FormData path
      globalThis.fetch = vi.fn(async (url, init) => {
        expect(String(url)).toContain('/audio/transcriptions');
        expect(init?.body).toBeInstanceOf(FormData);
        return new Response(JSON.stringify({ text: 'Άνοιξε το Stockfish' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as unknown as typeof fetch;

      const oRes = await transcribeAudioWithProvider({
        provider: 'openai',
        model: 'gpt-4.1-mini',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-test-1234567890',
        audioBase64: fakeAudio,
        mimeType: 'audio/webm',
        langHint: 'el',
      });
      expect(oRes).toEqual({ text: 'Άνοιξε το Stockfish', engine: 'whisper' });

      // 3. Reject empty audio
      await expect(
        transcribeAudioWithProvider({
          provider: 'gemini',
          model: 'gemini-2.5-flash',
          baseUrl: 'https://generativelanguage.googleapis.com',
          apiKey: 'AIzaTestSecret123456',
          audioBase64: '',
          mimeType: 'audio/webm',
        }),
      ).rejects.toThrow();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('isVoiceStopCommand detects Greek and English stop-listening commands without false positives', () => {
    expect(isVoiceStopCommand('κλείσε το record')).toBe(true);
    expect(isVoiceStopCommand('Κλείσε το μικρόφωνο.')).toBe(true);
    expect(isVoiceStopCommand('σταμάτα την εγγραφή')).toBe(true);
    expect(isVoiceStopCommand('stop recording')).toBe(true);
    expect(isVoiceStopCommand('Stop listening please')).toBe(true);
    expect(isVoiceStopCommand('turn off mic')).toBe(true);

    expect(isVoiceStopCommand('e4 e5 Nf3')).toBe(false);
    expect(isVoiceStopCommand('βάλε σχόλιο κλείσε το κέντρο')).toBe(false);
    expect(isVoiceStopCommand('stop the opponent from castling')).toBe(false);
  });
});
