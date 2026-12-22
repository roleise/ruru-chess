/** Wait only for automatic index work; never cancel or wait for a competing write. */
export async function waitForBackgroundIndex(getBusy:()=>{kind:string}|undefined, options:{timeoutMs?:number;pollMs?:number;now?:()=>number;sleep?:(ms:number)=>Promise<void>}={}):Promise<void>{
 const now=options.now??Date.now,sleep=options.sleep??(ms=>new Promise<void>(resolve=>setTimeout(resolve,ms))),deadline=now()+(options.timeoutMs??15000);
 for(;;){const job=getBusy();if(!job)return;if(job.kind!=='index')throw new Error('Target database is busy with another operation');if(now()>=deadline)throw new Error('Target database index is still running');await sleep(options.pollMs??50);}
}
