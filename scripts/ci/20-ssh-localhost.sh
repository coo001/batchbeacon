#!/usr/bin/env bash
# virtax-install works over SSH. Point it at this same runner: key pair, authorized_keys, sshd, passwordless sudo check.
set -euo pipefail
mkdir -p diag ~/.ssh
exec > >(tee diag/20-ssh-localhost.log) 2>&1

ip="$(ip -4 route get 1.1.1.1 | awk '{for(i=1;i<=NF;i++) if($i=="src") print $(i+1)}' | head -1)"
dev="$(ip -4 route get 1.1.1.1 | awk '{for(i=1;i<=NF;i++) if($i=="dev") print $(i+1)}' | head -1)"
[ -n "$ip" ] && [ -n "$dev" ] || { echo "::error::could not determine the address and card of the default route"; exit 1; }
echo "host address ${ip} on card ${dev}"

[ -f ~/.ssh/id_ed25519 ] || ssh-keygen -q -t ed25519 -N '' -f ~/.ssh/id_ed25519
touch ~/.ssh/authorized_keys
grep -qxF "$(cat ~/.ssh/id_ed25519.pub)" ~/.ssh/authorized_keys || cat ~/.ssh/id_ed25519.pub >> ~/.ssh/authorized_keys
chmod 700 ~/.ssh; chmod 600 ~/.ssh/authorized_keys ~/.ssh/id_ed25519

sudo systemctl enable --now ssh
sudo systemctl is-active ssh
ssh-keyscan -H "$ip" >> ~/.ssh/known_hosts 2>/dev/null
user="$(id -un)"
ssh -o BatchMode=yes "${user}@${ip}" 'sudo -n true && echo passwordless-sudo-ok && uname -r'

{
  echo "HOST_IP=${ip}"
  echo "HOST_DEV=${dev}"
  echo "HOST_USER=${user}"
} >> "$GITHUB_ENV"
