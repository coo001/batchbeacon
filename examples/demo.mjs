// Local, in-process demo of the branching idea. No Virtax: the "fork" below is a copy of the ledger snapshot,
// which is what a Virtax point carries for real (see the e2e workflow).
import {BatchBeacon} from '../src/batchbeacon.mjs';
import {makeRows} from '../e2e/dataset.mjs';
const rows = makeRows(1000);
const main = new BatchBeacon();
main.submit({key: 'daily', rows});
while (main.status('daily').cursor < 500) main.step('daily', 100);
const fork = new BatchBeacon({snapshot: main.snapshot()});
fork.retune('daily', {kind: 'clamp', min: 0, max: 100});
for (const l of [main, fork]) while (l.status('daily').phase !== 'completed') l.step('daily', 100);
console.log(JSON.stringify({
  mode: 'LOCAL_IN_PROCESS_NOT_VIRTAX',
  forkedAtRecord: 500,
  original: {digest: main.status('daily').digest.slice(0, 16), groups: main.status('daily').result.length},
  clampedFork: {digest: fork.status('daily').digest.slice(0, 16), groups: fork.status('daily').result.length},
}, null, 2));
