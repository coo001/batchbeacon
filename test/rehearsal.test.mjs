// Rehearsal of the e2e driver against the official fake control plane. Not evidence of a real Virtax run.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {rehearse} from './rehearsal-harness.mjs';
import {summarize} from '../e2e/driver.mjs';
import {configFromEnv} from '../e2e/scenario.mjs';
const have=existsSync(fileURLToPath(new URL('../node_modules/virtax/package.json',import.meta.url)));
const base={image:'registry.virtax.example/batchbeacon:1',service:'metrics',records:300,work:3,stepLimit:100,vmMemoryMiB:512,readyTimeoutMs:5000,hibernate:true,outDir:'unused',runnerVcpus:4};
for (const [branchAt,variants] of [[0.8,3],[0.5,4]]) {
  test(`e2e driver logic passes against the official fake (rehearsal, branch ${branchAt}, ${variants} variants)`,{skip:!have,timeout:60000},async()=>{
    const R=await rehearse({...base,branchAt,variants});
    assert.equal(R.verdict,'pass',JSON.stringify(R.error)+JSON.stringify(R.checks.filter(c=>!c.pass)));
    assert.match(R.mode,/REHEARSAL/);
    const c=R.measurements.comparison;
    assert.equal(c.variants.length,variants);
    assert.equal(c.concurrentBusyVms.forkPath,c.concurrentBusyVms.rerunPath);
    assert.equal(c.a_recordsProcessed.withRerun,variants*300);
    assert.equal(c.a_recordsProcessed.withFork,Math.floor(300*branchAt)+variants*(300-Math.floor(300*branchAt)));
    assert.ok(R.checks.some(k=>k.name.startsWith('original and identity fork')&&k.pass));
    assert.match(summarize(R),/\(b\) branch point to all answers/);
  });
}
test('config defaults: branch point 0.8, 3 variants; bounds are enforced',()=>{
  const c=configFromEnv({E2E_IMAGE:'x'});assert.equal(c.branchAt,0.8);assert.equal(c.variants,3);
  assert.equal(configFromEnv({E2E_IMAGE:'x',E2E_BRANCH_AT:'0.5',E2E_VARIANTS:'4'}).variants,4);
  assert.throws(()=>configFromEnv({E2E_IMAGE:'x',E2E_VARIANTS:'5'}),/VARIANTS/);
  assert.throws(()=>configFromEnv({E2E_IMAGE:'x',E2E_BRANCH_AT:'1'}),/BRANCH_AT/);
});
