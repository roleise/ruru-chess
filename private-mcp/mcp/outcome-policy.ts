/** Test heuristic: a large losing score with tablebase hits is not a root-position WDL proof. */
export type OutcomeLine={cp:number|null;mate:number|null;tbhits?:number;depth:number;bound:string};
export function likelyEngineLoss(line:OutcomeLine|null|undefined,engine:'white'|'black'):boolean {
 if(!line||!Number.isSafeInteger(line.tbhits)||line.tbhits!<1||!Number.isSafeInteger(line.depth)||line.depth<1||line.bound)return false;
 if(line.mate!==null&&!Number.isSafeInteger(line.mate))return false;
 if(line.cp!==null&&!Number.isFinite(line.cp))return false;
 const white=line.mate!==null?(line.mate>0?Infinity:line.mate<0?-Infinity:0):line.cp;
 if(white===null)return false;
 const score=engine==='white'?white:-white;return score<=-19500;
}
