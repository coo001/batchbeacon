// Scenario: "branch a running batch". One batch is processed up to a branch point in one VM, the VM is captured (a Virtax
// point) and forked, and each fork finishes the remaining records with a different transform. The same variants are then
// run from record 0 in fresh VMs (the baseline), with the SAME number of variants and the SAME number of concurrently busy
// VMs, so that the cost of NOT having capture/fork is measured, not assumed.
export const IDENTITY = {kind: 'identity'};
// Variants that are timed on both paths. The first `cfg.variants` of these are used.
export const VARIANTS = [
  {id: 'clamp', transform: {kind: 'clamp', min: 0, max: 100}},
  {id: 'scale', transform: {kind: 'scale', factor: 1.5}},
  {id: 'offset', transform: {kind: 'offset', add: 25}},
  {id: 'band', transform: {kind: 'clamp', min: 20, max: 80}},
];
// Correctness-only pair, run OUTSIDE the timed section: the original VM and an identity fork must agree exactly.
export const VERIFY = [
  {id: 'original', source: 'original', transform: IDENTITY},
  {id: 'identity', source: 'fork', transform: IDENTITY},
];
export function configFromEnv(env = process.env) {
  const int = (k, d) => { const v = env[k]; if (v === undefined || v === '') return d; const n = Number(v); if (!Number.isInteger(n) || n < 0) throw new Error(`${k} must be a non-negative integer`); return n; };
  const cfg = {
    image: env.E2E_IMAGE,
    service: env.E2E_SERVICE || 'batchbeacon',
    records: int('E2E_RECORDS', 10000),
    work: int('E2E_WORK', 3000),
    stepLimit: int('E2E_STEP_LIMIT', 500),
    vmMemoryMiB: int('E2E_VM_MEMORY_MIB', 512),
    branchAt: Number(env.E2E_BRANCH_AT || 0.8),
    variants: int('E2E_VARIANTS', 3),
    runnerVcpus: int('E2E_RUNNER_VCPUS', 0),
    readyTimeoutMs: int('E2E_READY_TIMEOUT_MS', 240000),
    hibernate: (env.E2E_HIBERNATE ?? '1') !== '0',
    outDir: env.E2E_OUT || 'e2e-out',
  };
  if (!cfg.image) throw new Error('E2E_IMAGE is required (the guest image reference the cluster pulls)');
  if (cfg.records < 10 || cfg.records > 10000) throw new Error('E2E_RECORDS must be 10..10000');
  if (cfg.stepLimit < 1 || cfg.stepLimit > 1000) throw new Error('E2E_STEP_LIMIT must be 1..1000');
  if (!(cfg.branchAt > 0 && cfg.branchAt < 1)) throw new Error('E2E_BRANCH_AT must be between 0 and 1');
  if (cfg.variants < 1 || cfg.variants > VARIANTS.length) throw new Error(`E2E_VARIANTS must be 1..${VARIANTS.length}`);
  return cfg;
}
