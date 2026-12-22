import {parentPort} from 'node:worker_threads';
import {discoverEngines} from './engine.ts';

parentPort!.postMessage(discoverEngines());
