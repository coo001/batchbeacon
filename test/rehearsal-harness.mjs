// REHEARSAL ONLY: runs the e2e driver against the official `virtax/testing` fake control plane, with the fake's guest-call
// handler relayed to in-process BatchBeacon guests. It checks the driver's API usage and logic. It is NOT evidence of a real Virtax run.
import {Metadata} from '@grpc/grpc-js';
import {connect, MiB} from 'virtax';
import {control} from 'virtax/testing';
import {BatchBeacon} from '../src/batchbeacon.mjs';
import {createGuest} from '../src/virtax-adapter.mjs';
import {runScenario} from '../e2e/driver.mjs';

export async function rehearse(cfg, log = () => {}) {
  const guests = new Map();
  let main;
  let c;
  const nameOf = id => { const m = c.state.machines.get(id); return m?.name ?? m?.described?.name ?? ''; };
  const make = (ledger, pid) => ({ledger, ...createGuest(ledger, {pid})});
  const guestFor = id => {
    if (guests.has(id)) return guests.get(id);
    const name = nameOf(id); let g;
    if (name === 'bb-main') { g = make(new BatchBeacon(), 4242); main = g; }
    else if (name.startsWith('bb-fork-')) {
      g = make(new BatchBeacon({snapshot: main.ledger.snapshot()}), 4242);
      g.meta.bootId = main.meta.bootId; g.meta.hooks = [...main.meta.hooks];
      g.contract.hook({moment: 'after-start-from-point'});
    } else g = make(new BatchBeacon(), 9000 + guests.size);
    guests.set(id, g); return g;
  };
  const relay = call => new Promise(resolve => {
    call.sendMetadata(new Metadata());
    let method, id; const parts = [];
    call.on('data', r => { if (r.start) { method = r.start.method; id = r.start.machine; } else if (r.chunk) parts.push(Buffer.from(r.chunk.bytes)); });
    call.on('end', async () => {
      try {
        const g = guestFor(id);
        if (g === main && c.state.points.size > 0 && !g.meta.hooks.some(h => h.moment === 'before-capture')) await g.contract.hook({moment: 'before-capture'});
        const handler = g.methods[method];
        if (!handler) throw new Error('unimplemented ' + method);
        call.write({bytes: await handler(new Uint8Array(Buffer.concat(parts)))});
      } catch (e) { call.emit('error', {code: 13, details: String(e.message), metadata: new Metadata()}); }
      resolve();
    });
  });
  c = await control({handlers: {'Inside.Call': relay}});
  try {
    const client = await connect({endpoint: `127.0.0.1:${c.server.port}`});
    return await runScenario({client, cfg, MiB, log, mode: 'REHEARSAL-official-fake-NOT-VIRTAX'});
  } finally { await c.close(); }
}
