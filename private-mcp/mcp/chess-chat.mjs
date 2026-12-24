/** Optional local Chat Completions endpoint for the two managed chess assistants. */
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {pathToFileURL} from 'node:url';
import {readIntent, normalizeCalls, unpack, finalAnswer} from './chess-answers.mjs';

const upstream = 'http://127.0.0.1:8000';
const messageText = message => typeof message?.content==='string' ? message.content :
  Array.isArray(message?.content) ? message.content.filter(p=>p.type==='text').map(p=>p.text).join('\n') : '';

// A follow-up may select a candidate only from the immediately preceding turn.
function selectedPlayer(messages,index) {
  const prior=messages.slice(0,index);
  const start=prior.findLastIndex(m=>m.role==='user');
  if (start<0) return null;
  const previous=readIntent(messageText(prior[start]));
  if (previous?.kind!=='search') return null;
  const history=prior.slice(start+1);
  const result=history.findLast(m=>m.role==='tool' && unpack(m.content)?.ambiguousPlayer);
  if (!result) return null;
  const data=unpack(result.content);
  const input=messageText(messages[index]).trim().replace(/^(?:bitte |nimm |ich meine )+/i,'').replace(/[.!]$/,'');
  const chosen=/^(?:Nr[.]? )?([1-9]\d*)$/i.exec(input);
  const player=chosen ? data.candidates[Number(chosen[1])-1] : data.candidates.find(x=>x.toLowerCase()===input.toLowerCase());
  if (!player) return null;
  const call=history.flatMap(m=>m.tool_calls??[]).find(c=>c.id===result.tool_call_id);
  if (!call) return null;
  const given=JSON.parse(call.function.arguments);
  const selection=given.arguments??given;
  selection[data.ambiguousField==='opponent'?'opponent':'player']=player;
  return {...previous,player:selection.player,selection};
}

export function turn(body) {
  const messages = body.messages ?? [];
  const index = messages.findLastIndex(m=>m.role==='user');
  const tools=body.tools??[];
  const assistant=tools.find(t=>/^mcp__(ruruchess|chessroller)__getGameSegment_/i.test(t.function?.name));
  if (index<0 || !assistant || !tools.some(t=>/^mcp__(ruruchess|chessroller)__searchDatabaseGames_/i.test(t.function?.name))) return null;
  const intent=readIntent(messageText(messages[index])) ?? selectedPlayer(messages,index);
  const history=messages.slice(index+1);
  const responses=history.filter(m=>m.role==='tool');
  const calls=history.flatMap(m=>m.tool_calls??[]);
  const protectedCalls=calls.filter(c=>/^call_[a-f0-9]{32}_\d+$/.test(c.id));
  if (protectedCalls.length && responses.length && intent) {
    const results=protectedCalls.map(c=>unpack(responses.find(m=>m.tool_call_id===c.id)?.content));
    return {answer:finalAnswer(intent,results)};
  }
  // An ambiguous composite result is terminal, even for searches without an explicit count.
  const ambiguity=responses.map(m=>unpack(m.content)).find(r=>r?.ambiguousPlayer || r?.unresolvedPlayer);
  if (ambiguity) return {answer:finalAnswer({kind:'search'},[ambiguity])};
  if (!intent || responses.length) return null;
  if (intent.kind==='search' && (intent.limit<1 || intent.limit>30)) return {answer:'Bitte gib eine Anzahl von 1 bis 30 Partien pro Suche an.'};
  return {intent,tools,user:messages[index]};
}

