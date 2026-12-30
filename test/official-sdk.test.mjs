// Runs BatchBeacon against the PUBLISHED virtax@0.1.27 SDK (npm ci --ignore-scripts).
// Covers: real serveGuestService (gRPC over a unix socket in this folder), real guest.proto Configure/Hook,
// raw method routing, and the official virtax/testing fake control plane. No VM, no KVM, no remote.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,rmSync} from 'node:fs';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {BatchBeacon} from '../src/batchbeacon.mjs';
import {startGuest,createClient} from '../src/virtax-adapter.mjs';
const root=fileURLToPath(new URL('../node_modules/',import.meta.url));
const have=existsSync(root+'virtax/package.json');
const skip=have?false:'official SDK not installed (run npm ci --ignore-scripts)';
const load=p=>import(pathToFileURL(root+p).href);
const enc=new TextEncoder(),dec=new TextDecoder();
const rows=[{group:'north',value:10},{group:'north',value:15},{group:'south',value:5},{group:'south',value:7}];

async function guestClient(grpc,serviceIn,socket){
  const def=serviceIn('virtax/init/guest.proto','virtax.init.Guest');
  const Guest=grpc.makeGenericClientConstructor(def,'Guest');
  const typed=new Guest('unix://'+socket,grpc.credentials.createInsecure());
  const raw=new grpc.Client('unix://'+socket,grpc.credentials.createInsecure());
  const call=(method,bytes)=>new Promise((res,rej)=>raw.makeUnaryRequest(method,b=>Buffer.from(b),b=>new Uint8Array(b),bytes,(e,v)=>e?rej(e):res(v)));
  return {typed,raw,call};
}
test('published SDK exports guest and testing entry points',{skip},async()=>{
  const sdk=await load('virtax/dist/index.js');
  assert.equal(typeof sdk.serveGuestService,'function');
  const t=await load('virtax/dist/testing/index.js');
  assert.equal(typeof t.control,'function');
  assert.equal(JSON.parse(await (await import('node:fs/promises')).readFile(root+'virtax/package.json','utf8')).version,'0.1.27');
});
test('BatchBeacon served by the real SDK guest server over real gRPC',{skip,timeout:30000},async()=>{
  const sdk=await load('virtax/dist/index.js');
  const grpc=await load('@grpc/grpc-js/build/src/index.js');
  const {serviceIn}=await load('virtax/dist/internal/wire.js');
  const dir=fileURLToPath(new URL('./.tmp/',import.meta.url));mkdirSync(dir,{recursive:true});
  const socket=dir+'bb-test.sock';
  const ledger=new BatchBeacon();
  const served=await startGuest(sdk.serveGuestService,ledger,['--extra',socket]);
  const {typed,raw,call}=await guestClient(grpc,serviceIn,socket);
  try{
    // init Configure with machine id and started
    const cfg=await new Promise((res,rej)=>typed.Configure({config:'',machine:'m-test',why:'WHY_STARTED'},(e,v)=>e?rej(e):res(v)));
    assert.equal(cfg.configured,true);
    // config-changed also accepted
    await new Promise((res,rej)=>typed.Configure({config:'{"a":1}',machine:'m-test',why:'WHY_CONFIG_CHANGED'},(e,v)=>e?rej(e):res(v)));
    // raw app methods over the wire, through the adapter's own client encoding
    const channel={unary:(m,b)=>call(m,b)};
    const client=createClient(channel);
    assert.equal((await client.submit({key:'k1',rows})).phase,'queued');
    assert.equal((await client.submit({key:'k1',rows})).phase,'queued');
    const mid=await client.step({key:'k1',limit:2});
    assert.equal(mid.cursor,2);
    const done=await client.step({key:'k1'});
    assert.equal(done.phase,'completed');
    assert.deepEqual(done.result,[{group:'north',count:2,sum:25,min:10,max:15},{group:'south',count:2,sum:12,min:5,max:7}]);
    const ev=await client.events({after:0});
    assert.deepEqual(ev.map(e=>e.kind),['queued','progress','completed']);
    assert.equal((await client.events({after:ev.at(-1).sequence})).length,0);
    assert.equal((await client.cancel({key:'k1'})).phase,'completed');
    // hooks over the real Guest.Hook
    for(const h of ['HOOK_BEFORE_CAPTURE','HOOK_AFTER_START_FROM_POINT','HOOK_AFTER_WAKE']){
      const r=await new Promise((res,rej)=>typed.Hook({moment:h},(e,v)=>e?rej(e):res(v)));assert.equal(r.done,true);
    }
    assert.equal((await client.status({key:'k1'})).phase,'completed');
    // errors cross the wire as gRPC INTERNAL with the message
    await assert.rejects(()=>client.status({key:'nope'}),e=>e.code===grpc.status.INTERNAL&&/unknown job/.test(e.details));
    await assert.rejects(()=>client.submit({key:'k1',rows:[]}),e=>/different input/.test(e.details));
    // unknown method is rejected by the real server (UNIMPLEMENTED)
    await assert.rejects(()=>call('/batchbeacon.Batch/Nope',enc.encode('{}')),e=>e.code===grpc.status.UNIMPLEMENTED);
    // malformed bytes -> error not crash
    await assert.rejects(()=>call('/batchbeacon.Batch/Status',enc.encode('{bad')),e=>e.code===grpc.status.INTERNAL);
    // server still alive afterward
    assert.equal((await client.status({key:'k1'})).phase,'completed');
  }finally{typed.close();raw.close();await served.close();rmSync(socket,{force:true});}
});
test('guest service refuses start without a socket argument (official behavior)',{skip},async()=>{
  const sdk=await load('virtax/dist/index.js');
  await assert.rejects(()=>startGuest(sdk.serveGuestService,new BatchBeacon(),['--flag']),/guest service/);
});
test('official fake control plane: canned guest answer proves the fake does not run our service',{skip,timeout:30000},async()=>{
  const sdk=await load('virtax/dist/index.js');const t=await load('virtax/dist/testing/index.js');
  const c=await t.control();
  try{
    const cl=await sdk.connect({endpoint:'127.0.0.1:'+c.server.port});
    assert.deepEqual((await cl.guestService.list()).map(g=>g.name),['metrics']);
    await assert.rejects(()=>cl.guestService.get('batchbeacon'),/no such guest service/);
    const img=await cl.image.oci('registry.virtax.example/batchbeacon:1');
    const m=await cl.machine.create({from:img});
    const answer=dec.decode(await cl.machine.service(m,'batchbeacon').unary('/batchbeacon.Batch/Status',enc.encode('{"key":"x"}')));
    assert.match(answer,/^answer to \d+ bytes$/); // fake default, not BatchBeacon
  }finally{await c.close();}
});
test('full local path: SDK client -> official fake control wire (Inside.Call relayed) -> real SDK guest server -> BatchBeacon',{skip,timeout:60000},async()=>{
  const sdk=await load('virtax/dist/index.js');const t=await load('virtax/dist/testing/index.js');
  const grpc=await load('@grpc/grpc-js/build/src/index.js');
  const dir=fileURLToPath(new URL('./.tmp/',import.meta.url));mkdirSync(dir,{recursive:true});
  const socket=dir+'bb-relay.sock';
  const served=await startGuest(sdk.serveGuestService,new BatchBeacon(),[socket]);
  const raw=new grpc.Client('unix://'+socket,grpc.credentials.createInsecure());
  const forward=(m,b)=>new Promise((res,rej)=>raw.makeUnaryRequest(m,x=>Buffer.from(x),x=>new Uint8Array(x),b,(e,v)=>e?rej(e):res(v)));
  const seen=[];
  const relay=call=>new Promise(resolve=>{
    call.sendMetadata(new grpc.Metadata());
    let method,parts=[];
    call.on('data',r=>{if(r.start){method=r.start.method;seen.push(r.start.service);}else if(r.chunk)parts.push(Buffer.from(r.chunk.bytes));});
    call.on('end',async()=>{try{call.write({bytes:await forward(method,new Uint8Array(Buffer.concat(parts)))});}catch(e){call.emit('error',{code:e.code,details:e.details,metadata:new grpc.Metadata()});}resolve();});
  });
  const c=await t.control({handlers:{'Inside.Call':relay}});
  try{
    const cl=await sdk.connect({endpoint:'127.0.0.1:'+c.server.port});
    const img=await cl.image.oci('registry.virtax.example/batchbeacon:1');
    const m=await cl.machine.create({from:img});
    const client=createClient(cl.machine.service(m,'batchbeacon'));
    await client.submit({key:'r1',rows});
    await client.step({key:'r1',limit:3});
    const done=await client.step({key:'r1'});
    assert.equal(done.phase,'completed');
    assert.deepEqual(done.result,[{group:'north',count:2,sum:25,min:10,max:15},{group:'south',count:2,sum:12,min:5,max:7}]);
    assert.deepEqual((await client.events({after:0})).map(e=>e.kind),['queued','progress','completed']);
    assert.ok(seen.length===4&&seen.every(x=>x==='batchbeacon'));
  }finally{await c.close();raw.close();await served.close();rmSync(socket,{force:true});}
});
