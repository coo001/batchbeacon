#!/usr/bin/env bash
# Prepares the disposable runner: /dev/kvm permission through udev, free disk, free ports, apt lists.
set -euo pipefail
mkdir -p diag
exec > >(tee diag/10-prepare-runner.log) 2>&1

echo "== kernel gate"
kernel="$(uname -r)"
major="${kernel%%.*}"; rest="${kernel#*.}"; minor="${rest%%.*}"
echo "running kernel: ${kernel}"
if [ "$major" -lt 6 ] || { [ "$major" -eq 6 ] && [ "$minor" -lt 17 ]; }; then
  echo "::error::kernel ${kernel} is older than 6.17, which the Virtax host module requires (docs: setup/install/one-server)."
  exit 20
fi

echo "== /dev/kvm permission through udev (GitHub's documented method for hosted Linux runners)"
echo 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"' | sudo tee /etc/udev/rules.d/99-kvm4all.rules
sudo udevadm control --reload-rules
sudo udevadm trigger --name-match=kvm
sleep 1
ls -l /dev/kvm || { echo "::error::/dev/kvm is missing on this runner"; exit 21; }

echo "== free disk space (the one-server pool is a file on the server's own disk)"
df -h / | tail -1
sudo rm -rf /usr/share/dotnet /usr/local/lib/android /opt/ghc /opt/hostedtoolcache/CodeQL /usr/local/share/boost 2>/dev/null || true
df -h / | tail -1

echo "== ports Virtax's ingress takes on the host address (80, 443, 53): stop common occupants"
sudo systemctl stop apache2 nginx 2>/dev/null || true
sudo systemctl disable apache2 nginx 2>/dev/null || true
sudo ss -tulnp 'sport = :80 or sport = :443 or sport = :53' || true

echo "== sysctl advised by the installer for machine traffic"
sudo sysctl -w net.ipv4.conf.all.rp_filter=2

echo "== apt lists (the installer needs them to add kernel headers and dkms)"
sudo apt-get update -y

echo "== tools"
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends jq curl ca-certificates openssh-server openssh-client
jq --version