function respond(res, body, message, original={}) {
  const id=original.id??'chatcmpl-'+randomUUID();
  const base={id,created:original.created??Math.floor(Date.now()/1000),model:body.model};
  const reason=message.tool_calls?'tool_calls':'stop';
  if (!body.stream) {
    res.writeHead(200,{'Content-Type':'application/json'});
    return res.end(JSON.stringify({...base,object:'chat.completion',choices:[{index:0,message,finish_reason:reason}],usage:original.usage}));
  }
  res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});
  const write=(delta,finish_reason=null)=>res.write('data: '+JSON.stringify({...base,object:'chat.completion.chunk',choices:[{index:0,delta,finish_reason}]})+'\n\n');
  write({role:'assistant',content:''});
  if (message.tool_calls) write({tool_calls:message.tool_calls.map((c,index)=>({...c,index}))});
  else write({content:message.content});
  write({},reason);
  if (body.stream_options?.include_usage && original.usage) res.write('data: '+JSON.stringify({...base,object:'chat.completion.chunk',choices:[],usage:original.usage})+'\n\n');
  res.end('data: [DONE]\n\n');
}

export function server() {
  return createServer(async (req,res)=>{
    const controller=new AbortController();
    res.on('close',()=>{if(!res.writableEnded)controller.abort();});
    try {
      if (!['/v1/models','/v1/chat/completions'].includes(req.url) || !['GET','POST'].includes(req.method)) {res.writeHead(404);return res.end();}
      const chunks=[];
      let size=0;
      for await (const chunk of req) {
        size+=chunk.length;
        if(size>32*1024*1024){res.writeHead(413);return res.end();}
        chunks.push(chunk);
      }
      const raw=Buffer.concat(chunks);
      const body=raw.length ? JSON.parse(raw.toString()) : null;
      const decision=body && req.url==='/v1/chat/completions' ? turn(body) : null;
      if (decision?.answer) return respond(res,body,{role:'assistant',content:decision.answer});
      if (decision?.intent?.selection) {
        const calls=normalizeCalls(decision.intent,[],decision.tools,randomUUID().replaceAll('-',''));
        if (calls) return respond(res,body,{role:'assistant',content:null,tool_calls:calls});
      }
      const headers={'Content-Type':'application/json'};
      if(req.headers.authorization) headers.authorization=req.headers.authorization;
      const guarded=decision?.intent;
      const input=guarded ? {...body,stream:false} : null;
      if(input) {
        // Only the requested read tool needs to be in the model context.
        const suffix=guarded.kind==='segment'?'getGameSegment':'searchDatabaseGames';
        input.tools=decision.tools.filter(t=>t.function?.name?.includes('__'+suffix+'_'));
        input.messages=[{role:'system',content:'Wähle das angebotene Schachwerkzeug für diese einzelne Leseanfrage. Übernimm Datenbank, Spielernamen und Filter exakt. Weiß und Schwarz als Spalten sind keine Farbfilter. Kein weiterer Text.'},decision.user];
        input.tool_choice='auto';
        delete input.stream_options;
      }
      const response=await fetch(upstream+req.url,{method:req.method,headers,body:input?JSON.stringify(input):raw.length?raw:undefined,signal:controller.signal,redirect:'error'});
      if (!guarded || !response.ok) {
        res.writeHead(response.status,{'Content-Type':response.headers.get('content-type')??'application/json'});
        return await pipeline(Readable.fromWeb(response.body),res);
      }
      const original=await response.json();
      const message=original.choices?.[0]?.message;
      if(!message) throw Error('Missing completion');
      const calls=normalizeCalls(guarded,message.tool_calls??[],decision.tools,randomUUID().replaceAll('-',''));
      if (!calls) return respond(res,body,{role:'assistant',content:'Bitte gib die Datenbank und den vollständigen Spielernamen an.'},original);
      return respond(res,body,{role:'assistant',content:null,tool_calls:calls},original);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (res.headersSent) return res.destroy();
      res.writeHead(502,{'Content-Type':'application/json'});
      res.end(JSON.stringify({error:{message:'Lokale Schachanfrage konnte nicht verarbeitet werden.',type:'local_error'}}));
    }
  });
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  server().listen(Number(process.env.RURU_CHESS_CHAT_PORT??29175),'127.0.0.1');
}
