# BatchBeacon

**Branch a running batch job.** BatchBeacon is a Virtax guest service that keeps a batch job (progress, partial group
totals, an order-sensitive digest) in the memory of a VM. Because Virtax can capture a running VM with its memory and start
copies of it, one batch can be stopped halfway, forked, and each copy can finish the *remaining* records with a different
transform, without reprocessing the records that were already done.

Built for the virtax Holiday Hackathon.

> **Execution result: pending.**
> Nothing below has been measured on a real Virtax cluster yet. The numbers will come from the `virtax-e2e` workflow run and
> will be pasted here from its artifact (`results.json`, `summary.md`). Until then, only the local tests listed under
> "What is verified" have been run.

## The scene that needs Virtax

1. Create a VM from the BatchBeacon image. Virtax's init starts the `batchbeacon` guest service inside it.
2. From the host, with the TypeScript SDK, submit a batch of N records and process the first half.
3. `machine.capture` a **point** of the running VM (the guest is told by the `before-capture` hook).
4. Make three forks from the point (`disk.copy` of the point's boot disk, `image.point`, `machine.create`).
   Each fork is the *same guest process* with the job in memory at the same cursor.
5. The original and the forks finish the second half at the same time: original and one fork unchanged, one fork clamping
   values to 0..100, one fork scaling values by 1.5 (`retune`).
6. The same variants are run again **from record 0 in fresh VMs** (no capture, no fork). This is the baseline.
7. The run measures, and does not assume: records processed with fork versus rerun, wall time of both paths, capture time,
   disk copy and fork start times, and checks that every branch's result and digest equal an independently computed
   expectation (nothing skipped, nothing counted twice).
8. Optionally, the original VM is hibernated and woken; the job must survive (`after-wake` hook).

Without capture/fork the only way to compare transforms from a shared midpoint is to reprocess the first half once per
variant, or to build checkpoint/restore into the application. Here the application keeps plain in-memory state and the VM
carries it.

## What is in the box

| Path | What |
| --- | --- |
| `src/batchbeacon.mjs` | The job engine: idempotent submit, bounded steps, group aggregation, `retune` for unprocessed records, event cursor, digest, rollback on failure |
| `src/virtax-adapter.mjs` | Guest-service adapter: `init`/`hook` contract and seven raw unary methods (`Submit`, `Status`, `Step`, `Cancel`, `Events`, `Retune`, `Info`) |
| `guest/main.mjs` | Entry point that Virtax init starts inside the VM (`serveGuestService` from the `virtax` SDK) |
| `Dockerfile` | One image used both as the guest-service image and the machine's boot image |
| `e2e/` | Scenario, deterministic dataset, and the SDK driver that produces `results.json` |
| `scripts/ci/` | Runner preparation, pinned Virtax install, cluster file patching, diagnostics |
| `.github/workflows/virtax-e2e.yml` | The real run (see below) |
| `.github/workflows/publish-guest-image.yml` | Optional fallback that publishes the guest image to GHCR (manual only) |
| `test/` | Unit tests, tests against the published `virtax` SDK (real gRPC guest server, official fake control plane), and a driver rehearsal |

State lives in the guest process memory on purpose: the point carries it. `src/file-store.mjs` is an optional local JSON
snapshot for running the engine outside a VM.

## Run it

Local, no Virtax needed:

```sh
npm ci --ignore-scripts
npm test
npm run demo
```

On Virtax: run the **virtax-e2e** workflow (Actions tab, "Run workflow"). It:

1. prints kernel, KVM, disk and port facts, and stops early with a clear message if the kernel is older than 6.17 or
   `/dev/kvm` is missing;
2. sets the `/dev/kvm` udev rule, frees disk, makes SSH to the runner itself work;
3. builds the guest image and serves it from a throwaway registry on the runner's loopback;
4. installs Virtax **0.1.27** with the official `virtax-install` (one-server path, checksum verified), writes the
   starter single-node `cluster.toml`, patches the documented keys, adds the guest service, runs `up`;
5. runs `e2e/run-e2e.mjs` through the published SDK and uploads `e2e-out/` and `diag/` (service journals, DKMS log, dmesg tail,
   `vx` state) as an artifact, whether or not earlier steps failed.

No secrets are used. Permissions are `contents: read`. The runner is disposable; the operator API key it creates stays on it.

Environment of the driver (all optional except the image): `E2E_IMAGE`, `E2E_RECORDS` (10..10000, default 10000),
`E2E_WORK` (synthetic per-record work rounds, default 3000), `E2E_STEP_LIMIT`, `E2E_BRANCH_AT`, `E2E_VM_MEMORY_MIB`,
`E2E_HIBERNATE`.

## What is verified (and what is not)

Verified locally, without Virtax:

- Engine behavior, adapter contract, retune/digest semantics, snapshot-and-continue equivalence (unit tests).
- The adapter against the **published** `virtax@0.1.27` package: a real `serveGuestService` gRPC server on a unix socket,
  the real `virtax.init.Guest` `Configure`/`Hook` calls, and all methods over gRPC.
- The e2e driver against the **official `virtax/testing` fake control plane** (with guest calls relayed to in-process guests).
  This is a rehearsal of the driver's API usage and logic. It is not a Virtax run: the fake does not run VMs, and the
  fork there is simulated by copying the ledger.

Not verified until the workflow has run: that the worker can pull the guest image from the runner's http loopback registry,
that the guest service starts inside a real VM, that capture/fork/wake carry the running process, any timing, any saving.
The README will be updated from the artifact, including failures.

## Honest limits

- A GitHub-hosted runner is a nested VM with no official guarantee of KVM or kernel version. It is a test bed, not a
  performance reference.
- The per-record "work" is synthetic (hash rounds) so that time is measurable. Results never depend on it.
- Forks share the guest's process state, including random generators; BatchBeacon's results are deterministic and do not use
  randomness. The driver does not rely on connections from before the capture.
- A fork can use up to twice its memory on the worker (Virtax docs); the runner VMs are kept at 512 MiB.
- Single node: no live migration; hibernate and wake only.

## Event rules, new work, AI assistance

- Built during the hackathon period; no code from before the event is included. The repository contains only code written for
  this entry plus the pinned public `virtax` SDK as a dependency (Apache-2.0).
- AI coding assistants were used to write and review code and documentation. All results shown here come from commands that
  were actually run; unrun parts are labelled as such.
- License: MIT (see `LICENSE`).
