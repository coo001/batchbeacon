#!/usr/bin/env bash
# Official path, version pinned: download virtax-install (script checks SHA256SUMS), write the starter single-node
# cluster file, patch the documented keys for this runner, dry run, then `up`.
# Needs HOST_IP, HOST_DEV, HOST_USER, IMAGE_REF in the environment.
set -euo pipefail
mkdir -p diag cluster
exec > >(tee diag/40-install-virtax.log) 2>&1
: "${HOST_IP:?}" "${HOST_DEV:?}" "${HOST_USER:?}" "${IMAGE_REF:?}"

VIRTAX_VERSION=0.1.27
# SHA-256 of virtax-install-linux-x86_64 in the 0.1.27 SHA256SUMS (read from the official release on 2026-12-30).
EXPECTED_INSTALLER_SHA256=8effa1890d49fe3a1490805761eccfdb0b20040fc9b2c67538a7976b8d211bdd

cd cluster
curl -fsSL https://storage.googleapis.com/virtax-releases/install-virtax-install.sh | VIRTAX_VERSION="$VIRTAX_VERSION" sh
echo "${EXPECTED_INSTALLER_SHA256}  virtax-install" | sha256sum -c -
./virtax-install --version || true

./virtax-install init --example single-node
echo "---- starter cluster.toml (before patch)"; cat cluster.toml; echo "----"

pool_gib="$(df --output=avail -BG / | tail -1 | tr -dc 0-9)"
pool_gib=$(( pool_gib - 8 )); [ "$pool_gib" -gt 32 ] && pool_gib=32
[ "$pool_gib" -ge 12 ] || { echo "::error::only ${pool_gib} GiB usable for the pool"; exit 1; }
node ../scripts/ci/patch-cluster.mjs cluster.toml \
  --user "$HOST_USER" --ip "$HOST_IP" --dev "$HOST_DEV" --image "$IMAGE_REF" --version "$VIRTAX_VERSION" --pool "${pool_gib}GiB"
echo "---- patched cluster.toml"; cat cluster.toml; echo "----"

./virtax-install up cluster.toml --dry-run
./virtax-install up cluster.toml

test -s .virtax-state/api-key
key="$(cat .virtax-state/api-key)"
echo "::add-mask::${key}"
{
  echo "VIRTAX_API=${HOST_IP}"
  echo "VIRTAX_API_KEY=${key}"
} >> "$GITHUB_ENV"
