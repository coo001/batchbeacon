// Patches the starter single-node cluster.toml written by `virtax-install init --example single-node`.
// It only sets keys the official one-server guide names (ssh, at, ranges' blocks, ingress addresses, worker outside, pool size),
// pins [release] version, and appends the BatchBeacon guest service. Section-aware, comment-preserving.
// Usage: node patch-cluster.mjs cluster.toml --user U --ip IP --dev DEV --image REF --version V --pool 32GiB
import {readFileSync, writeFileSync} from 'node:fs';

export function patch(text, o) {
  const lines = text.split('\n');
  const sections = [{header: '', lines: []}];
  for (const line of lines) {
    const m = /^\s*(\[\[?[^\]]+\]\]?)\s*(#.*)?$/.exec(line);
    if (m) sections.push({header: m[1].replace(/\s+/g, ''), lines: [line]}); else sections.at(-1).lines.push(line);
  }
  const touched = new Set();
  const setKey = (sec, key, value) => {
    const re = new RegExp(`^\\s*${key}\\s*=`);
    const i = sec.lines.findIndex((l, n) => (n > 0 || sec.header === '') && re.test(l));
    if (i >= 0) {
      let end = i + 1;
      if (/=\s*\[/.test(sec.lines[i]) && !/\]/.test(sec.lines[i])) { while (end < sec.lines.length && !/\]/.test(sec.lines[end])) end++; end++; }
      sec.lines.splice(i, end - i, `${key} = ${value}`);
    } else sec.lines.splice(sec.header ? 1 : 0, 0, `${key} = ${value}`);
    touched.add(`${sec.header}:${key}`);
  };
  const q = s => JSON.stringify(s);
  const ensure = header => { let s = sections.find(x => x.header === header); if (!s) { sections.at(-1).lines.push(''); s = {header, lines: [header]}; sections.push(s); } return s; };

  for (const sec of sections) {
    if (sec.header === '[cluster]') { setKey(sec, 'ssh', q(`${o.user}@${o.ip}`)); setKey(sec, 'at', q(o.ip)); }
    else if (sec.header === '[[cluster.ranges]]') setKey(sec, 'blocks', `[${q(o.ip + '/32')}]`);
    else if (sec.header === '[[ingress]]') setKey(sec, 'addresses', `[${q(o.ip)}]`);
    else if (/^\[+worker\.storage\.pools\.local\]+$/.test(sec.header) || /^\[+cluster\.worker\.storage\.pools\.local\]+$/.test(sec.header)) setKey(sec, 'size', q(o.pool));
  }
  setKey(ensure('[cluster.worker]'), 'outside', q(o.dev));
  setKey(ensure('[release]'), 'version', q(o.version));

  const guest = [
    '', '# BatchBeacon guest service (added by scripts/ci/patch-cluster.mjs)', '[[cluster.guest_services]]',
    'name = "batchbeacon"', `image = ${q(o.image)}`,
    'command = ["/usr/local/bin/node", "/app/guest/main.mjs"]',
    'hooks = ["before-capture", "after-start-from-point", "after-wake"]', '',
  ];
  let out = sections.flatMap(s => s.lines).join('\n').replace(/\n+$/, '\n') + guest.join('\n');
  const need = ['[cluster]:ssh', '[cluster]:at', '[[cluster.ranges]]:blocks', '[[ingress]]:addresses', '[cluster.worker]:outside', '[release]:version'];
  const missing = need.filter(k => !touched.has(k));
  return {text: out, missing, poolTouched: [...touched].some(k => k.endsWith(':size'))};
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [file, ...rest] = process.argv.slice(2);
  const o = {}; for (let i = 0; i < rest.length; i += 2) o[rest[i].replace(/^--/, '')] = rest[i + 1];
  for (const k of ['user', 'ip', 'dev', 'image', 'version', 'pool']) if (!o[k]) { console.error(`missing --${k}`); process.exit(2); }
  const {text, missing, poolTouched} = patch(readFileSync(file, 'utf8'), o);
  if (missing.length) { console.error(`::error::patch could not set: ${missing.join(', ')}`); process.exit(1); }
  if (!poolTouched) console.error('::warning::no [worker.storage.pools.local] section found; pool size left as the starter wrote it');
  writeFileSync(file, text);
}
