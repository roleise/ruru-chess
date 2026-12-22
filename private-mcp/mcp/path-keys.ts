/** Encode zero-based Ruru child indices as ChessRoller-compatible variation paths. */
export function referencePathKey(indices:readonly number[]):string {
 const parts:number[]=[];
 for(const index of indices){
  if(!Number.isSafeInteger(index)||index<0)throw new Error('Invalid child index');
  if(index===0){
   if(parts.length&&parts[parts.length-1]>0)parts[parts.length-1]++;
   else parts.push(1);
  }else parts.push(-index);
 }
 return parts.join(',');
}

/** Resolve each path component against the current tree rather than trusting stale keys. */
export function pathIndices(key:string):number[] {
 if(key==='')return [];
 if(!/^-?[1-9]\d*(,-?[1-9]\d*)*$/.test(key))throw new Error('Invalid pathKey');
 const result:number[]=[];
 for(const part of key.split(',')){
  const value=Number(part);
  if(!Number.isSafeInteger(value)||Math.abs(value)>4096)throw new Error('Invalid pathKey');
  if(value<0)result.push(-value);
  else for(let i=0;i<value;i++)result.push(0);
  if(result.length>4096)throw new Error('Invalid pathKey');
 }
 return result;
}
