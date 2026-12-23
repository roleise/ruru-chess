import {buildSemanticIndex,embeddingConfig,defaultEmbeddingModel,defaultEmbeddingEndpoint} from './semantic-tools.mjs';
const output=process.argv[2];
const config=embeddingConfig()??(output?{indexFile:output,endpoint:defaultEmbeddingEndpoint,model:defaultEmbeddingModel}:null);
if(!config){console.error('Usage: node build-chess-semantic-index.mjs <index.json> (or configure RURU_CHESS_EMBEDDING_INDEX)');process.exitCode=1;}
else console.log(await buildSemanticIndex(config,{onProgress:(n,total)=>console.log(`Embedded ${n}/${total}`)}));
