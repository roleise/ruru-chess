/** Explicit catalogue supplied by the owning Ruru instance. Sources are read-only. */
import fs from 'node:fs';
import path from 'node:path';
export type CatalogueEntry = {id:string;name:string;file:string;kind:string;category?:string|null;role?:string|null};
export function loadCatalogue(home:string,empty=false) {
 const manifest=path.join(home,'.ruru-mcp-catalogue.json');
 const entries=new Map<string,CatalogueEntry>();
 const registeredPaths=new Map<string,string>();
 function replace(rows:unknown) {
  const next=new Map<string,CatalogueEntry>();
  const nextPaths=new Map<string,string>();
  if(!Array.isArray(rows))throw new Error('Invalid Ruru catalogue');
  for(const row of rows) {
   if(!row||typeof row.id!=='string'||!row.id||typeof row.name!=='string'||typeof row.file!=='string'||!path.isAbsolute(row.file)||next.has(row.id))throw new Error('Invalid Ruru catalogue entry');
   // Missing/removable sources remain discoverable, but cannot be opened.
   const registered=path.resolve(row.file);
   let file=registered;
   if(registeredPaths.get(row.id)===registered)file=entries.get(row.id)!.file;
   else try{file=fs.realpathSync(file);}catch{}
   nextPaths.set(row.id,registered);
   next.set(row.id,{id:row.id,name:row.name,file,kind:String(row.kind??'user'),...(typeof row.category==='string'||row.category===null?{category:row.category}:{}),...(typeof row.role==='string'||row.role===null?{role:row.role}:{})});
  }
  entries.clear();registeredPaths.clear();
  for(const [id,entry] of next){entries.set(id,entry);registeredPaths.set(id,nextPaths.get(id)!);}
 }
 if(!empty&&fs.existsSync(manifest))replace(JSON.parse(fs.readFileSync(manifest,'utf8')));
 function resolve(id:string) {
  const entry=entries.get(id);if(!entry)throw new Error('Unknown Ruru source database');
  const file=fs.realpathSync(entry.file);
  if(file!==entry.file||!fs.statSync(file).isFile())throw new Error('Ruru database source changed; restart the MCP server');
  return file;
 }
 return {entries,replace,resolve,available(id:string){try{resolve(id);return true;}catch{return false;}}};
}
