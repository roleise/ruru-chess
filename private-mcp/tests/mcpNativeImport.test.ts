import {expect, it} from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {GameDatabase} from '../src/server/db/store.ts';
import {gameFromPgn} from '../src/server/api.ts';
import {importNativeDatabase} from '../mcp/native-import.ts';

it('imports a native file with annotations and variations without altering the source, and rolls back on cancellation', () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ruru-native-import-'));
  const file=path.join(dir,'source.kbdb');
  const source=new GameDatabase(file,{create:true});
  const [game]=gameFromPgn('[White "Synthetic"]\n[Black "Opponent"]\n[Result "*"]\n\n1. e4 {note} e5 (1... c5) *');
  source.insertGame(game);
  source.insertGame(game);
  const stored=source.getGame(1)!;
  source.close();
  const before=fs.readFileSync(file);
  const target=new GameDatabase(path.join(dir,'target.kbdb'),{create:true});
  try {
    const result=importNativeDatabase(file,target,new AbortController().signal);
    expect(result).toMatchObject({phase:'done',games:2});
    expect(target.count()).toBe(2);
    expect(target.getGame(1)).toEqual(stored);
    const cancelled=new AbortController(); cancelled.abort();
    expect(()=>importNativeDatabase(file,target,cancelled.signal)).toThrow();
    expect(target.count()).toBe(2);
    expect(fs.readFileSync(file)).toEqual(before);
    expect(fs.readdirSync(dir).filter(name=>name.startsWith('source'))).toEqual(['source.kbdb']);
  } finally {target.close();fs.rmSync(dir,{recursive:true,force:true});}
});
