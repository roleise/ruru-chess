import {parentPort,workerData} from 'node:worker_threads';
import {openReadSnapshot} from './read-snapshot.ts';
import {searchGames} from './search.ts';
let message:{ok:boolean;result?:ReturnType<typeof searchGames>;error?:string};
let snapshot:ReturnType<typeof openReadSnapshot>|null=null;
try {snapshot=openReadSnapshot(String(workerData.file),String(workerData.tempDir));const result=searchGames(snapshot.db,workerData.args);snapshot.verify();message={ok:true,result};}
catch(e){message={ok:false,error:(e as Error).message};}
finally{snapshot?.close();}
parentPort!.postMessage(message);
