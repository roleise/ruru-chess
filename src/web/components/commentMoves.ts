import { BLACK, WHITE } from '../../core/chess.ts';
import type { GameNode } from '../../core/game.ts';

export interface CommentMoveLink { start:number; end:number; base:GameNode; move:number }

/** A numbered comment move is interactive only when the comment's own position
 * or the user's current continuation supplies the exact move number and side.
 * Nothing is inferred across missing moves. */
export function commentMoveLinks(text:string,anchor:GameNode,current:GameNode):CommentMoveLink[] {
  const german=/\b(?:der|die|das|und|schwarz|weiß|weiss|mit|springer|läufer|turm|dame)\b/iu.test(text);
  const pieces:Record<string,string>={D:'Q',T:'R',L:'B',S:'N'};
  let descends=false;for(let n:GameNode|null=current;n;n=n.parent)if(n===anchor){descends=true;break;}
  const bases=descends&&current!==anchor?[anchor,current]:[anchor];
  const result:CommentMoveLink[]=[];
  const re=/(?<![\p{L}\d_])(\d{1,3})\s*(\.{1,4}|…)\s*,?\s*((?:[O0][-–][O0](?:[-–][O0])?|[KQRBNDTSL]?[a-h]?[1-8]?[x×]?[a-h][1-8](?:=?[QRBN])?)[+#?!]*)/gu;
  for(const match of text.matchAll(re)){
    const number=Number(match[1]),turn=match[2]==='…'||match[2].length>1?BLACK:WHITE;
    let san=match[3].replace(/×/g,'x').replace(/–/g,'-').replace(/0/g,'O');
    if(/^[DTSL]/.test(san)){if(!german)continue;san=pieces[san[0]]+san.slice(1);}
    const candidates=bases.flatMap(base=>{
      const pos=base.position();if(pos.fullmove!==number||pos.turn!==turn)return [];
      const move=pos.parseSan(san);if(!move)return [];
      // Do not infer missing captures, checks or an ambiguous origin from text.
      const canonical=pos.san(move).replace(/[+#?!]+$/,'');
      if(canonical!==san.replace(/[+#?!]+$/,''))return [];
      return [{base,move}];
    });
    if(candidates.length!==1)continue;
    result.push({start:match.index!,end:match.index!+match[0].length,...candidates[0]});
  }
  return result;
}
