import crypto from 'node:crypto';
/** Snapshot move paths, positions, turn/number and mainline roles; omit prose. */
export function bookGraphFingerprint(games){
 const records=games.map(game=>{
  const edges=[];
  const walk=(node,trail)=>{for(let i=0;i<node.children.length;i++){const child=node.children[i];edges.push([trail,node.fen,child.san,i===0,child.nags]);walk(child,[...trail,child.san]);}};
  walk(game.root,[]);
  return JSON.stringify({root:game.root.fen,edges:edges.map(e=>JSON.stringify(e)).sort()});
 });
 return crypto.createHash('sha256').update(JSON.stringify(records)).digest('hex');
}
