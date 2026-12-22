/** ChessRoller's observable FEN syntax validation; this does not assert chess legality. */
export function validFenSyntax(fen:string):boolean {
 if(!fen || fen!==fen.trim())return false;
 const fields=fen.split(/ +/);if(fields.length!==1&&fields.length!==6)return false;
 const ranks=fields[0].split('/');if(ranks.length!==8)return false;
 for(const row of ranks){if(!/^[1-8pnbrqkPNBRQK]+$/.test(row)||/[1-8]{2}/.test(row))return false;let n=0;for(const c of row)n+=/[1-8]/.test(c)?Number(c):1;if(n!==8)return false;}
 if(fields.length===1)return true;
 const [,turn,castle,ep,half,full]=fields;
 if(turn!=='w'&&turn!=='b')return false;
 if(castle!=='-'){
  if(!/^[KQA-H]{0,2}[kqa-h]{0,2}$/.test(castle)||!castle||new Set(castle).size!==castle.length)return false;
 }
 if(ep!=='-'&&!new RegExp(`^[a-h]${turn==='w'?'6':'3'}$`).test(ep))return false;
 // The reference validator reads a base-ten integer prefix in both counters.
 const halfmove = Number.parseInt(half, 10);
 const fullmove = Number.parseInt(full, 10);
 if (!(halfmove >= 0 && fullmove >= 1)) return false;
 return true;
}
