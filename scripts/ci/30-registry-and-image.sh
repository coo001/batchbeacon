#!/usr/bin/env bash
# Builds the guest image and serves it from a throwaway registry on the runner's loopback, so the Virtax worker can pull it.
# Needs IMAGE_REF (for example 127.0.0.1:5000/batchbeacon/guest:abc123).
set -euo pipefail
mkdir -p diag
exec > >(tee diag/30-registry-and-image.log) 2>&1
: "${IMAGE_REF:?IMAGE_REF is required}"

docker run -d --name bb-registry --restart=no -p 127.0.0.1:5000:5000 registry:2.8.3
for _ in $(seq 1 30); do curl -fsS http://127.0.0.1:5000/v2/ >/dev/null && break; sleep 1; done
curl -fsS http://127.0.0.1:5000/v2/ && echo "registry answers"

docker build --pull -t "$IMAGE_REF" .
docker push "$IMAGE_REF"
curl -fsS http://127.0.0.1:5000/v2/_catalog
echo
docker image inspect "$IMAGE_REF" --format '{{.Id}} {{.Size}} bytes'
