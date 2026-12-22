/** Read a stable SQLite snapshot without opening or creating sidecars beside the source. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {GameDatabase} from '../src/server/db/store.ts';
function signature(file:string):string|null {
 try{const x=fs.lstatSync(file,{bigint:true});if(!x.isFile()||x.isSymbolicLink())throw new Error('Unsafe database sidecar');return [x.dev,x.ino,x.size,x.mtimeNs,x.ctimeNs].join(':');}
 catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return null;throw e;}
}
export function openReadSnapshot(source:string,providedDir?:string){
 const wal=source+'-wal',initialFile=signature(source),initialWal=signature(wal);if(!initialFile)throw new Error('Database not found');
 let tempDir:string|null=null,ownTemp=false,db:GameDatabase;
 try{
  if(initialWal){
   tempDir=providedDir??fs.mkdtempSync(path.join(os.tmpdir(),'ruru-mcp-read-'));ownTemp=!providedDir;const copy=path.join(tempDir,'snapshot.kbdb');let stable=false;
   for(let i=0;i<3;i++){
    const before=[signature(source),signature(wal)];if(!before[0])throw new Error('Database disappeared');
    fs.copyFileSync(source,copy);try{fs.unlinkSync(copy+'-wal');}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
    if(before[1])fs.copyFileSync(wal,copy+'-wal');
    const after=[signature(source),signature(wal)];if(JSON.stringify(before)===JSON.stringify(after)){stable=true;break;}
   }
   if(!stable)throw new Error('Database changed while preparing read-only snapshot');db=new GameDatabase(copy,{reader:true});
  }else db=new GameDatabase(source,{reader:true,immutable:true});
 }catch(e){if(tempDir&&ownTemp)fs.rmSync(tempDir,{recursive:true,force:true});throw e;}
 return {db,verify(){if(!initialWal&&(signature(source)!==initialFile||signature(wal)!==initialWal))throw new Error('Database changed during immutable read');},close(){try{db.close();}finally{if(tempDir&&ownTemp)fs.rmSync(tempDir,{recursive:true,force:true});}}};
}
