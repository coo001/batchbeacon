// Scenario: "branch a running batch". One batch is processed halfway in one VM, the VM is captured (a Virtax point),
// forked, and each copy finishes the remaining records with a different transform. The same variants are then run from
// record 0 in fresh VMs, so the cost of NOT having capture/fork is measured, not assumed.
export const IDENTITY = {kind: 'identity'};
export const BRANCHES = [
  {id: 'original', source: 'original', transform: IDENTITY},
  {id: 'fork-identity', source: 'fork', transform: IDENTITY},
  {id: 'fork-clamp', source: 'fork', transform: {kind: 'clamp', min: 0, max: 100}},
  {id: 'fork-scale', source: 'fork', transform: {kind: 'scale', factor: 1.5}},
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
    branchAt: Number(env.E2E_BRANCH_AT || 0.5),
    readyTimeoutMs: int('E2E_READY_TIMEOUT_MS', 240000),
    hibernate: (env.E2E_HIBERNATE ?? '1') !== '0',
    outDir: env.E2E_OUT || 'e2e-out',
  };
  if (!cfg.image) throw new Error('E2E_IMAGE is required (the guest image reference the cluster pulls)');
  if (cfg.records < 10 || cfg.records > 10000) throw new Error('E2E_RECORDS must be 10..10000');
  if (cfg.stepLimit < 1 || cfg.stepLimit > 1000) throw new Error('E2E_STEP_LIMIT must be 1..1000');
  if (!(cfg.branchAt > 0 && cfg.branchAt < 1)) throw new Error('E2E_BRANCH_AT must be between 0 and 1');
  return cfg;
}
