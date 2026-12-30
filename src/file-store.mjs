import {writeFileSync,renameSync,readFileSync,lstatSync} from 'node:fs';
import {resolve,relative,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
const project=fileURLToPath(new URL('../',import.meta.url));
function inside(file) {
  const target=resolve(file);const rel=relative(project,target);
  if(rel==='..'||rel.startsWith('../')||rel==='') throw new Error('snapshot must stay inside project');
  // Local developer path only. Reject symlink components to keep all reads/writes here.
  let current=target;
  while(current!==resolve(project)) {
    try {if(lstatSync(current).isSymbolicLink()) throw new Error('symlink snapshot path is unsupported');}
    catch(e) {if(e.code!=='ENOENT') throw e;}
    current=dirname(current);
  }
  return target;
}
// Atomic visibility by same-directory rename, not guaranteed power-loss durability.
// One writer per file; not a multi-process database.
export function fileStore(file) {
  const target=inside(file);let snapshot;
  try {snapshot=JSON.parse(readFileSync(target,'utf8'));} catch(e) {if(e.code!=='ENOENT') throw e;}
  return {snapshot,persist(state){const temp=inside(target+'.tmp');writeFileSync(temp,JSON.stringify(state),{flag:'w'});renameSync(temp,target);}};
}
