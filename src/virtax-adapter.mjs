// Adapter between BatchBeacon and the Virtax guest-service contract (GuestServiceContract + raw unary methods).
// Verified against the published `virtax` SDK in test/official-sdk.test.mjs; real-VM behavior is reported by the e2e workflow.
import {randomUUID} from 'node:crypto';
const encoder=new TextEncoder();
const decoder=new TextDecoder('utf-8',{fatal:true});
export const methodNames=Object.freeze({
  submit:'/batchbeacon.Batch/Submit',status:'/batchbeacon.Batch/Status',step:'/batchbeacon.Batch/Step',
  cancel:'/batchbeacon.Batch/Cancel',events:'/batchbeacon.Batch/Events',retune:'/batchbeacon.Batch/Retune',info:'/batchbeacon.Batch/Info'});
const names=methodNames;
const HOOKS=['before-capture','after-start-from-point','after-wake'];
export function createGuest(ledger,{now=Date.now,pid=process.pid}={}) {
  // One identity per guest process. A VM fork or wake continues the same process, so these stay equal there.
  const meta={bootId:randomUUID(),startedAt:now(),machine:null,why:null,configs:0,hooks:[]};
  const functions={
    submit:x=>ledger.submit(x),status:x=>ledger.status(x.key),step:x=>ledger.step(x.key,x.limit),
    cancel:x=>ledger.cancel(x.key),events:x=>ledger.events(x.after??0),retune:x=>ledger.retune(x.key,x.transform),
    info:()=>({bootId:meta.bootId,pid,startedAt:meta.startedAt,now:now(),machine:meta.machine,why:meta.why,configs:meta.configs,
      hooks:meta.hooks.slice(),jobs:ledger.jobCount(),node:process.version,arch:process.arch,persistence:'memory'})};
  const methods=Object.fromEntries(Object.entries(functions).map(([name,fn])=>[names[name],async bytes=>{
    if (!(bytes instanceof Uint8Array)||bytes.byteLength>2_000_000) throw new Error('invalid or oversized request');
    return encoder.encode(JSON.stringify(fn(bytes.byteLength?JSON.parse(decoder.decode(bytes)):{})));
  }]));
  const contract={
    async init({machine,why}) {
      if(typeof machine!=='string'||!['started','config-changed'].includes(why)) throw new Error('invalid guest initialization');
      meta.machine=machine;meta.why=why;meta.configs++;ledger.resume();
    },
    async hook({moment}) {
      // Synchronous transactions cannot be interrupted by a JS hook; the original keeps running after capture.
      if(!HOOKS.includes(moment)) throw new Error('unknown hook');
      meta.hooks.push({moment,at:now()});if(meta.hooks.length>50) meta.hooks.shift();
      if(moment!=='before-capture') ledger.resume();
    }
  };
  return {contract,methods,meta};
}
export function createClient(channel) {
  return Object.fromEntries(Object.entries(names).map(([name,method])=>[name,async (request={})=>JSON.parse(decoder.decode(await channel.unary(method,encoder.encode(JSON.stringify(request)))))]));
}
export async function startGuest(serveGuestService,ledger,args) {
  const {contract,methods}=createGuest(ledger);
  return serveGuestService(contract,{args,methods});
}
