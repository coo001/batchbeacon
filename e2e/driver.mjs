// Drives the scenario through the published `virtax` SDK against a real (or, for rehearsal only, the official fake) control plane.
import {performance} from 'node:perf_hooks';
import {BatchBeacon} from '../src/batchbeacon.mjs';
import {createClient} from '../src/virtax-adapter.mjs';
import {makeRows, referenceAggregate} from './dataset.mjs';
import {BRANCHES, IDENTITY} from './scenario.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const now = () => performance.now();
const round = x => Math.round(x * 10) / 10;
const errInfo = e => ({name: e?.name, class: e?.class, code: e?.code, message: String(e?.message ?? e).slice(0, 600)});
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export async function runScenario({client, cfg, MiB, log = console.log, mode = 'real-virtax', onResult = () => {}}) {
  const R = {schema: 1, mode, startedAt: new Date().toISOString(), params: {...cfg}, stages: [], checks: [], measurements: {}, infos: {}, verdict: 'incomplete'};
  onResult(R);
  const check = (name, pass, detail) => { R.checks.push({name, pass: !!pass, detail}); log(`[check] ${pass ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`); return !!pass; };
  async function stage(name, fn, {critical = true} = {}) {
    const t0 = now(); log(`[stage] ${name} ...`);
    try { const detail = await fn(); const ms = round(now() - t0); R.stages.push({name, ok: true, ms, detail}); log(`[stage] ${name} ok ${ms} ms`); return detail; }
    catch (e) { const ms = round(now() - t0); R.stages.push({name, ok: false, ms, error: errInfo(e)}); log(`[stage] ${name} FAILED ${ms} ms ${JSON.stringify(errInfo(e))}`); if (critical) throw e; return undefined; }
  }
  const {device} = client.machine;
  const idOf = m => (typeof m === 'string' ? m : m.id);
  const rows = makeRows(cfg.records);
  const half = Math.floor(cfg.records * cfg.branchAt);
  R.params.switchAt = half;

  // Expected results, computed locally from the same deterministic data (independent aggregator + BatchBeacon).
  const expected = {};
  for (const b of BRANCHES) {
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
  let net, image;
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

  try {
    await stage('control plane reachable; guest service registered', async () => {
      const list = await client.guestService.list();
      const found = list.find(s => s.name === cfg.service);
      if (!found) throw new Error(`guest service "${cfg.service}" is not registered; registered: ${list.map(s => s.name).join(',') || '(none)'}`);
      return {guestServices: list.map(s => ({name: s.name, image: s.image, hooks: s.hooks}))};
    });
    image = await stage('pull guest image as boot disk', () => client.image.oci(cfg.image));
    net = await stage('create network', () => client.network.create({name: 'bb-net'}));

    // ---- main VM, first half of the batch
    const main = await stage('create main VM and wait for guest service', async () => {
      const vm = await makeVm('bb-main'); R.infos.mainAtStart = vm.info; return vm;
    });
    R.measurements.mainProvisionMs = {create: main.createMs, ready: main.readyMs};
    R.infos.mainGuestSnapshot = await exec(main.machine, ['uname', '-sr']);
    R.infos.mainServiceDir = await exec(main.machine, ['ls', '-la', '/virtax/services']);

    await stage('submit batch', async () => { const s = await main.api.submit({key: 'batch', rows, work: cfg.work, transform: IDENTITY}); return {phase: s.phase, total: s.total}; });
    const prefix = await stage('process first part in main VM', () => stepUntil(main.api, 'batch', half));
    R.measurements.prefix = {records: prefix.processed, calls: prefix.calls, ms: prefix.ms};
    const atCapture = prefix.status;
    check('main reached the switch point', atCapture.cursor === half, {cursor: atCapture.cursor, half});
    const eventsAtCapture = await main.api.events({after: 0});

    // ---- capture
    const t0cap = now();
    const point = await stage('capture point of the running VM', () => client.machine.capture(main.machine, {name: 'bb-midbatch'}, {wait: true}));
    R.measurements.captureMs = round(now() - t0cap);
    R.infos.pointDisks = Object.keys(point.disks ?? {});
    const infoAfterCapture = await main.api.info();
    R.infos.mainAfterCapture = infoAfterCapture;
    check('before-capture hook reached the guest', infoAfterCapture.hooks.some(h => h.moment === 'before-capture'), infoAfterCapture.hooks);

    // ---- forks (sequential creation; timings kept separately)
    const forks = {};
    for (const b of BRANCHES.filter(b => b.source === 'fork')) {
      const f = await stage(`fork VM for ${b.id}`, async () => {
        const t0 = now();
        const bootCopy = await client.disk.copy(point.disks['boot'], {name: `${b.id}-boot`}, {wait: true});
        const copyMs = round(now() - t0);
        const devices = [];
        for (const d of point.shape.devices) {
          if (d.kind === 'net') devices.push(device.net({name: d.name, network: d.network, ...(d.egress !== undefined ? {egress: d.egress} : {})}));
          else if (d.name !== 'boot') { const c = await client.disk.copy(point.disks[d.name], {}, {wait: true}); devices.push(device.block({name: d.name, disk: c, ...(d.mountAt ? {mountAt: d.mountAt} : {})})); }
        }
        const t1 = now();
        const m = await client.machine.create({name: `bb-${b.id}`, from: await client.image.point(point, {disk: bootCopy}), devices});
        await client.machine.until(m, 'running');
        const runningMs = round(now() - t1);
        const g = await waitGuest(m, b.id);
        return {machine: m, ...g, copyMs, runningMs, totalMs: round(now() - t0), readyAfterCreateMs: g.ms};
      }, {critical: false});
      if (f) forks[b.id] = f;
    }
    R.measurements.forks = Object.fromEntries(Object.entries(forks).map(([id, f]) => [id, {diskCopyMs: f.copyMs, createToRunningMs: f.runningMs, guestAnswersMs: f.readyAfterCreateMs, totalMs: f.totalMs}]));
    for (const [id, f] of Object.entries(forks)) {
      R.infos[`${id}AtFork`] = f.info;
      const st = await f.api.status({key: 'batch'});
      check(`${id}: continues the same job at the captured cursor`, st.cursor === atCapture.cursor && st.digest === atCapture.digest && st.phase === atCapture.phase, {cursor: st.cursor, digestEqual: st.digest === atCapture.digest});
      check(`${id}: same guest process as the original (memory carried by the point)`, f.info.bootId === main.info.bootId && f.info.pid === main.info.pid, {bootId: f.info.bootId === main.info.bootId, pid: f.info.pid, mainPid: main.info.pid});
      R.infos[`${id}Hooks`] = f.info.hooks;
    }

    // ---- branches run concurrently: original + forks
    const runners = {original: main, ...forks};
    const branchStart = now();
    const outcomes = await Promise.all(BRANCHES.filter(b => runners[b.id]).map(async b => {
      const r = runners[b.id];
      try {
        const t0 = now();
        if (b.transform.kind !== 'identity') await r.api.retune({key: 'batch', transform: b.transform});
        const run = await stepUntil(r.api, 'batch', Infinity);
        const events = await r.api.events({after: 0});
        return {id: b.id, ok: true, startCursor: atCapture.cursor, run, branchMs: round(now() - t0), events};
      } catch (e) { return {id: b.id, ok: false, error: errInfo(e)}; }
    }));
    R.measurements.branchesWallMs = round(now() - branchStart);
    R.measurements.branches = {};
    for (const o of outcomes) {
      if (!o.ok) { check(`${o.id}: branch finished`, false, o.error); continue; }
      const st = o.run.status, exp = expected[o.id];
      R.measurements.branches[o.id] = {recordsProcessedAfterSwitch: o.run.processed, steps: o.run.calls, ms: o.branchMs};
      check(`${o.id}: completed all ${cfg.records} records`, st.phase === 'completed' && st.cursor === cfg.records);
      check(`${o.id}: per-group result equals locally computed expectation`, same(st.result, exp.result));
      check(`${o.id}: order-sensitive digest equals expectation (nothing skipped, nothing counted twice)`, st.digest === exp.digest);
      check(`${o.id}: group counts add up to the record count`, st.result.reduce((n, g) => n + g.count, 0) === cfg.records);
      check(`${o.id}: work units equal records x work (no record processed twice)`, st.workUnits === cfg.records * cfg.work, {workUnits: st.workUnits});
      const seqs = o.events.map(e => e.sequence);
      check(`${o.id}: event sequence strictly increasing, no duplicates`, seqs.every((s, i) => i === 0 || s > seqs[i - 1]));
      check(`${o.id}: event history begins with the pre-capture events`, same(o.events.slice(0, eventsAtCapture.length), eventsAtCapture));
      R.infos[`${o.id}Final`] = {phase: st.phase, cursor: st.cursor, digest: st.digest, applied: st.applied, result: st.result};
    }
    const a = outcomes.find(o => o.id === 'original'), c = outcomes.find(o => o.id === 'fork-identity');
    if (a?.ok && c?.ok) check('original and identity fork finished with identical result and digest', same(a.run.status.result, c.run.status.result) && a.run.status.digest === c.run.status.digest);
    const clamp = outcomes.find(o => o.id === 'fork-clamp'), scale = outcomes.find(o => o.id === 'fork-scale');
    if (a?.ok && clamp?.ok && scale?.ok) check('branches with different transforms produce different results from the same prefix', new Set([a, clamp, scale].map(o => o.run.status.digest)).size === 3);

    // ---- baseline: same variants from record 0 in fresh VMs, concurrently (no capture/fork)
    const reruns = BRANCHES.filter(b => b.source === 'fork' && b.transform.kind !== 'identity');
    const rerunStart = now();
    const rerunOut = await stage('baseline: rerun variants from record 0 in fresh VMs', async () => Promise.all(reruns.map(async b => {
      try {
        const vm = await makeVm(`bb-rerun-${b.id}`);
        const t0 = now();
        await vm.api.submit({key: 'batch', rows, work: cfg.work, transform: IDENTITY});
        await stepUntil(vm.api, 'batch', half);
        await vm.api.retune({key: 'batch', transform: b.transform});
        const run = await stepUntil(vm.api, 'batch', Infinity);
        return {id: b.id, ok: true, provisionMs: vm.readyMs, runMs: round(now() - t0), records: cfg.records, status: run.status};
      } catch (e) { return {id: b.id, ok: false, error: errInfo(e)}; }
    })), {critical: false});
    R.measurements.rerunWallMs = round(now() - rerunStart);
    R.measurements.reruns = {};
    for (const o of rerunOut ?? []) {
      if (!o.ok) { check(`rerun ${o.id}: finished`, false, o.error); continue; }
      R.measurements.reruns[o.id] = {recordsProcessed: o.records, provisionMs: o.provisionMs, runMs: o.runMs};
      check(`rerun ${o.id}: result and digest equal the fork branch`, o.status.digest === expected[o.id].digest && same(o.status.result, expected[o.id].result));
    }

    // ---- derived comparison (computed from measured values only)
    const forkOk = Object.keys(R.measurements.forks), brs = R.measurements.branches;
    const forkSetup = forkOk.reduce((s, id) => s + R.measurements.forks[id].totalMs, 0);
    const comparable = reruns.filter(b => brs[b.id] && R.measurements.reruns[b.id]);
    if (comparable.length) {
      const forkRecords = comparable.reduce((n, b) => n + brs[b.id].recordsProcessedAfterSwitch, 0) + R.measurements.prefix.records;
      const rerunRecords = comparable.reduce((n, b) => n + R.measurements.reruns[b.id].recordsProcessed, 0);
      R.measurements.comparison = {
        variants: comparable.map(b => b.id),
        recordsProcessedWithFork: forkRecords, recordsProcessedWithRerun: rerunRecords, recordsNotReprocessed: rerunRecords - forkRecords,
        forkPathWallMs: round(R.measurements.prefix.ms + R.measurements.captureMs + forkSetup + R.measurements.branchesWallMs),
        rerunPathWallMs: R.measurements.rerunWallMs,
        note: 'fork path = first part + capture + sequential fork setup + concurrent branches; rerun path = fresh VM provisioning + full run, variants concurrent. Setup of the main VM and image pull are excluded from both.',
      };
    }

    // ---- hibernate / wake (optional, never fails the job on its own)
    if (cfg.hibernate) await stage('hibernate and wake the original VM', async () => {
      const before = await main.api.status({key: 'batch'});
      const t0 = now(); await client.machine.hibernate(main.machine, {wait: true}); const hibMs = round(now() - t0);
      const t1 = now(); await client.machine.wake(main.machine, {wait: true}); const wakeMs = round(now() - t1);
      const g = await waitGuest(main.machine, 'bb-main after wake');
      const after = await g.api.status({key: 'batch'});
      R.infos.mainAfterWake = g.info;
      check('hibernate/wake keeps the job, digest and the same guest process', same(before.result, after.result) && before.digest === after.digest && g.info.bootId === main.info.bootId, {hibernateMs: hibMs, wakeMs, hooks: g.info.hooks.map(h => h.moment)});
      return {hibernateMs: hibMs, wakeMs, guestAnswersAfterWakeMs: g.ms};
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
  L.push(`# Run result`, ``, `- mode: \`${R.mode}\``, `- verdict: **${R.verdict}**`, `- started: ${R.startedAt}`, `- records: ${R.params.records}, work rounds per record: ${R.params.work}, switch at record ${R.params.switchAt}`, ``);
  L.push(`## Stages`, `| stage | ok | ms |`, `|---|---|---|`);
  for (const s of R.stages) L.push(`| ${s.name} | ${s.ok ? 'yes' : 'NO'} | ${s.ms} |`);
  L.push(``, `## Checks`, `| check | result |`, `|---|---|`);
  for (const c of R.checks) L.push(`| ${c.name} | ${c.pass ? 'pass' : '**FAIL**'} |`);
  const m = R.measurements;
  if (m.comparison) {
    const c = m.comparison;
    L.push(``, `## Fork versus rerun (measured in this run)`, `| quantity | with capture/fork | rerun from record 0 |`, `|---|---|---|`,
      `| records processed (all variants together) | ${c.recordsProcessedWithFork} | ${c.recordsProcessedWithRerun} |`,
      `| wall time ms | ${c.forkPathWallMs} | ${c.rerunPathWallMs} |`, ``, `Records not reprocessed: ${c.recordsNotReprocessed}. ${c.note}`);
  }
  if (m.captureMs !== undefined) L.push(``, `capture ms: ${m.captureMs}`);
  if (R.error) L.push(``, `Fatal: \`${JSON.stringify(R.error)}\``);
  return L.join('\n') + '\n';
}
