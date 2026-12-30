// Drives the scenario through the published `virtax` SDK against a real (or, for rehearsal only, the official fake) control plane.
//
// Timed section, identical in shape on both paths: V variants, V concurrently busy VMs.
//   fork path : capture the main VM, fork it V times, each fork retunes and finishes the remaining records.
//   rerun path: V fresh VMs, each processes ALL records (retuning at the branch point).
// The correctness pair (original VM vs identity fork) runs afterwards, outside every timer.
import {performance} from 'node:perf_hooks';
import {BatchBeacon} from '../src/batchbeacon.mjs';
import {createClient} from '../src/virtax-adapter.mjs';
import {makeRows, referenceAggregate} from './dataset.mjs';
import {VARIANTS, VERIFY, IDENTITY} from './scenario.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const now = () => performance.now();
const round = x => Math.round(x * 10) / 10;
const errInfo = e => ({name: e?.name, class: e?.class, code: e?.code, message: String(e?.message ?? e).slice(0, 600)});
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export async function runScenario({client, cfg, MiB, log = console.log, mode = 'real-virtax', onResult = () => {}}) {
  const R = {schema: 2, mode, startedAt: new Date().toISOString(), params: {...cfg}, stages: [], checks: [], measurements: {}, infos: {}, verdict: 'incomplete'};
  onResult(R);
  const check = (name, pass, detail) => { R.checks.push({name, pass: !!pass, detail}); log(`[check] ${pass ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`); return !!pass; };
  async function stage(name, fn, {critical = true} = {}) {
    const t0 = now(); log(`[stage] ${name} ...`);
    try { const detail = await fn(); const ms = round(now() - t0); R.stages.push({name, ok: true, ms}); log(`[stage] ${name} ok ${ms} ms`); return detail; }
    catch (e) { const ms = round(now() - t0); R.stages.push({name, ok: false, ms, error: errInfo(e)}); log(`[stage] ${name} FAILED ${ms} ms ${JSON.stringify(errInfo(e))}`); if (critical) throw e; return undefined; }
  }
  const {device} = client.machine;
  const idOf = m => (typeof m === 'string' ? m : m.id);
  const rows = makeRows(cfg.records);
  const half = Math.floor(cfg.records * cfg.branchAt);
  const variants = VARIANTS.slice(0, cfg.variants);
  R.params.switchAt = half;
  R.params.variantIds = variants.map(v => v.id);
  R.params.runnerVcpus = cfg.runnerVcpus || null;
  R.params.concurrentBusyVms = {forkPath: variants.length, rerunPath: variants.length};

  // Expected results, computed locally from the same deterministic data (independent aggregator + BatchBeacon).
  const expected = {};
  for (const b of [...VERIFY, ...variants]) {
    const local = new BatchBeacon();
    local.submit({key: 'x', rows, work: 0, transform: IDENTITY});
    let st;
    while ((st = local.status('x')).cursor < half) local.step('x', Math.min(1000, half - st.cursor));
    if (b.transform.kind !== 'identity') local.retune('x', b.transform);
    while (local.status('x').phase !== 'completed') local.step('x', 1000);
    const s = local.status('x');
    expected[b.id] = {result: s.result, digest: s.digest};
    check(`local reference agrees with independent aggregation (${b.id})`, same(s.result, referenceAggregate(rows, half, b.transform)));
  }

  async function waitGuest(machine, label) {
    const api = createClient(client.machine.service(idOf(machine), cfg.service));
    const t0 = now(); let attempts = 0, last;
    for (;;) {
      attempts++;
      try { const info = await api.info(); return {api, info, ms: round(now() - t0), attempts}; }
      catch (e) { last = e; if (now() - t0 > cfg.readyTimeoutMs) throw Object.assign(new Error(`guest service not answering on ${label} after ${attempts} attempts: ${errInfo(last).message}`), {cause: last}); await sleep(1000); }
    }
  }
  async function stepUntil(api, key, target) { // target: cursor number, or Infinity for completion
    let st = await api.status({key}), calls = 0; const t0 = now(), start = st.cursor;
    while (st.phase !== 'completed' && st.cursor < target) {
      const limit = Math.max(1, Math.min(cfg.stepLimit, target === Infinity ? cfg.stepLimit : target - st.cursor));
      st = await api.step({key, limit}); calls++;
    }
    return {status: st, calls, ms: round(now() - t0), processed: st.cursor - start};
  }
  async function exec(machine, argv) {
    try { const r = await client.machine.exec(machine, argv); return {code: r.code, out: Buffer.from(r.output).toString().slice(0, 800), err: Buffer.from(r.errors).toString().slice(0, 300)}; }
    catch (e) { return {error: errInfo(e)}; }
  }
  let net, image, point;
  const bootFrom = async name => { const disk = await client.disk.copy(image.disk, {name: `${name}-boot`}, {wait: true}); return {...image, disk: idOf(disk)}; };
  const makeVm = async name => {
    const t0 = now();
    const from = await bootFrom(name);
    const m = await client.machine.create({name, from, cpus: 1, memory: MiB(cfg.vmMemoryMiB), devices: [device.net({name: 'eth0', network: net})], services: [{service: cfg.service, config: {role: name}}]});
    await client.machine.until(m, 'running');
    const createMs = round(now() - t0);
    const g = await waitGuest(m, name);
    return {machine: m, ...g, createMs, readyMs: round(now() - t0)};
  };
  const forkVm = async id => {
    const t0 = now();
    const bootCopy = await client.disk.copy(point.disks['boot'], {name: `${id}-boot`}, {wait: true});
    const copyMs = round(now() - t0);
    const devices = [];
    for (const d of point.shape.devices) {
      if (d.kind === 'net') devices.push(device.net({name: d.name, network: d.network, ...(d.egress !== undefined ? {egress: d.egress} : {})}));
      else if (d.name !== 'boot') { const c = await client.disk.copy(point.disks[d.name], {}, {wait: true}); devices.push(device.block({name: d.name, disk: c, ...(d.mountAt ? {mountAt: d.mountAt} : {})})); }
    }
    const t1 = now();
    const m = await client.machine.create({name: `bb-fork-${id}`, from: await client.image.point(point, {disk: bootCopy}), devices});
    await client.machine.until(m, 'running');
    const runningMs = round(now() - t1);
    const g = await waitGuest(m, id);
    return {machine: m, ...g, copyMs, runningMs, totalMs: round(now() - t0), guestAnswersMs: g.ms};
  };
  const forkChecks = (id, f, atCapture, main) => async () => {
    const st = await f.api.status({key: 'batch'});
    check(`${id}: continues the same job at the captured cursor`, st.cursor === atCapture.cursor && st.digest === atCapture.digest && st.phase === atCapture.phase, {cursor: st.cursor, digestEqual: st.digest === atCapture.digest});
    check(`${id}: same guest process as the original (memory carried by the point)`, f.info.bootId === main.info.bootId && f.info.pid === main.info.pid, {bootId: f.info.bootId === main.info.bootId, pid: f.info.pid, mainPid: main.info.pid});
    R.infos[`${id}AtFork`] = {bootIdEqualsMain: f.info.bootId === main.info.bootId, pid: f.info.pid, hooks: f.info.hooks};
  };
  const finishChecks = (id, o, eventsAtCapture) => {
    const st = o.run.status, exp = expected[id];
    check(`${id}: completed all ${cfg.records} records`, st.phase === 'completed' && st.cursor === cfg.records);
    check(`${id}: per-group result equals locally computed expectation`, same(st.result, exp.result));
    check(`${id}: order-sensitive digest equals expectation (nothing skipped, nothing counted twice)`, st.digest === exp.digest);
    check(`${id}: group counts add up to the record count`, st.result.reduce((n, g) => n + g.count, 0) === cfg.records);
    check(`${id}: work units equal records x work (no record processed twice)`, st.workUnits === cfg.records * cfg.work, {workUnits: st.workUnits});
    const seqs = o.events.map(e => e.sequence);
    check(`${id}: event sequence strictly increasing, no duplicates`, seqs.every((s, i) => i === 0 || s > seqs[i - 1]));
    check(`${id}: event history begins with the pre-capture events`, same(o.events.slice(0, eventsAtCapture.length), eventsAtCapture));
    R.infos[`${id}Final`] = {phase: st.phase, cursor: st.cursor, digest: st.digest, applied: st.applied, result: st.result};
  };
  const branch = async (id, r, transform) => {
    try {
      const t0 = now();
      if (transform.kind !== 'identity') await r.api.retune({key: 'batch', transform});
      const run = await stepUntil(r.api, 'batch', Infinity);
      const events = await r.api.events({after: 0});
      return {id, ok: true, run, branchMs: round(now() - t0), events};
    } catch (e) { return {id, ok: false, error: errInfo(e)}; }
  };

  try {
    await stage('control plane reachable; guest service registered', async () => {
      const list = await client.guestService.list();
      if (!list.find(s => s.name === cfg.service)) throw new Error(`guest service "${cfg.service}" is not registered; registered: ${list.map(s => s.name).join(',') || '(none)'}`);
    });
    image = await stage('pull guest image as boot disk', () => client.image.oci(cfg.image));
    net = await stage('create network', () => client.network.create({name: 'bb-net'}));

    // ---- main VM, first part of the batch (identical on every path: this is the work that already happened)
    const main = await stage('create main VM and wait for guest service', async () => { const vm = await makeVm('bb-main'); R.infos.mainAtStart = vm.info; return vm; });
    R.measurements.mainProvisionMs = {create: main.createMs, ready: main.readyMs};
    R.infos.mainGuestKernel = await exec(main.machine, ['uname', '-sr']);
    R.infos.mainServiceDir = await exec(main.machine, ['ls', '-la', '/virtax/services']);
    await stage('submit batch', async () => { await main.api.submit({key: 'batch', rows, work: cfg.work, transform: IDENTITY}); });
    const prefix = await stage('process records up to the branch point in the main VM', () => stepUntil(main.api, 'batch', half));
    R.measurements.prefix = {records: prefix.processed, calls: prefix.calls, ms: prefix.ms};
    const atCapture = prefix.status;
    check('main reached the branch point', atCapture.cursor === half, {cursor: atCapture.cursor, half});
    const eventsAtCapture = await main.api.events({after: 0});

    // ================= TIMED SECTION A: fork path. Clock starts when the branch is decided (record `half` reached).
    const tDecideFork = now();
    point = await stage('capture point of the running VM', () => client.machine.capture(main.machine, {name: 'bb-branchpoint'}, {wait: true}));
    const captureMs = round(now() - tDecideFork);
    R.infos.pointDisks = Object.keys(point.disks ?? {});
    const afterCapture = await main.api.info();
    R.infos.mainAfterCapture = {hooks: afterCapture.hooks};
    check('before-capture hook reached the guest', afterCapture.hooks.some(h => h.moment === 'before-capture'), afterCapture.hooks);

    const forks = {};
    const tSetup0 = now();
    for (const v of variants) {
      const f = await stage(`fork VM for ${v.id}`, () => forkVm(v.id), {critical: false});
      if (f) forks[v.id] = f;
    }
    const forkSetupMs = round(now() - tSetup0);
    const forkedVariants = variants.filter(v => forks[v.id]);
    // Verification calls (one status read per fork) are excluded from the timer: their duration is measured and subtracted.
    const tVerify0 = now();
    for (const v of forkedVariants) await forkChecks(v.id, forks[v.id], atCapture, main)();
    const verifyMs = round(now() - tVerify0);
    const tBranches0 = now();
    const forkOut = await Promise.all(forkedVariants.map(v => branch(v.id, forks[v.id], v.transform)));
    const branchesMs = round(now() - tBranches0);
    const forkAnswersMs = round(now() - tDecideFork - verifyMs);
    // ================= end of timed section A

    R.measurements.forkSetup = Object.fromEntries(Object.entries(forks).map(([id, f]) => [id, {diskCopyMs: f.copyMs, createToRunningMs: f.runningMs, guestAnswersMs: f.guestAnswersMs, totalMs: f.totalMs}]));
    R.measurements.forkPath = {verificationCallsExcludedMs: verifyMs, variants: forkedVariants.map(v => v.id), concurrentBusyVms: forkedVariants.length, captureMs, forkSetupMs, branchesMs, decisionToAnswersMs: forkAnswersMs,
      recordsProcessed: prefix.processed + forkOut.filter(o => o.ok).reduce((n, o) => n + o.run.processed, 0),
      perBranch: Object.fromEntries(forkOut.filter(o => o.ok).map(o => [o.id, {records: o.run.processed, steps: o.run.calls, ms: o.branchMs}]))};
    for (const o of forkOut) { if (!o.ok) check(`${o.id}: fork branch finished`, false, o.error); else finishChecks(o.id, o, eventsAtCapture); }
    if (forkOut.filter(o => o.ok).length >= 2) check('branches with different transforms produce different results from the same prefix', new Set(forkOut.filter(o => o.ok).map(o => o.run.status.digest)).size === forkOut.filter(o => o.ok).length);

    // ================= TIMED SECTION B: rerun path. Same variants, same number of concurrently busy VMs, from record 0.
    const rerunOut = await stage('baseline: rerun the same variants from record 0 in fresh VMs', async () => {
      const t0 = now();
      return {ms: null, outs: await Promise.all(variants.map(async v => {
        try {
          const vm = await makeVm(`bb-rerun-${v.id}`);
          const tRun = now();
          await vm.api.submit({key: 'batch', rows, work: cfg.work, transform: IDENTITY});
          await stepUntil(vm.api, 'batch', half);
          await vm.api.retune({key: 'batch', transform: v.transform});
          const run = await stepUntil(vm.api, 'batch', Infinity);
          return {id: v.id, ok: true, provisionMs: vm.readyMs, runMs: round(now() - tRun), doneAtMs: round(now() - t0), records: cfg.records, status: run.status};
        } catch (e) { return {id: v.id, ok: false, error: errInfo(e)}; }
      })), t0};
    }, {critical: false});
    const reruns = (rerunOut?.outs ?? []);
    const rerunAnswersMs = rerunOut ? round(now() - rerunOut.t0) : null;
    for (const o of reruns) {
      if (!o.ok) { check(`rerun ${o.id}: finished`, false, o.error); continue; }
      check(`rerun ${o.id}: result and digest equal the fork branch`, o.status.digest === expected[o.id].digest && same(o.status.result, expected[o.id].result));
    }
    const rerunOk = reruns.filter(o => o.ok);
    R.measurements.rerunPath = {variants: rerunOk.map(o => o.id), concurrentBusyVms: rerunOk.length, decisionToAnswersMs: rerunAnswersMs,
      provisionMaxMs: rerunOk.length ? Math.max(...rerunOk.map(o => o.provisionMs)) : null, runMaxMs: rerunOk.length ? Math.max(...rerunOk.map(o => o.runMs)) : null,
      recordsProcessed: rerunOk.reduce((n, o) => n + o.records, 0),
      perVariant: Object.fromEntries(rerunOk.map(o => [o.id, {records: o.records, provisionMs: o.provisionMs, runMs: o.runMs, doneAtMs: o.doneAtMs}]))};
    // ================= end of timed section B

    // ---- derived comparison. Only equal-shaped sets are compared; every number below is copied or summed from the measurements above.
    const fp = R.measurements.forkPath, rp = R.measurements.rerunPath;
    const common = variants.filter(v => fp.variants.includes(v.id) && rp.variants.includes(v.id)).map(v => v.id);
    if (common.length === variants.length && fp.decisionToAnswersMs != null && rp.decisionToAnswersMs != null) {
      R.measurements.comparison = {
        variants: common, runnerVcpus: cfg.runnerVcpus || null, concurrentBusyVms: {forkPath: fp.concurrentBusyVms, rerunPath: rp.concurrentBusyVms},
        branchPointRecord: half, totalRecords: cfg.records,
        a_recordsProcessed: {withFork: fp.recordsProcessed, withRerun: rp.recordsProcessed, notReprocessed: rp.recordsProcessed - fp.recordsProcessed},
        b_decisionToAnswersMs: {withFork: fp.decisionToAnswersMs, withRerun: rp.decisionToAnswersMs, forkBreakdown: {captureMs: fp.captureMs, forkSetupMs: fp.forkSetupMs, branchesMs: fp.branchesMs}, rerunBreakdown: {provisionMaxMs: rp.provisionMaxMs, runMaxMs: rp.runMaxMs}},
        c_totalWallMs: {
          forkIncludingFirstPart: round(prefix.ms + fp.decisionToAnswersMs),
          rerunVariantsKnownUpFront: rp.decisionToAnswersMs,
          rerunDecidedAtBranchPointDerived: round(prefix.ms + rp.decisionToAnswersMs),
        },
        notes: ['(b) starts when the branch point is reached: fork = capture + fork setup + remaining records; rerun = fresh VM provisioning + all records from 0.',
          '(c) adds the first part. In theory, with idle CPU and variants known up front, a parallel rerun from t=0 should not be beaten by a fork that must first finish the first part alone; concurrent VMs can slow each other, so the measured order may differ.',
          'The fork path timer excludes the verification status reads made on each fork (forkPath.verificationCallsExcludedMs).',
          'rerunDecidedAtBranchPointDerived = first part (measured once, in the main VM) + rerun path; it is the sum of two measured numbers, not a separate run.'],
      };
    }

    // ---- correctness pair, OUTSIDE every timer: original VM and an identity fork must agree exactly.
    await stage('verify: original VM and identity fork finish identically', async () => {
      const f = await forkVm('identity');
      await forkChecks('identity', f, atCapture, main)();
      const outs = await Promise.all([branch('original', main, IDENTITY), branch('identity', f, IDENTITY)]);
      for (const o of outs) { if (!o.ok) check(`${o.id}: branch finished`, false, o.error); else finishChecks(o.id, o, eventsAtCapture); }
      const [a, c] = outs;
      if (a.ok && c.ok) check('original and identity fork finished with identical result and digest', same(a.run.status.result, c.run.status.result) && a.run.status.digest === c.run.status.digest);
    }, {critical: false});

    // ---- hibernate / wake (optional, never fails the job on its own)
    if (cfg.hibernate) await stage('hibernate and wake the original VM', async () => {
      const before = await main.api.status({key: 'batch'});
      const t0 = now(); await client.machine.hibernate(main.machine, {wait: true}); const hibMs = round(now() - t0);
      const t1 = now(); await client.machine.wake(main.machine, {wait: true}); const wakeMs = round(now() - t1);
      const g = await waitGuest(main.machine, 'bb-main after wake');
      const after = await g.api.status({key: 'batch'});
      R.infos.mainAfterWake = {hooks: g.info.hooks.map(h => h.moment)};
      R.measurements.hibernateWake = {hibernateMs: hibMs, wakeMs, guestAnswersAfterWakeMs: g.ms};
      check('hibernate/wake keeps the job, digest and the same guest process', same(before.result, after.result) && before.digest === after.digest && g.info.bootId === main.info.bootId, R.measurements.hibernateWake);
    }, {critical: false});

    R.verdict = R.checks.every(c => c.pass) && R.stages.every(s => s.ok) ? 'pass' : 'fail';
  } catch (e) {
    R.verdict = 'error'; R.error = errInfo(e); log(`[fatal] ${JSON.stringify(R.error)}`);
  }
  R.finishedAt = new Date().toISOString();
  return R;
}

