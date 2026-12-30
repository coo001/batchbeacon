#!/usr/bin/env bash
# Installs the matching vx CLI (diagnostics only; the e2e uses the SDK) and shows the cluster.
set -uo pipefail
mkdir -p diag
exec > >(tee diag/50-cluster-check.log) 2>&1
curl -fsSL https://storage.googleapis.com/virtax-releases/install-vx.sh | VIRTAX_VERSION=0.1.27 sh || echo "vx install failed (diagnostics only)"
export PATH="$HOME/.local/bin:$PATH"
vx version || true
# Docker leaves the FORWARD chain on DROP; the installer warns machines then reach nothing outside. Allow the machines' block.
sudo iptables -I FORWARD -s 10.64.0.0/10 -j ACCEPT || true
sudo iptables -I FORWARD -d 10.64.0.0/10 -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT || true
vx node list || true
vx guest-service list || true
lsmod | grep -i virtax || true
cat /sys/module/virtax_host/parameters/abi 2>&1 || true
