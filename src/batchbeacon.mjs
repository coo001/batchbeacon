// BatchBeacon core: deterministic batch jobs with progress receipts, retunable transforms and an order-sensitive digest.
// Original hackathon code. Pure computation: no network, shell, VM or cloud operations.
import {createHash} from 'node:crypto';
const copy = x => structuredClone(x);
const KEY = /^[a-zA-Z0-9_-]{1,80}$/;
export const IDENTITY = Object.freeze({kind:'identity'});

export function validateTransform(t = IDENTITY) {
  if (!t || typeof t !== 'object' || Array.isArray(t)) throw new Error('transform must be an object');
  switch (t.kind) {
    case 'identity': return {kind:'identity'};
    case 'scale':
      if (!Number.isFinite(t.factor) || t.factor === 0 || Math.abs(t.factor) > 1000) throw new Error('scale factor must be finite, non-zero, at most 1000 in magnitude');
      return {kind:'scale', factor:t.factor};
    case 'offset':
      if (!Number.isFinite(t.add) || Math.abs(t.add) > 1e12) throw new Error('offset add must be finite');
      return {kind:'offset', add:t.add};
    case 'clamp':
      if (!Number.isFinite(t.min) || !Number.isFinite(t.max) || t.min > t.max) throw new Error('clamp needs finite min <= max');
      return {kind:'clamp', min:t.min, max:t.max};
    default: throw new Error('unknown transform kind');
  }
}
export function applyTransform(t, v) {
  switch (t.kind) {
    case 'scale': return v * t.factor;
    case 'offset': return v + t.add;
    case 'clamp': return Math.min(t.max, Math.max(t.min, v));
    default: return v;
  }
}
function validate(request) {
  if (!request || typeof request.key !== 'string' || !KEY.test(request.key)) throw new Error('invalid idempotency key');
  if (!Array.isArray(request.rows) || request.rows.length > 10000) throw new Error('rows must be an array with at most 10000 records');
  const work = request.work ?? 0;
  if (!Number.isInteger(work) || work < 0 || work > 100000) throw new Error('work must be an integer 0..100000');
  return {key:request.key, work, transform:validateTransform(request.transform ?? IDENTITY), rows:request.rows.map(row => {
    if (!row || typeof row.group !== 'string' || row.group.length < 1 || row.group.length > 100 || !Number.isFinite(row.value)) throw new Error('each record needs a group and finite value');
    return {group:row.group, value:row.value};
  })};
}
// Deterministic stand-in for per-record enrichment cost. It never changes a result.
function burn(rounds) {
  let block = Buffer.alloc(32, 7);
  for (let i = 0; i < rounds; i++) block = createHash('sha256').update(block).digest();
  return block[0];
}
export class BatchBeacon {
  constructor({snapshot, persist = () => {}} = {}) {
    this.state = snapshot ? copy(snapshot) : {version:1,sequence:0,jobs:{},events:[]};
    if (this.state.version !== 1) throw new Error('unsupported snapshot version');
    this.persist = persist;
    this.paused = false;
  }
  transact(action) {
    const before = copy(this.state);
    try { const result = action(); this.persist(copy(this.state)); return copy(result); }
    catch (e) { this.state = before; throw e; }
  }
  emit(job,kind) {
    this.state.events.push({sequence:++this.state.sequence,job:job.key,kind,processed:job.cursor,total:job.rows.length});
  }
  submit(request) {
    const clean = validate(request);
    const existing = Object.hasOwn(this.state.jobs,clean.key) ? this.state.jobs[clean.key] : undefined;
    if (existing) {
      if (JSON.stringify(existing.rows) !== JSON.stringify(clean.rows) || existing.work !== clean.work || JSON.stringify(existing.initial) !== JSON.stringify(clean.transform)) throw new Error('idempotency key already used with different input');
      return this.status(clean.key);
    }
    if (Object.keys(this.state.jobs).length >= 1000) throw new Error('job capacity reached');
    return this.transact(() => {
      const job = {key:clean.key,rows:clean.rows,work:clean.work,transform:clean.transform,initial:clean.transform,applied:[{from:0,transform:clean.transform}],
        cursor:0,phase:'queued',result:[],digest:'',workUnits:0};
      Object.defineProperty(this.state.jobs,clean.key,{value:job,enumerable:true,writable:true,configurable:true});
      this.emit(job,'queued'); return this.status(job.key);
    });
  }
  require(key) { if (!Object.hasOwn(this.state.jobs,key)) throw new Error('unknown job'); return this.state.jobs[key]; }
  status(key) {
    const {rows,...job} = this.require(key);
    return copy({...job,total:rows.length,progress:rows.length ? job.cursor/rows.length : job.phase==='completed'?1:0});
  }
  // Changes the transform for records not yet processed. Records already counted are never recomputed.
  retune(key, transform) {
    const clean = validateTransform(transform);
    const job = this.require(key);
    if (['completed','cancelled'].includes(job.phase)) throw new Error('job is finished and cannot be retuned');
    return this.transact(() => {
      job.transform = clean;
      const last = job.applied[job.applied.length-1];
      if (last.from === job.cursor) last.transform = clean; else job.applied.push({from:job.cursor,transform:clean});
      this.emit(job,'retuned'); return this.status(key);
    });
  }
  step(key,limit=100) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error('step limit must be 1..1000');
    const job = this.require(key);
    if (this.paused || ['completed','cancelled'].includes(job.phase)) return this.status(key);
    return this.transact(() => {
      job.phase = 'running';
      const stop = Math.min(job.cursor+limit,job.rows.length);
      let digest = job.digest;
      while (job.cursor < stop) {
        const row = job.rows[job.cursor];
        const value = applyTransform(job.transform,row.value);
        if (!Number.isFinite(value)) throw new Error('numeric overflow');
        if (job.work) burn(job.work);
        let group = job.result.find(x => x.group === row.group);
        if (!group) { group={group:row.group,count:0,sum:0,min:value,max:value};job.result.push(group); }
        const sum=group.sum+value;
        if (!Number.isFinite(sum)) throw new Error('numeric overflow');
        group.count++;group.sum=sum;group.min=Math.min(group.min,value);group.max=Math.max(group.max,value);
        digest = createHash('sha256').update(`${digest}|${job.cursor}|${row.group}|${value}`).digest('hex');
        job.workUnits += job.work;
        job.cursor++;
      }
      job.digest = digest;
      job.result.sort((a,b)=>a.group<b.group?-1:a.group>b.group?1:0);
      job.phase=job.cursor===job.rows.length?'completed':'running';
      this.emit(job,job.phase==='completed'?'completed':'progress');return this.status(key);
    });
  }
  cancel(key) {
    const job=this.require(key);
    if (['completed','cancelled'].includes(job.phase)) return this.status(key);
    return this.transact(()=>{job.phase='cancelled';this.emit(job,'cancelled');return this.status(key);});
  }
  events(after=0) { if (!Number.isInteger(after)||after<0) throw new Error('invalid event cursor');return copy(this.state.events.filter(e=>e.sequence>after)); }
  jobCount() { return Object.keys(this.state.jobs).length; }
  snapshot() { return copy(this.state); }
  pause() { this.paused=true; }
  resume() { this.paused=false; }
}
