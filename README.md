# BatchBeacon

**Branch a running batch job.** BatchBeacon is a Virtax guest service that keeps a batch job (progress, partial group
totals, an order-sensitive digest) in the memory of a VM. Because Virtax can capture a running VM with its memory and start
copies of it, one batch can be stopped at a branch point, forked, and each copy can finish the *remaining* records with a
different transform, without reprocessing the records that were already done.

Built for the virtax Holiday Hackathon.

## Status

- **The full scenario has run on real Virtax twice and passed both times.** The corrected, equal-conditions run is
  [Actions run 52714006680](https://github.com/coo001/batchbeacon/actions/runs/52714006680) (GitHub-hosted `ubuntu-26.04` runner, 4 vCPU, kernel 7.0 azure, single Virtax node,
  SDK 0.1.27, 1 vCPU / 512 MiB VMs, branch point 80%, 3 variants, equal concurrency on both paths): **56 of 56 checks passed**.
  Forks continued the same guest process at the captured cursor, every branch's result and digest equalled an independently
  computed expectation, and hibernate/wake kept the job. The numbers below come from that run's `results.json`. **It is one
  run (n = 1), so treat the timings as one observation, not a distribution.**
- The first run, [52710724858](https://github.com/coo001/batchbeacon/actions/runs/52710724858), also passed all its functional
  checks (45 of 45), but its timing comparison was not fair (4 busy VMs on the fork side against 2 on the rerun side, clocks
  started at different points) and is kept below only for transparency. It is not a speed result.

## The scene that needs Virtax

1. Create a VM from the BatchBeacon image. Virtax's init starts the `batchbeacon` guest service inside it.
2. From the host, with the TypeScript SDK, submit a batch of N records and process it up to a branch point (default: 80%).
3. `machine.capture` a **point** of the running VM (the guest is told by the `before-capture` hook).
4. Make V forks from the point (`disk.copy` of the point's boot disk, `image.point`, `machine.create`), one per variant.
   Each fork is the *same guest process* with the job in memory at the same cursor.
5. Each fork applies its own transform (`retune`) to the remaining records and finishes: clamp to 0..100, scale by 1.5,
   add 25 (and optionally a 20..80 band). Default V = 3.
6. **Baseline:** the same V variants are run again from record 0 in V fresh VMs, with no capture and no fork.
7. Outside every timer, the original VM and an identity fork finish the batch and must agree exactly: same result, same
   digest, no record counted twice.
8. Optionally the original VM is hibernated and woken; the job must survive (`after-wake` hook).

Without capture/fork the only way to compare transforms from a shared branch point is to reprocess the records before it once
per variant, or to build checkpoint/restore into the application. Here the application keeps plain in-memory state and the VM
carries it.

## What is measured, and how to read it

Both paths use the same V variants and the same number of concurrently busy VMs (V, one vCPU each). The runner's vCPU count
is written to `results.json`. The three metrics:

- **(a) Records processed** by all variants together. Fork path: the first part once + V x the remaining records. Rerun path:
  V x all records.
- **(b) Branch point to all answers.** The clock starts when the branch point is reached. Fork path: capture + fork setup +
  the remaining records. Rerun path: fresh VM provisioning + all records from 0.
- **(c) Total wall clock including the first part.** Fork path: first part + (b). Rerun path with variants known up front:
  its own full run from t=0. A second figure, "rerun decided at the branch point", is first part + rerun path and is derived
  by adding two measured numbers.

**What the fork does and does not buy.** In theory, on a runner with spare CPU where all variants are known before the job
starts, V fresh VMs running in parallel from t=0 finish in about one full run, and a fork path that must first finish the first
part alone and then branch cannot beat that in (c). The fork's sure advantage is in (a), the work not repeated, and in (b), the
time to answers once the branch is *decided at the branch point* (for example after looking at a partial result at 80%), when the
alternative is to start over. **On run 52714006680 that expectation about (c) did not hold:** the fork path was also faster in
(c) (47.1 s against 61.3 s). See "Why (c) went the fork's way in this run" below for what was observed and what is only a guess.

### Measured numbers

Run [52714006680](https://github.com/coo001/batchbeacon/actions/runs/52714006680) (branch point 80% = record 8000 of 10000, 3 variants clamp/scale/offset, 3000 work rounds per record,
3 busy VMs on **each** path, 4 vCPU runner, **n = 1**). Verification of original vs identity fork is outside every timer.

| metric | with capture/fork | rerun from record 0 |
| --- | --- | --- |
| (a) records processed | 14000 (8000 once + 3 x 2000) | 30000 (3 x 10000) |
| (b) branch point to all answers | **15.5 s** (capture 1.5 s + fork setup 1.0 s + branches 12.9 s) | **61.3 s** (provisioning 2.0 s + run 59.4 s) |
| (c) total wall clock incl. first part | **47.1 s** (first part 31.6 s + 15.5 s) | 61.3 s (variants known up front, parallel from t=0); 92.9 s if the rerun is only decided at the branch point (first part + rerun, derived by adding two measured numbers) |

Fork setup per fork took 0.28 to 0.31 s from the create call to running (disk copy under 5 ms). Hibernate 1.5 s, wake 0.3 s.

#### Why (c) went the fork's way in this run

Observed (from `results.json`, same run):

| phase | records | VMs busy at once | time | records per second per VM |
| --- | --- | --- | --- | --- |
| first part in the main VM | 8000 | 1 | 31.6 s | about 253 |
| fork branches | 2000 each | 3 | 9.9 to 12.9 s | about 155 to 203 |
| rerun from record 0 | 10000 each | 3 | 48.0 to 59.4 s | about 168 to 208 |

The same guest code ran about 20 to 40% slower per VM while three VMs were busy than while one was. A rerun that processed
10000 records at the single-VM rate would have taken about 40 s; it took 59.4 s (slowest variant), which is why the parallel rerun
did not finish in "about one full run" and lost to the fork in (c).

Not established: *why* the VMs slowed each other. Possible causes are shared memory bandwidth or caches, the nested
virtualization of a GitHub-hosted runner, host-side work (Virtax and the runner agent also use CPU), or noisy neighbours; we did
not run an experiment to separate them. The offset variant was about 20% faster than clamp and scale in both paths, so there is
also variance between VMs that we did not explain. Because this is a single run, a different runner or a repeat could narrow or
reverse the (c) gap; (a) is exact by construction and (b) depends mostly on how much of the work the fork skips.

Earlier run [52710724858](https://github.com/coo001/batchbeacon/actions/runs/52710724858) (branch point 50%, 10000 records,
3000 work rounds per record, **unequal conditions**, kept for transparency):

| quantity | with capture/fork | rerun from record 0 |
| --- | --- | --- |
| concurrently busy VMs in the timed part | 4 (original, identity fork, clamp fork, scale fork) | 2 (clamp, scale) |
| variants compared | 2 (clamp, scale) | 2 (clamp, scale) |
| records processed, 2 variants | 15000 (5000 once + 2 x 5000) | 20000 (2 x 10000) |
| time shown in the old summary | 44.3 s (first part 14.5 s + capture 2.3 s + fork setup 0.8 s for three forks + branches 26.6 s) | 31.0 s (provisioning 1.1 s + run 29.8 s) |

The 44.3 s versus 31.0 s was not an apples-to-apples result: the fork side included the first part and two extra busy VMs, the
rerun side had neither. Capture took 2.3 s and each fork was running within 0.35 s of the create call in that run; those two
figures are the actual cost of branching.

## What is in the box

| Path | What |
| --- | --- |
| `src/batchbeacon.mjs` | The job engine: idempotent submit, bounded steps, group aggregation, `retune` for unprocessed records, event cursor, digest, rollback on failure |
| `src/virtax-adapter.mjs` | Guest-service adapter: `init`/`hook` contract and seven raw unary methods (`Submit`, `Status`, `Step`, `Cancel`, `Events`, `Retune`, `Info`) |
| `guest/main.mjs` | Entry point that Virtax init starts inside the VM (`serveGuestService` from the `virtax` SDK) |
| `Dockerfile` | One image used both as the guest-service image and the machine's boot image |
| `e2e/` | Scenario, deterministic dataset, and the SDK driver that produces `results.json` and `summary.md` |
| `results/run-52714006680/` | Unedited `results.json`, `summary.md` and `e2e.log` of the measured run |
| `scripts/ci/` | Runner preparation, pinned Virtax install, cluster file patching, diagnostics |
| `.github/workflows/virtax-e2e.yml` | The real run |
| `.github/workflows/publish-guest-image.yml` | Publishes the guest image to GHCR (manual) |
| `test/` | Unit tests, tests against the published `virtax` SDK (real gRPC guest server, official fake control plane), a driver rehearsal |

State lives in the guest process memory on purpose: the point carries it. `src/file-store.mjs` is an optional local JSON
snapshot for running the engine outside a VM.

## Run it

Local, no Virtax needed:

```sh
npm ci --ignore-scripts
npm test
npm run demo
```

On Virtax, run the **virtax-e2e** workflow (Actions tab, "Run workflow"). Inputs: `records`, `work`, `branch_at` (default
0.8; 0.5 also works), `variants` (1..4, default 3), `hibernate`, `guest_image`, `runner`. The job:

1. prints kernel, KVM, disk and port facts, and stops early if the kernel is older than 6.17 or `/dev/kvm` is missing;
2. sets the `/dev/kvm` udev rule, frees disk, makes SSH to the runner itself work;
3. installs Virtax **0.1.27** with the official `virtax-install` (one-server path, checksum verified), writes the starter
   single-node `cluster.toml`, patches the documented keys, registers the guest service, runs `up`;
4. runs `e2e/run-e2e.mjs` through the published SDK and uploads `e2e-out/` and `diag/` (service journals, DKMS log, dmesg
   tail, `vx` state) as an artifact, whether or not earlier steps failed.

No secrets are used. Permissions are `contents: read`. The runner is disposable.

### GHCR guest image

The worker pulls the guest image from a registry. **Virtax refused a loopback registry address** (a throwaway registry on
`127.0.0.1:5000` did not work), so the image must come from a public registry. Publish it once:

1. Run the **publish-guest-image** workflow. It builds the `Dockerfile` and pushes `ghcr.io/<owner>/batchbeacon-guest:<sha12>`
   using the job's own `GITHUB_TOKEN`.
2. In the package settings on GitHub, set the package visibility to **public**.
3. Pass that reference as `guest_image` to **virtax-e2e**. The default points at the image used for the first passing run.

The image only needs to be published again when `src/`, `guest/`, `Dockerfile`, `package.json` or `package-lock.json` change.
Everything else (driver, scenario, workflow, scripts) can change without a new image.

Driver environment (all optional except the image): `E2E_IMAGE`, `E2E_RECORDS` (10..10000, default 10000), `E2E_WORK`
(synthetic per-record work rounds, default 3000), `E2E_BRANCH_AT` (default 0.8), `E2E_VARIANTS` (default 3), `E2E_STEP_LIMIT`,
`E2E_VM_MEMORY_MIB`, `E2E_RUNNER_VCPUS`, `E2E_HIBERNATE`.

## What is verified (and what is not)

Verified on real Virtax (runs 52710724858 and 52714006680): guest service registration, VM creation from the image, capture, fork, hooks,
same-process continuation in forks, correct and non-duplicated results on every branch, hibernate and wake.

Verified locally without Virtax: engine behavior, adapter contract against the **published** `virtax@0.1.27` package (a real
`serveGuestService` gRPC server and the real `virtax.init.Guest` calls), and the driver's logic against the official
`virtax/testing` fake control plane (a rehearsal; the fake does not run VMs).

The timing comparison is one run (n = 1) on a shared 4 vCPU runner; no repeat runs, no statistics.

## Honest limits

- A GitHub-hosted runner is a nested VM with no official guarantee of KVM or kernel version. It is a test bed, not a
  performance reference, and timings from one run are one sample.
- The per-record "work" is synthetic (hash rounds) so that time is measurable. Results never depend on it.
- Forks share the guest's process state, including random generators; BatchBeacon's results are deterministic and do not use
  randomness. The driver does not rely on connections from before the capture.
- A fork can use up to twice its memory on the worker (Virtax docs); the VMs are kept at 512 MiB.
- Single node: no live migration; hibernate and wake only.

## Event rules, new work, AI assistance

- Built during the hackathon period; no code from before the event is included. The repository contains only code written for
  this entry plus the pinned public `virtax` SDK as a dependency (Apache-2.0).
- AI coding assistants were used to write and review code and documentation. All results shown here come from commands that
  were actually run; unrun parts are labelled as such.
- License: MIT (see `LICENSE`).
