import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {probeEngine} from '../src/server/analysis.ts';
import { Position, START_FEN } from '../src/core/chess.ts';
import { parseInfo } from '../src/server/engine.ts';
import { gameFromPgn } from '../src/server/api.ts';
import { parseInfo as parseWorkerInfo } from '../private-mcp/src/server/engine.ts';
import { Position as WorkerPosition } from '../private-mcp/src/core/chess.ts';
import { gameFromPgn as workerGameFromPgn } from '../private-mcp/src/server/api.ts';

const BLACK = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
const pgn = '[Event "Synthetic ECO regression"]\n[White "Synthetic White"]\n[Black "Synthetic Black"]\n[Result "*"]\n\n1. d4 d5 2. c4 dxc4 3. e4 Nf6 *';

describe('MCP parity: UCI WDL and missing ECO', () => {
  it('preserves the UCI WDL distribution in White perspective for White and Black to move', () => {
    const white = 'info depth 18 score cp 35 wdl 320 600 80 pv e2e4';
    const black = 'info depth 19 score cp 50 wdl 320 600 80 pv e7e5';
    expect(parseInfo(white, Position.fromFen(START_FEN), true)?.wdlWhite).toEqual({win:320, draw:600, loss:80});
    expect(parseInfo(black, Position.fromFen(BLACK), false)?.wdlWhite).toEqual({win:80, draw:600, loss:320});
    expect(parseWorkerInfo(black, WorkerPosition.fromFen(BLACK), false)?.wdlWhite).toEqual({win:80, draw:600, loss:320});
    expect(parseInfo('info depth 18 score cp 35 pv e2e4', Position.fromFen(START_FEN), true)?.wdlWhite).toBeUndefined();
  });
  it('identifies UCI options without waiting for isready during catalogue inspection', async () => {
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mcp-identify-'));
    try {
      const script=path.join(dir,'fake.mjs');
      fs.writeFileSync(script,"import readline from 'node:readline';\nreadline.createInterface({input:process.stdin}).on('line',l=>{if(l==='uci'){console.log('id name Synthetic UCI');console.log('option name UCI_ShowWDL type check default false');console.log('uciok');}if(l==='quit')process.exit(0);});\n");
      const id=await probeEngine(process.execPath,[script],{identifyOnly:true,startupTimeoutMs:1200});
      expect(id.name).toBe('Synthetic UCI');expect(id.options[0]?.name).toBe('UCI_ShowWDL');
    } finally {fs.rmSync(dir,{recursive:true,force:true});}
  });
  it('classifies a new standard PGN with no ECO, preserving explicitly stored tags', () => {
    expect(gameFromPgn(pgn)[0].headers.ECO).toMatch(/^D2[0-9]$/);
    expect(workerGameFromPgn(pgn)[0].headers.ECO).toBe(gameFromPgn(pgn)[0].headers.ECO);
    expect(gameFromPgn(pgn.replace('[Result "*"]', '[Result "*"]\n[ECO "A00"]'))[0].headers.ECO).toBe('A00');
  });
});
