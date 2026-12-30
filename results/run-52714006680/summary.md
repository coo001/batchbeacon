# Run result

- mode: `real-virtax`
- verdict: **pass**
- started: 2026-12-30T08:45:32.033Z
- records: 10000, work rounds per record: 3000, branch point: record 8000 (80%)
- variants timed on both paths: clamp, scale, offset (3), runner vCPUs: 4, VM size: 1 vCPU / 512 MiB

## Stages
| stage | ok | ms |
|---|---|---|
| control plane reachable; guest service registered | yes | 3.8 |
| pull guest image as boot disk | yes | 259.6 |
| create network | yes | 4.9 |
| create main VM and wait for guest service | yes | 3972.4 |
| submit batch | yes | 37.5 |
| process records up to the branch point in the main VM | yes | 31633.5 |
| capture point of the running VM | yes | 1517.1 |
| fork VM for clamp | yes | 314.5 |
| fork VM for scale | yes | 296.5 |
| fork VM for offset | yes | 344.2 |
| baseline: rerun the same variants from record 0 in fresh VMs | yes | 61261.5 |
| verify: original VM and identity fork finish identically | yes | 9367.5 |
| hibernate and wake the original VM | yes | 1831.3 |

## Checks
| check | result |
|---|---|
| local reference agrees with independent aggregation (original) | pass |
| local reference agrees with independent aggregation (identity) | pass |
| local reference agrees with independent aggregation (clamp) | pass |
| local reference agrees with independent aggregation (scale) | pass |
| local reference agrees with independent aggregation (offset) | pass |
| main reached the branch point | pass |
| before-capture hook reached the guest | pass |
| clamp: continues the same job at the captured cursor | pass |
| clamp: same guest process as the original (memory carried by the point) | pass |
| scale: continues the same job at the captured cursor | pass |
| scale: same guest process as the original (memory carried by the point) | pass |
| offset: continues the same job at the captured cursor | pass |
| offset: same guest process as the original (memory carried by the point) | pass |
| clamp: completed all 10000 records | pass |
| clamp: per-group result equals locally computed expectation | pass |
| clamp: order-sensitive digest equals expectation (nothing skipped, nothing counted twice) | pass |
| clamp: group counts add up to the record count | pass |
| clamp: work units equal records x work (no record processed twice) | pass |
| clamp: event sequence strictly increasing, no duplicates | pass |
| clamp: event history begins with the pre-capture events | pass |
| scale: completed all 10000 records | pass |
| scale: per-group result equals locally computed expectation | pass |
| scale: order-sensitive digest equals expectation (nothing skipped, nothing counted twice) | pass |
| scale: group counts add up to the record count | pass |
| scale: work units equal records x work (no record processed twice) | pass |
| scale: event sequence strictly increasing, no duplicates | pass |
| scale: event history begins with the pre-capture events | pass |
| offset: completed all 10000 records | pass |
| offset: per-group result equals locally computed expectation | pass |
| offset: order-sensitive digest equals expectation (nothing skipped, nothing counted twice) | pass |
| offset: group counts add up to the record count | pass |
| offset: work units equal records x work (no record processed twice) | pass |
| offset: event sequence strictly increasing, no duplicates | pass |
| offset: event history begins with the pre-capture events | pass |
| branches with different transforms produce different results from the same prefix | pass |
| rerun clamp: result and digest equal the fork branch | pass |
| rerun scale: result and digest equal the fork branch | pass |
| rerun offset: result and digest equal the fork branch | pass |
| identity: continues the same job at the captured cursor | pass |
| identity: same guest process as the original (memory carried by the point) | pass |
| original: completed all 10000 records | pass |
| original: per-group result equals locally computed expectation | pass |
| original: order-sensitive digest equals expectation (nothing skipped, nothing counted twice) | pass |
| original: group counts add up to the record count | pass |
| original: work units equal records x work (no record processed twice) | pass |
| original: event sequence strictly increasing, no duplicates | pass |
| original: event history begins with the pre-capture events | pass |
| identity: completed all 10000 records | pass |
| identity: per-group result equals locally computed expectation | pass |
| identity: order-sensitive digest equals expectation (nothing skipped, nothing counted twice) | pass |
| identity: group counts add up to the record count | pass |
| identity: work units equal records x work (no record processed twice) | pass |
| identity: event sequence strictly increasing, no duplicates | pass |
| identity: event history begins with the pre-capture events | pass |
| original and identity fork finished with identical result and digest | pass |
| hibernate/wake keeps the job, digest and the same guest process | pass |

## Fork versus rerun (measured in this run)
Both paths: 3 variants, 3 concurrently busy VMs (fork path) vs 3 (rerun path), 1 vCPU each, on a runner with 4 vCPUs.

| metric | with capture/fork | rerun from record 0 |
|---|---|---|
| (a) records processed, all variants together | 14000 | 30000 |
| (b) branch point to all answers | 15.5 s | 61.3 s |
| (c) total wall clock including the first part | 47.1 s | 61.3 s (variants known up front) / 92.9 s (decided at the branch point, derived) |

(b) fork breakdown: capture 1.5 s, fork setup 1.0 s, remaining records 12.9 s. 
(b) rerun breakdown: provisioning (slowest) 2.0 s, processing (slowest) 59.4 s.

Records not reprocessed with fork: 16000.

- (b) starts when the branch point is reached: fork = capture + fork setup + remaining records; rerun = fresh VM provisioning + all records from 0.
- (c) adds the first part. With idle CPU, variants known up front and rerun in parallel from t=0 cannot be beaten by a fork that must first finish the first part alone.
- The fork path timer excludes the verification status reads made on each fork (forkPath.verificationCallsExcludedMs).
- rerunDecidedAtBranchPointDerived = first part (measured once, in the main VM) + rerun path; it is the sum of two measured numbers, not a separate run.
