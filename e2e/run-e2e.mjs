// CLI: node e2e/run-e2e.mjs   (VIRTAX_API, VIRTAX_API_KEY and E2E_IMAGE in the environment)
import {mkdirSync, writeFileSync} from 'node:fs';
import {connect, MiB} from 'virtax';
import {configFromEnv} from './scenario.mjs';
import {runScenario, summarize} from './driver.mjs';

const cfg = configFromEnv();
const deadlineMs = Number(process.env.E2E_DEADLINE_MS || 11 * 60 * 1000);
mkdirSync(cfg.outDir, {recursive: true});
const lines = [];
const log = line => { const l = `${new Date().toISOString()} ${line}`; lines.push(l); console.log(l); };
let R;
const write = () => {
  writeFileSync(`${cfg.outDir}/results.json`, JSON.stringify(R, null, 2));
  writeFileSync(`${cfg.outDir}/summary.md`, summarize(R));
  writeFileSync(`${cfg.outDir}/e2e.log`, lines.join('\n') + '\n');
};
// Watchdog: a hung call must not swallow the partial results.
const timer = setTimeout(() => {
  R = R ?? {schema: 1, mode: 'real-virtax', params: cfg, stages: [], checks: [], measurements: {}, infos: {}};
  R.verdict = 'timeout'; R.error = {message: `scenario exceeded ${deadlineMs} ms`}; log(`[fatal] ${R.error.message}`);
  write(); process.exit(1);
}, deadlineMs);
try {
  const client = await connect(); // endpoint and key come from VIRTAX_API / VIRTAX_API_KEY, as vx reads them
  R = await runScenario({client, cfg, MiB, log, onResult: r => { R = r; }});
  await client.close?.().catch(() => {});
} catch (e) {
  R = R ?? {schema: 1, mode: 'real-virtax', params: cfg, stages: [], checks: [], measurements: {}, infos: {}};
  R.verdict = 'error'; R.error = {message: String(e?.message ?? e)};
  log(`[fatal] ${R.error.message}`);
}
clearTimeout(timer);
write();
console.log(`\nverdict: ${R.verdict}`);
process.exit(R.verdict === 'pass' ? 0 : 1);
