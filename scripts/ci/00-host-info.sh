#!/usr/bin/env bash
# Prints what the runner offers. Never fails the job on its own; 10-check-kernel.sh decides.
set -uo pipefail
mkdir -p diag
{
  echo "== date";            date -u +%FT%TZ
  echo "== uname";           uname -a
  echo "== os-release";      cat /etc/os-release
  echo "== cpu";             nproc; lscpu | grep -E 'Model name|Virtualization|Hypervisor|Flags' | cut -c1-200
  echo "== memory";          free -h
  echo "== disk";            df -h / /var /mnt 2>/dev/null
  echo "== /dev/kvm";        ls -l /dev/kvm 2>&1
  echo "== kvm modules";     lsmod | grep -i kvm || echo "(no kvm modules listed)"
  echo "== glibc";           ldd --version | head -1
  echo "== systemd";         systemctl --version | head -1
  echo "== docker";          docker --version 2>&1; docker info --format '{{.ServerVersion}} {{.Driver}}' 2>&1
  echo "== network";         ip -br -4 addr; ip route get 1.1.1.1 2>&1
  echo "== listening ports"; sudo ss -tulnp 2>&1 | head -40
  echo "== firewall";        (sudo ufw status 2>&1 | head -3); (sudo iptables -S FORWARD 2>&1 | head -5)
  echo "== sysctl rp_filter"; sysctl net.ipv4.conf.all.rp_filter 2>&1
} 2>&1 | tee diag/00-host-info.log
