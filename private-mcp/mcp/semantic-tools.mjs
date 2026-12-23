/** Optional local embedding index for chess-tool discovery. Never invokes a tool. */
import {createHash} from 'node:crypto';
import {readFile,writeFile,mkdir,rename,stat} from 'node:fs/promises';
import {dirname} from 'node:path';
import {chessVocabulary} from './chess-vocabulary.mjs';

export const defaultEmbeddingModel='mlx-community--Qwen3-Embedding-0.6B-8bit';
export const defaultEmbeddingEndpoint='http://127.0.0.1:8000/v1/embeddings';
const queryInstruction='Instruct: Retrieve a semantically equivalent phrase in the same language.\nQuery: ';
const formatVersion=1;
const maxFileBytes=16*1024*1024;
export const corpus=Object.entries(chessVocabulary).flatMap(([name,phrases])=>[name.replaceAll('_',' '),...phrases].map(phrase=>({name,phrase})));
const digest=value=>createHash('sha256').update(value).digest('hex');
export const corpusDigest=digest(JSON.stringify(corpus));
function localEndpoint(value){
  const url=new URL(value);
  if(url.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.username||url.password||url.pathname!=='/v1/embeddings'||url.search||url.hash)throw Error('Embedding endpoint must be local HTTP /v1/embeddings.');
  return url.href;
}
function normalize(vector){
  if(!Array.isArray(vector)||!vector.length||!vector.every(Number.isFinite))throw Error('Invalid embedding vector.');
  const norm=Math.sqrt(vector.reduce((s,v)=>s+v*v,0));
  if(!Number.isFinite(norm)||norm===0)throw Error('Invalid embedding norm.');
  return Float32Array.from(vector,v=>v/norm);
}
export function embeddingConfig(env=process.env){
  if(!env.RURU_CHESS_EMBEDDING_INDEX)return null;
  return {indexFile:env.RURU_CHESS_EMBEDDING_INDEX,endpoint:env.RURU_CHESS_EMBEDDING_URL||defaultEmbeddingEndpoint,model:env.RURU_CHESS_EMBEDDING_MODEL||defaultEmbeddingModel};
}
async function embed(inputs,config,{fetcher=fetch,timeoutMs=12000}={}){
  const response=await fetcher(localEndpoint(config.endpoint),{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},body:JSON.stringify({model:config.model,input:inputs}),signal:AbortSignal.timeout(timeoutMs)});
  if(!response.ok){const error=Error('Local embedding HTTP '+response.status);error.retryable=[429,500,502,503,504].includes(response.status);throw error;}
  const data=(await response.json()).data;
  if(!Array.isArray(data)||data.length!==inputs.length)throw Error('Unexpected embedding response length.');
  const sorted=[...data].sort((a,b)=>a.index-b.index);
  if(sorted.some((row,i)=>row.index!==i))throw Error('Unexpected embedding response indices.');
  return sorted.map(row=>normalize(row.embedding));
}
export async function buildSemanticIndex(config,{batchSize=32,fetcher=fetch,onProgress=()=>{}}={}){
  if(!config?.indexFile||!config.model)throw Error('Index destination and model required.');
  if(!Number.isInteger(batchSize)||batchSize<1||batchSize>64)throw Error('Invalid batch size.');
  let dimension,packed;
  for(let offset=0;offset<corpus.length;offset+=batchSize){
    const batch=corpus.slice(offset,offset+batchSize);
    const vectors=await embed(batch.map(row=>row.phrase),config,{fetcher,timeoutMs:60000});
    if(!dimension){dimension=vectors[0].length;if(dimension>8192)throw Error('Embedding dimension too large.');packed=Buffer.alloc(corpus.length*dimension*4);}
    for(let i=0;i<vectors.length;i++){
      if(vectors[i].length!==dimension)throw Error('Embedding dimensions differ.');
      for(let j=0;j<dimension;j++)packed.writeFloatLE(vectors[i][j],((offset+i)*dimension+j)*4);
    }
    onProgress(Math.min(offset+batch.length,corpus.length),corpus.length);
  }
  const payload={formatVersion,model:config.model,corpusDigest,rows:corpus.length,dimension,vectorDigest:digest(packed),vectors:packed.toString('base64')};
  await mkdir(dirname(config.indexFile),{recursive:true});
  const temp=config.indexFile+'.'+process.pid+'.new';
  await writeFile(temp,JSON.stringify(payload),{mode:0o600});await rename(temp,config.indexFile);
  return {model:config.model,rows:corpus.length,dimension,corpusDigest};
}
async function readSemanticIndex(config){
  if((await stat(config.indexFile)).size>maxFileBytes)throw Error('Embedding index too large.');
  const data=JSON.parse(await readFile(config.indexFile,'utf8'));
  if(data.formatVersion!==formatVersion||data.model!==config.model||data.corpusDigest!==corpusDigest||data.rows!==corpus.length||!Number.isInteger(data.dimension)||data.dimension<1||data.dimension>8192)throw Error('Embedding index must be rebuilt.');
  const bytes=Buffer.from(data.vectors,'base64');
  if(bytes.length!==data.rows*data.dimension*4||digest(bytes)!==data.vectorDigest)throw Error('Embedding index checksum mismatch.');
  const values=new Float32Array(data.rows*data.dimension);
  for(let i=0;i<values.length;i++){values[i]=bytes.readFloatLE(i*4);if(!Number.isFinite(values[i]))throw Error('Invalid index vector.');}
  return {dimension:data.dimension,values};
}
/** Per gateway instance. Shared file makes the embeddings reusable by both programs. */
export function createSemanticSearch(config=embeddingConfig(),options={}){
  if(!config)return null;
  let loaded;
  return async query=>{
    const text=String(query??'').trim();
    if(!text||text.length>1024)throw Error('Embedding query must contain 1–1024 characters.');
    if(!loaded)loaded=await readSemanticIndex(config);
    // Two query views and the three best matching phrases per intent reduce
    // accidental matches to one overly broad phrase.
    let vectors;
    try{vectors=await embed([text,queryInstruction+text],config,options);}catch(error){
      if(!error.retryable)throw error;
      await new Promise(resolve=>setTimeout(resolve,200));
      vectors=await embed([text,queryInstruction+text],config,options);
    }
    if(vectors.some(vector=>vector.length!==loaded.dimension))throw Error('Embedding model dimension changed.');
    const aggregate=new Map();
    for(const vector of vectors){
      const top=new Map();
      for(let row=0;row<corpus.length;row++){
        let similarity=0;const offset=row*loaded.dimension;
        for(let j=0;j<vector.length;j++)similarity+=vector[j]*loaded.values[offset+j];
        const name=corpus[row].name;const scores=top.get(name)??[];
        scores.push(similarity);scores.sort((a,b)=>b-a);if(scores.length>3)scores.pop();top.set(name,scores);
      }
      for(const [name,scores] of top)aggregate.set(name,(aggregate.get(name)??0)+scores.reduce((a,b)=>a+b,0)/scores.length/vectors.length);
    }
    return aggregate;
  };
}
