import type {Cell} from './vision.ts';
import type {SquareCandidates} from './netorient.ts';

/** A weak neural classification may be contradicted by repeated, nearly
 * identical pawn glyphs in this book. Only high-confidence independent boards
 * can supply templates; never propagate a correction as another template. */
export function corroborateScanPawns(cells:Cell[][],fixed:Map<number,string>,candidates:Map<number,SquareCandidates>):void {
 const grids=new Map([...fixed].map(([id,p])=>[id,p.replace(/\d/g,n=>'.'.repeat(+n)).replaceAll('/','').split('')]));
 const templates=[...grids].flatMap(([id,grid])=>grid.flatMap((p,sq)=>{
  const top=candidates.get(id)?.[sq>>3]?.[sq%8]?.[0];
  return /[Pp]/.test(p)&&top?.piece===p&&top.probability>=.94&&cells[id]?.[sq]?.sharp.length ? [{id,sq,p,cell:cells[id][sq]}] : [];
 }));
 for(const [id,grid]of grids){
  let changed=false;
  for(let sq=8;sq<56;sq++){
   const top=candidates.get(id)?.[sq>>3]?.[sq%8]?.[0],cell=cells[id]?.[sq];
   if(!top||top.probability>=.8||!/[NBRQnbrq]/.test(grid[sq])||!cell?.sharp.length)continue;
   const pawn=grid[sq]===grid[sq].toUpperCase()?'P':'p';
   const close=templates.filter(t=>t.id!==id&&t.p===pawn&&t.cell.dark===cell.dark&&t.cell.sharp.length===cell.sharp.length).map(t=>({...t,d:Math.sqrt(cell.sharp.reduce((s,v,k)=>s+(v-t.cell.sharp[k])**2,0)/cell.sharp.length)})).sort((a,b)=>a.d-b.d);
   if(close[0]?.d<.045&&new Set(close.filter(t=>t.d<.065).map(t=>t.id)).size>=3){grid[sq]=pawn;changed=true;}
  }
  if(changed)fixed.set(id,Array.from({length:8},(_,r)=>grid.slice(r*8,r*8+8).join('').replace(/\.+/g,m=>String(m.length))).join('/'));
 }
}
