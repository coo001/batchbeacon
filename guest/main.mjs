// Guest-service entry point. Virtax init starts this inside each machine that is given the `batchbeacon` guest service
// and appends the socket path as the last argument. State lives in this process's memory, so a capture/fork/wake of the VM
// carries the running job with it.
import {serveGuestService} from 'virtax';
import {BatchBeacon} from '../src/batchbeacon.mjs';
import {startGuest} from '../src/virtax-adapter.mjs';

const ledger = new BatchBeacon();
const served = await startGuest(serveGuestService, ledger, process.argv.slice(2));
console.log(`batchbeacon guest service listening on ${served.socket} (pid ${process.pid}, node ${process.version})`);
const stop = async () => { await served.close(); process.exit(0); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
