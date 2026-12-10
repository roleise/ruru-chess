import {Game, type GameNode} from '../../core/game.ts';
import {Position} from '../../core/chess.ts';
import {sourceGameOf,type BookStats} from '../../core/bookparse.ts';
const key=(fen:string)=>fen.split(' ').slice(0,4).join(' ');
const time=(fen:string)=>{const f=fen.split(' ');return f[1]+' '+f[5];};
const nodes=(root:GameNode):GameNode[]=>[root,...root.children.flatMap(nodes)];
const covered=(source:GameNode,target:GameNode):boolean=>source.children.every(c=>target.children.some(t=>t.san===c.san&&covered(c,t)));
/** Preserve the digital game; add independent diagram fragments even if another
 * opening succeeded. A fully covered numbered continuation is not duplicated,
 * including when the image itself misread a piece. */
export function mergeStudyGames(base:Game[],extra:Game[]):{games:Game[]; coveredPlacements:Set<string>} {
 const games=base.filter(g=>g.root.children.length>0),coveredPlacements=new Set<string>();
 for(const source of extra){
  if(!source.root.children.length)continue;
  const all=games.filter(game=>(!sourceGameOf(game)||!sourceGameOf(source)||sourceGameOf(game)===sourceGameOf(source))&&!(sourceGameOf(source)&&!sourceGameOf(game)&&source.root.fen.startsWith('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR '))).flatMap(game=>nodes(game.root).map(node=>({game,node})));
  if(source.root.children.length&&all.some(({node})=>time(node.fen)===time(source.root.fen)&&(key(node.fen)===key(source.root.fen)||nodes(source.root).length>=5)&&covered(source.root,node))){coveredPlacements.add(source.root.fen.split(' ')[0]);continue;}
  const matches=all.filter(({node})=>key(node.fen)===key(source.root.fen));
  if(matches.length===1&&source.root.children[0]?.san===matches[0].node.children[0]?.san){
   // Validate against a clone before mutating a retained game.
   const canCopy=(s:GameNode,fen:string):boolean=>s.children.every(c=>{const p=Position.fromFen(fen),m=p.parseSan(c.san);if(!m||!p.legalMoves().includes(m))return false;p.makeMove(m);return canCopy(c,p.fen());});
   if(canCopy(source.root,matches[0].node.fen)){
    const {game,node}=matches[0];
    const copy=(s:GameNode,t:GameNode)=>{for(const c of s.children){const p=Position.fromFen(t.fen),m=p.parseSan(c.san);const n=game.addMove(t,m,p);if(!n.comment)n.comment=c.comment;if(!n.preComment)n.preComment=c.preComment;n.nags=[...new Set([...n.nags,...c.nags])];copy(c,n);}};
    copy(source.root,node);coveredPlacements.add(source.root.fen.split(' ')[0]);continue;
   }
  }
  games.push(source);
 }
 return {games,coveredPlacements};
}
export function studyStats(games:Game[],template:BookStats):BookStats {
 const stats={...template,games:games.length,moves:0,variations:0,comments:0,nags:0,arrows:0,circles:0};
 for(const game of games)for(const n of nodes(game.root)){if(n.parent)stats.moves++;stats.variations+=Math.max(0,n.children.length-1);stats.comments+=Number(!!n.comment)+Number(!!n.preComment);stats.nags+=n.nags.length;for(const s of n.shapes)s.from===s.to?stats.circles++:stats.arrows++;}
 return stats;
}
export function representedPositions(games:Game[]):Set<string>{return new Set(games.flatMap(g=>nodes(g.root).map(n=>n.fen.split(' ').slice(0,2).join(' '))));}
