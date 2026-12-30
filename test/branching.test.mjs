import test from 'node:test';
import assert from 'node:assert/strict';
import {BatchBeacon} from '../src/batchbeacon.mjs';
import {createGuest,createClient} from '../src/virtax-adapter.mjs';
import {makeRows,referenceAggregate} from '../e2e/dataset.mjs';
const rows=makeRows(200);
const run=(transform,at=100,work=0)=>{const b=new BatchBeacon();b.submit({key:'j',rows,work});while(b.status('j').cursor<at)b.step('j',Math.min(50,at-b.status('j').cursor));if(transform)b.retune('j',transform);while(b.status('j').phase!=='completed')b.step('j',50);return b;};
test('retune only affects records not yet processed and matches an independent aggregation',()=>{
  for(const t of [{kind:'clamp',min:0,max:100},{kind:'scale',factor:1.5},{kind:'offset',add:3}])
    assert.deepEqual(run(t).status('j').result,referenceAggregate(rows,100,t));
});
test('snapshot taken mid-batch continues to the same digest as an uninterrupted run (fork model)',()=>{
  const a=new BatchBeacon();a.submit({key:'j',rows});a.step('j',100);
  const copyA=new BatchBeacon({snapshot:a.snapshot()});
  a.step('j',100);copyA.step('j',100);
  assert.equal(a.status('j').digest,copyA.status('j').digest);
  assert.deepEqual(a.status('j').result,copyA.status('j').result);
  assert.equal(a.status('j').digest,run(null,100).status('j').digest);
});
test('digest changes when a transform differs and is independent of work rounds',()=>{
  const id=run(null).status('j'),cl=run({kind:'clamp',min:0,max:50}).status('j'),w=run(null,100,20).status('j');
  assert.notEqual(id.digest,cl.digest);assert.equal(id.digest,w.digest);assert.equal(w.workUnits,200*20);assert.equal(id.workUnits,0);
});
test('retune records the segment boundary and is refused on finished jobs',()=>{
  const b=run({kind:'scale',factor:2});const st=b.status('j');
  assert.deepEqual(st.applied.map(x=>[x.from,x.transform.kind]),[[0,'identity'],[100,'scale']]);
  assert.throws(()=>b.retune('j',{kind:'identity'}),/finished/);
  assert.equal(b.events().filter(e=>e.kind==='retuned').length,1);
});
test('transform and work validation',()=>{
  const b=new BatchBeacon();
  assert.throws(()=>b.submit({key:'a',rows,transform:{kind:'nope'}}),/unknown transform/);
  assert.throws(()=>b.submit({key:'a',rows,transform:{kind:'scale',factor:0}}),/scale/);
  assert.throws(()=>b.submit({key:'a',rows,transform:{kind:'clamp',min:5,max:1}}),/clamp/);
  assert.throws(()=>b.submit({key:'a',rows,work:-1}),/work/);
  b.submit({key:'a',rows,transform:{kind:'scale',factor:2}});
  assert.equal(b.submit({key:'a',rows,transform:{kind:'scale',factor:2}}).phase,'queued');
  assert.throws(()=>b.submit({key:'a',rows}),/different input/);
});
test('retune at cursor 0 keeps resubmit idempotent',()=>{
  const b=new BatchBeacon();b.submit({key:'a',rows});b.retune('a',{kind:'scale',factor:2});
  assert.equal(b.submit({key:'a',rows}).phase,'queued');
});
test('info reports one identity per guest process and records hooks and init',async()=>{
  const {contract,methods,meta}=createGuest(new BatchBeacon(),{pid:77});
  const client=createClient({unary:async(m,b)=>methods[m](b)});
  await contract.init({config:{x:1},machine:'mch_abc',why:'started'});
  await contract.hook({moment:'before-capture'});
  const a=await client.info(),b=await client.info();
  assert.equal(a.bootId,b.bootId);assert.equal(a.bootId,meta.bootId);assert.equal(a.pid,77);assert.equal(a.machine,'mch_abc');
  assert.deepEqual(a.hooks.map(h=>h.moment),['before-capture']);
  await assert.rejects(()=>contract.hook({moment:'bogus'}),/unknown hook/);
});
