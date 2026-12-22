/** Generate bulk synthetic games only inside a marked isolated test profile. */
import fs from 'node:fs';import path from 'node:path';
import {GameDatabase} from '../src/server/db/store.ts';
import {parseGames} from '../src/core/pgn.ts';import {encodeGame} from '../src/core/codec.ts';
const profile=fs.realpathSync(String(process.env.RURU_BULK_PROFILE??'')),file=fs.realpathSync(String(process.argv[2]??''));
if(!fs.existsSync(path.join(profile,'.ruru-mcp-isolated-test'))||!file.startsWith(profile+path.sep))throw new Error('Bulk fixture requires isolated profile');
const game=parseGames('[Event "Bulk Synthetic"]\n[White "Bulk Synthetic"]\n[Black "Opponent"]\n[Result "*"]\n\n1. e4 e5 *')[0].game;
const e=encodeGame(game),row={headers:game.headers,tokens:e.tokens,comments:e.comments.length?e.comments:null,fen:null,flags:e.flags,plies:game.plyCount()};
const db=new GameDatabase(file);try{db.beginBulk();for(let start=1;start<=100001;start+=1000)db.insertBatch(Array(Math.min(1000,100002-start)).fill(row),start);db.endBulk();}finally{db.close();}
