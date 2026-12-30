#!/usr/bin/env bash
# Runs on success and failure. Collects logs into diag/ (uploaded as an artifact) and prints the tails into the job log.
# Never copies .virtax-state (cluster keys) or any API key.
set -uo pipefail
mkdir -p diag
export PATH="$HOME/.local/bin:$PATH"
run() { local name="$1"; shift; { echo "\$ $*"; "$@" 2>&1; } > "diag/${name}.log" || true; }

run dmesg-tail           bash -c 'sudo dmesg | tail -n 300'
run kernel-journal-tail  bash -c 'sudo journalctl -k --no-pager -n 300'
run kvm                  bash -c 'ls -l /dev/kvm; lsmod | grep -i -E "kvm|virtax"'
run dkms-status          bash -c 'dkms status; ls /var/lib/dkms 2>/dev/null; for f in /var/lib/dkms/virtax-host/*/build/make.log; do echo "== $f"; tail -n 80 "$f"; done'
run module-info          bash -c 'modinfo virtax_host 2>&1 | head -20; cat /sys/module/virtax_host/parameters/abi'
run virtax-units         bash -c 'systemctl list-units "virtax*" --all --no-pager'
for unit in $(systemctl list-unit-files 'virtax-*' --no-legend 2>/dev/null | awk '{print $1}'); do
  run "journal-${unit}" bash -c "sudo journalctl -u ${unit} --no-pager -n 400"
done
run sshd-journal         bash -c 'sudo journalctl -u ssh --no-pager -n 60'
run virtax-state-names   bash -c 'ls -la cluster/.virtax-state | sed "s/api-key.*/api-key (not shown)/"'
run var-lib-virtax       bash -c 'sudo ls -laR /var/lib/virtax 2>/dev/null | head -80'
run host-files-listing   bash -c 'sudo ls -la /etc/virtax* /usr/src 2>/dev/null | head -60'
run df                   bash -c 'df -h; free -h'
run ports                bash -c 'sudo ss -tulnp'
run processes            bash -c 'ps aux --sort=-%mem | head -25'
run iptables-forward     bash -c 'sudo iptables -S FORWARD | head -20'
run docker               bash -c 'docker ps -a; docker logs bb-registry 2>&1 | tail -n 60; curl -s http://127.0.0.1:5000/v2/_catalog'
run vx-node-list         vx node list
run vx-machine-list      vx machine list
run vx-guest-service     vx guest-service list
run vx-point-list        vx point list
run vx-disk-list         vx disk list
if command -v vx >/dev/null 2>&1; then
  for m in $(vx machine list --json 2>/dev/null | jq -r '.machines[].id' 2>/dev/null); do
    run "vx-machine-get-${m}" vx machine get "$m"
    run "vx-machine-logs-${m}" bash -c "vx machine logs ${m} | tail -n 120"
    run "vx-machine-guestlogs-${m}" bash -c "vx machine exec ${m} -- sh -c 'ls -la /virtax/services /run/virtax/services 2>&1; ps -ef 2>&1 | head -30'"
  done
fi

# The installer log contains the throwaway cluster's operator key (via ::add-mask::). Strip it before the upload.
sed -i -E 's/vxk_[0-9A-Za-z]+/vxk_REDACTED/g' diag/*.log

echo "================ diagnostics summary (tails) ================"
for f in diag/dmesg-tail.log diag/dkms-status.log diag/journal-virtax-control.service.log diag/journal-virtax-worker.service.log diag/journal-virtax-storage.service.log diag/vx-machine-list.log diag/docker.log; do
  [ -s "$f" ] || continue
  echo "::group::${f}"; tail -n 60 "$f"; echo "::endgroup::"
done
ls -la diag | head -80
