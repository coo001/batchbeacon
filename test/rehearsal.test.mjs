// Rehearsal of the e2e driver against the official fake control plane. Not evidence of a real Virtax run.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {rehearse} from './rehearsal-harness.mjs';
import {summarize} from '../e2e/driver.mjs';
const have=existsSync(fileURLToPath(new URL('../node_modules/virtax/package.json',import.meta.url)));
test('e2e driver logic passes against the official fake (rehearsal)',{skip:!have,timeout:60000},async()=>{
  const R=await rehearse({image:'registry.virtax.example/batchbeacon:1',service:'metrics',records:300,work:3,stepLimit:100,vmMemoryMiB:512,branchAt:0.5,readyTimeoutMs:5000,hibernate:true,outDir:'unused'});
  assert.equal(R.verdict,'pass',JSON.stringify(R.error)+JSON.stringify(R.checks.filter(c=>!c.pass)));
  assert.match(R.mode,/REHEARSAL/);
  assert.ok(R.measurements.comparison.recordsNotReprocessed>0);
  assert.match(summarize(R),/Fork versus rerun/);
});
