/** Resolve the host-configured Syzygy directory, or isolated test fixtures. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {Library} from '../src/server/library.ts';

export function isolatedTablebaseDir(lib:Library,native=false):string {
 const ui=(lib.settings.ui??{}) as Record<string,unknown>;
 const managed=process.env.RURU_MCP_MANAGED_SAVE==='1'&&Boolean(process.env.RURU_MCP_TABLEBASE_DIR);
 const configured=managed?process.env.RURU_MCP_TABLEBASE_DIR:ui.mcpTablebasePath;
 if(typeof configured!=='string'||!path.isAbsolute(configured)||configured.includes(path.delimiter))throw new Error('No local Syzygy directory configured');
 const home=fs.realpathSync(os.homedir()),dir=fs.realpathSync(configured);
 if((!native&&!fs.existsSync(path.join(home,'.ruru-mcp-isolated-test')))||(!native&&!managed&&!dir.startsWith(home+path.sep))||!fs.statSync(dir).isDirectory()||dir.includes(path.delimiter))throw new Error('Invalid Syzygy directory');
 // Stockfish searches each directory in SyzygyPath non-recursively. Include immediate
 // subdirectories that contain tables, such as a separate six-piece DTZ directory.
 const directories=[dir,...fs.readdirSync(dir,{withFileTypes:true}).filter(entry=>entry.isDirectory()).map(entry=>path.join(dir,entry.name))];
 const paths:string[]=[];
 let foundWdl=false;
 for(const folder of directories){
  const files=fs.readdirSync(folder).filter(name=>/\.rtb[wz]$/i.test(name));
  if(!files.length)continue;
  if(folder.includes(path.delimiter)||fs.realpathSync(folder)!==folder)throw new Error('Unsafe tablebase directory');
  for(const name of files){
   const file=path.join(folder,name),stat=fs.lstatSync(file);
   if(stat.isSymbolicLink()||!stat.isFile()||!fs.realpathSync(file).startsWith(folder+path.sep))throw new Error('Unsafe tablebase file');
   if(/\.rtbw$/i.test(name))foundWdl=true;
  }
  paths.push(folder);
 }
 if(!foundWdl)throw new Error('No WDL tablebase files found');
 return paths.join(path.delimiter);
}
