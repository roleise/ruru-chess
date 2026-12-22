import {parentPort,workerData} from 'node:worker_threads';
import {listFolder} from './fileDialog.ts';

try {
  parentPort!.postMessage({result:listFolder(String(workerData))});
} catch (error) {
  parentPort!.postMessage({error:(error as Error).message});
}
