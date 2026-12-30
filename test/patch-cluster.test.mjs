import test from 'node:test';
import assert from 'node:assert/strict';
import {patch} from '../scripts/ci/patch-cluster.mjs';
// Shape follows the official one-server guide; the real starter may differ, in which case the CI step prints both files.
const starter = `# starter
[cluster]
ssh = "ubuntu@203.0.113.10" # how to reach it
# at = "x"
name_servers = ["1.1.1.1", "8.8.8.8"]

[[cluster.ranges]]
name = "ports"
use = "ports"
blocks = [
  "198.51.100.0/24",
]
only = [{ from = 30000, to = 32767 }]

[[cluster.ranges]]
name = "hosts"
use = "hosts"
blocks = ["198.51.100.0/24"]

[[control]]
name = "ctl-0"

[[worker]]
name = "worker-0"

[worker.storage.pools.local]
file = "/var/lib/virtax/pool.img"
size = "64GiB"

[[ingress]]
name = "ingress-0"
addresses = ["198.51.100.10"]
`;
const o = {user: 'runner', ip: '10.1.0.4', dev: 'eth0', image: 'ghcr.io/example/batchbeacon-guest:abc', version: '0.1.27', pool: '24GiB'};
test('patches only documented keys and appends the guest service', () => {
  const r = patch(starter, o);
  assert.deepEqual(r.missing, []);
  assert.match(r.text, /ssh = "runner@10\.1\.0\.4"/);
  assert.match(r.text, /^at = "10\.1\.0\.4"/m);
  assert.equal((r.text.match(/blocks = \["10\.1\.0\.4\/32"\]/g) || []).length, 2);
  assert.doesNotMatch(r.text, /198\.51\.100\.0\/24/);
  assert.match(r.text, /addresses = \["10\.1\.0\.4"\]/);
  assert.match(r.text, /\[cluster\.worker\]\noutside = "eth0"/);
  assert.match(r.text, /\[release\]\nversion = "0\.1\.27"/);
  assert.match(r.text, /size = "24GiB"/);
  assert.match(r.text, /\[\[cluster\.guest_services\]\]\nname = "batchbeacon"\nimage = "ghcr\.io\/example\/batchbeacon-guest:abc"/);
  assert.match(r.text, /name = "ctl-0"/);
});
test('is idempotent for keys and keeps existing sections', () => {
  const once = patch(starter, o).text;
  const again = patch(once.replace(/\n# BatchBeacon[\s\S]*$/, '\n'), o).text;
  assert.equal((again.match(/\[release\]/g) || []).length, 1);
  assert.equal((again.match(/\[cluster\.worker\]/g) || []).length, 1);
});
