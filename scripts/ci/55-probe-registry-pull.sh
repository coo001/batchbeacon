#!/usr/bin/env bash
# Early, clear answer to "can the worker pull the guest image?" Never fails the job: the e2e driver reports the same fact
# as its own stage. The image must come from a public registry (README: "GHCR guest image").
set -uo pipefail
mkdir -p diag
exec > >(tee diag/55-probe-registry-pull.log) 2>&1
export PATH="$HOME/.local/bin:$PATH"
: "${IMAGE_REF:?}"
out="$(vx disk from-image "$IMAGE_REF" --name probe-boot --json)" || { echo "PROBE: vx refused or failed to start the pull: ${out:-}"; exit 0; }
echo "$out"
id="$(printf '%s' "$out" | jq -r .id)"
echo "probe disk id: ${id:-unknown}"
if [ -n "${id:-}" ]; then
  if timeout 240 vx disk wait "$id"; then echo "PROBE: worker pulled ${IMAGE_REF}"; else echo "PROBE: pull did not become ready within 240 s"; vx disk get "$id" || true; fi
fi