export function summarize(R) {
  const L = [];
  const p = R.params;
  L.push(`# Run result`, ``, `- mode: \`${R.mode}\``, `- verdict: **${R.verdict}**`, `- started: ${R.startedAt}`,
    `- records: ${p.records}, work rounds per record: ${p.work}, branch point: record ${p.switchAt} (${Math.round(p.branchAt * 1000) / 10}%)`,
    `- variants timed on both paths: ${(p.variantIds ?? []).join(', ')} (${p.variantIds?.length ?? '?'}), runner vCPUs: ${p.runnerVcpus ?? 'not recorded'}, VM size: 1 vCPU / ${p.vmMemoryMiB} MiB`, ``);
  L.push(`## Stages`, `| stage | ok | ms |`, `|---|---|---|`);
  for (const s of R.stages) L.push(`| ${s.name} | ${s.ok ? 'yes' : 'NO'} | ${s.ms} |`);
  L.push(``, `## Checks`, `| check | result |`, `|---|---|`);
  for (const c of R.checks) L.push(`| ${c.name} | ${c.pass ? 'pass' : '**FAIL**'} |`);
  const c = R.measurements.comparison;
  if (c) {
    const f = x => `${(x / 1000).toFixed(1)} s`;
    L.push(``, `## Fork versus rerun (measured in this run)`,
      `Both paths: ${c.variants.length} variants, ${c.concurrentBusyVms.forkPath} concurrently busy VMs (fork path) vs ${c.concurrentBusyVms.rerunPath} (rerun path), 1 vCPU each, on a runner with ${c.runnerVcpus ?? '?'} vCPUs.`, ``,
      `| metric | with capture/fork | rerun from record 0 |`, `|---|---|---|`,
      `| (a) records processed, all variants together | ${c.a_recordsProcessed.withFork} | ${c.a_recordsProcessed.withRerun} |`,
      `| (b) branch point to all answers | ${f(c.b_decisionToAnswersMs.withFork)} | ${f(c.b_decisionToAnswersMs.withRerun)} |`,
      `| (c) total wall clock including the first part | ${f(c.c_totalWallMs.forkIncludingFirstPart)} | ${f(c.c_totalWallMs.rerunVariantsKnownUpFront)} (variants known up front) / ${f(c.c_totalWallMs.rerunDecidedAtBranchPointDerived)} (decided at the branch point, derived) |`, ``,
      `(b) fork breakdown: capture ${f(c.b_decisionToAnswersMs.forkBreakdown.captureMs)}, fork setup ${f(c.b_decisionToAnswersMs.forkBreakdown.forkSetupMs)}, remaining records ${f(c.b_decisionToAnswersMs.forkBreakdown.branchesMs)}. `,
      `(b) rerun breakdown: provisioning (slowest) ${f(c.b_decisionToAnswersMs.rerunBreakdown.provisionMaxMs)}, processing (slowest) ${f(c.b_decisionToAnswersMs.rerunBreakdown.runMaxMs)}.`, ``,
      `Records not reprocessed with fork: ${c.a_recordsProcessed.notReprocessed}.`, ``, ...c.notes.map(n => `- ${n}`));
  }
  if (R.error) L.push(``, `Fatal: \`${JSON.stringify(R.error)}\``);
  return L.join('\n') + '\n';
}
