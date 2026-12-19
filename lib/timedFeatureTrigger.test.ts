/** Isolated 追282 verification. No implicit numerical grade. */
export interface A4Check {
  readonly metric: string;
  readonly observed: number | null;
  readonly expected: number | null;
  readonly error: number | null;
  readonly tolerance: number | null;
  readonly pass: boolean | null;
  readonly reason: string | null;
}
function a4Check(
  metric: string, observed: number | null, expected: number | null,
  tolerances: Readonly<Record<string, number>>, reason: string | null = null,
): A4Check {
  const tolerance = Object.prototype.hasOwnProperty.call(tolerances, metric)
    ? tolerances[metric] ?? null : null;
  if (tolerance !== null && (!Number.isFinite(tolerance) || tolerance < 0))
    throw new RangeError('Invalid absolute tolerance: ' + metric);
  if (expected !== null && !Number.isFinite(expected)) throw new RangeError('Invalid reference: ' + metric);
  if (observed === null || !Number.isFinite(observed))
    return {metric,observed:null,expected,error:null,tolerance,pass:null,reason:reason??'observation-unavailable'};
  if (expected === null)
    return {metric,observed,expected,error:null,tolerance,pass:null,reason:reason??'descriptive-only'};
  const error = Math.abs(observed - expected);
  if (!Number.isFinite(error))
    return {metric,observed,expected,error:null,tolerance,pass:null,reason:reason??'difference-not-finite'};
  return {metric,observed,expected,error,tolerance,pass:tolerance===null?null:error<=tolerance,reason};
}

import * as timeA4 from './timedFeatureTrigger.ts';

/** No RNG. Unfiltered command log: never repair duplicate, missing or mistimed commands in the test. */
export function runA4Timing(tolerances: Readonly<Record<string, number>> = {}): A4Check[] {
  const out: A4Check[] = [];
  const read = (key: string, value: number | null, expected: number) => {
    out.push(a4Check('timing.' + key, value, expected, tolerances,
      value === null ? 'missing-or-nonunique-command' : null));
  };
  const flag = (key: string, condition: boolean) => read(key, Number(condition), 1);
  const routes: timeA4.TriggerRoute[] = [
    {inputKind:'onset',target:'spray',action:{kind:'release',count:3}},
    {inputKind:'beat',target:'body',action:{kind:'restart',mode:'ring'}},
  ];
  const make = (scopeId: string) => timeA4.createTimedTrigger({scopeId, routes, enabled:true}, 0);
  const hit = (id: string, timeS: number, kind: timeA4.TriggerKind = 'onset',
    availableS = timeS): timeA4.TriggerInput => ({
    id, kind, timeS, windowStartS:timeS-1/32, windowEndS:timeS, availableS, valid:true, strength:1,
  });
  // Shift only event times (including their analysis windows). Each run starts from a fresh state.
  // Non-chronological delivery, two IDs of the same kind at exactly the same instant.
  const scenario = (label: string, shift: number) => {
    const first = hit('z', 1/8+shift, 'beat');
    const second = hit('a', 1/4+shift);
    const third = hit('b', 1/4+shift);
    const fourth = hit('q', 1/2+shift, 'beat');
    const sim = make(label);
    const batch = sim.advance(1, [third, first, fourth, second]);
    const log = [...batch.commands, ...sim.advance(2).commands];
    read(label+'.inWindow', batch.commands.length, 4);
    read(label+'.total', log.length, 4);
    read(label+'.distinctCommandIds', new Set(log.map(c => c.commandId)).size, 4);
    flag(label+'.order', log.map(c => c.inputId).join(',') === 'z,a,b,q');
    const times = new Map<string,number>();
    for (const e of [first,second,third,fourth]) {
      const key = label+'.'+e.id;
      const rows = log.filter(c => c.inputId === e.id);
      read(key+'.count', rows.length, 1);
      const c = rows.length === 1 ? rows[0] : undefined;
      read(key+'.timeS', c?.timeS ?? null, e.timeS);
      if (c) times.set(e.id, c.timeS);
      flag(key+'.route', e.kind === 'beat'
        ? c?.kind === 'restart' && c.target === 'body' && c.mode === 'ring'
        : c?.kind === 'release' && c.target === 'spray' && c.count === 3);
    }
    return times;
  };
  const base = scenario('base',0);
  const shifted = scenario('shifted',3/16);
  for (const id of ['z','a','b','q']) {
    const a = base.get(id), b = shifted.get(id);
    read('shiftS.'+id, a === undefined || b === undefined ? null : b-a, 3/16);
  }

  // Same payload can arrive as a fresh object. A conflicting payload must never replace it.
  const sim = make('edges');
  const edge = hit('edge',1/8,'beat',1/2);
  const other = hit('edge',1/4);
  const queued = sim.advance(0,[edge,{...edge},other]);
  flag('ingress', queued.ingress.map(r => r.status).join(',') === 'queued,duplicate,conflict');
  read('emptyWindow',queued.commands.length,0);
  read('preAvailability',sim.advance(1/4).commands.length,0);
  const right = sim.advance(1/2,[{...edge}]);
  read('excludedEnd',right.commands.length,0);
  read('stillPending',right.pending,1);
  const left = sim.advance(3/4,[{...edge}]);
  read('includedStart',left.commands.length,1);
  const fired = left.commands.length === 1 ? left.commands[0] : undefined;
  read('originS',fired?.originTimeS ?? null,1/8);
  read('availableS',fired?.availableS ?? null,1/2);
  read('executionS',fired?.timeS ?? null,1/2);
  flag('firstWins',fired?.inputId === 'edge' && fired.kind === 'restart');
  const after = sim.advance(1,[edge,other]);
  flag('afterIngress',after.ingress.map(r => r.status).join(',') === 'duplicate,conflict');
  read('afterReplay',after.commands.length,0);
  const late = sim.advance(2,[hit('late',1/4,'onset',1/2)]);
  read('lateCount',late.commands.length,1);
  const arrived = late.commands.length === 1 ? late.commands[0] : undefined;
  read('lateTimeS',arrived?.timeS ?? null,1);
  read('lateOriginS',arrived?.originTimeS ?? null,1/4);
  read('lateAvailableS',arrived?.availableS ?? null,1/2);
  flag('lateIdentity',arrived?.inputId === 'late');
  read('noDeferredReplay',sim.advance(3).commands.length,0);

  const off = timeA4.createTimedTrigger({scopeId:'off',routes},0).advance(1,[edge]);
  flag('defaultOff',off.reason === 'disabled' && !off.commands.length && !off.pending);
  const invalid = {...edge,valid:false,strength:null,reason:'analysis-gap'};
  const gap = make('gap').advance(1,[invalid,edge,{...hit('quiet',1/4),strength:0}]);
  flag('gapIsNotZero',gap.ingress.map(r => r.status).join(',') === 'invalid,conflict,queued'
    && gap.commands.length === 1 && gap.commands[0]?.inputId === 'quiet');

  const atomic = make('rollback');
  let rejected = false;
  try { atomic.advance(1,[edge,hit('bad',1/2,'beat',1/4)]); }
  catch (err) { rejected = err instanceof RangeError; }
  flag('malformedRejected',rejected);
  const retry = atomic.advance(1,[edge]);
  flag('batchRollback',retry.fromS === 0 && retry.ingress[0]?.status === 'queued'
    && retry.commands.length === 1 && retry.commands[0]?.inputId === edge.id);
  return out;
}
import * as impA4 from './timedFeatureTrigger.ts';

/** A small host consumes every returned command. No second deduplicator masks a retry. */
export function runA4Impulse(tolerances: Readonly<Record<string, number>> = {}): A4Check[] {
  const rows: A4Check[] = [];
  function read(name: string, value: number | null, expected: number) {
    rows.push(a4Check('impulse.' + name, value, expected, tolerances,
      value === null ? 'missing-command' : null));
  }
  function event(id: string, timeS: number, strength: number, availableS = timeS,
    kind: impA4.TriggerKind = 'onset') {
    return {id, kind, timeS, windowStartS:timeS-1/32, windowEndS:timeS,
      availableS, valid:true, strength};
  }
  const J = [4,-2,1] as const;
  const axes = [0,1,2] as const;
  const v0 = [-1,2,0] as const;
  const x0 = [2,-1,1] as const;
  // b and c become available together. d remains an event with zero impulse.
  const source = [event('e',7/8,1/8), event('c',3/8,1/4), event('a',1/8,1),
    event('b',1/4,1/2,3/8), event('d',1/2,0)];
  function run(label: string, steps: number, mass: number, shiftS = 0) {
    const q = impA4.createTimedTrigger({enabled:true, scopeId:'host',
      routes:[{inputKind:'onset',target:'body',action:{kind:'impulse',J}}]},0);
    const events = source.map(e=>event(e.id,e.timeS+shiftS,e.strength,e.availableS+shiftS));
    const v: number[] = [...v0], x: number[] = [...x0];
    const log: impA4.TriggerCommand[] = [];
    let clock = 0, invalidTimes = 0;
    function drift(t: number) {
      for (const i of axes) x[i] = x[i]! + v[i]! * (t-clock);
      clock = t;
    }
    for (let j=1; j<=steps; ++j) {
      const to = j/steps;
      const frame = q.advance(to,events);
      for (const cmd of frame.commands) {
        log.push(cmd);
        if (!(clock<=cmd.timeS && cmd.timeS<to)) ++invalidTimes;
        if (cmd.kind!=='impulse' || cmd.target!=='body') continue;
        drift(cmd.timeS);
        const dv = impA4.deltaVelocity(cmd.J,mass);
        for (const i of axes) v[i] = v[i]! + dv[i];
      }
      drift(to);
    }
    read(label+'.badTimes',invalidTimes,0);
    read(label+'.executions',log.length,events.length);
    read(label+'.unique',new Set(log.map(c=>c.commandId)).size,events.length);
    read(label+'.replay',q.advance(1.25,events).commands.length,0);
    let payloadError = 0;
    for (const e of events) {
      const matches = log.filter(c=>c.inputId===e.id);
      const cmd = matches[0];
      if (matches.length!==1 || cmd?.kind!=='impulse' || cmd.target!=='body' ||
          cmd.timeS!==e.availableS || cmd.originTimeS!==e.timeS ||
          cmd.availableS!==e.availableS || axes.some(i=>cmd.J[i]!==J[i]*e.strength))
        ++payloadError;
    }
    read(label+'.badPayloads',payloadError,0);
    // Independent free-flight solution at t=1: Σ J_i/m, Σ (1-t_i) J_i/m.
    // No use of the module's conversion or returned timestamps in the reference.
    const total = events.reduce((s,e)=>s+e.strength,0);
    const weighted = events.reduce((s,e)=>s+(1-e.availableS)*e.strength,0);
    for (const i of axes) {
      read(label+'.dv.'+i,v[i]!-v0[i],J[i]*total/mass);
      read(label+'.x.'+i,x[i]!,x0[i]+v0[i]+J[i]*weighted/mass);
    }
    return {x,v};
  }
  const coarse = run('coarse',2,2), fine = run('fine',16,2);
  const heavy = run('heavy',2,4), later = run('later',2,2,1/16);
  for (const i of axes) {
    read('step.dv.'+i,fine.v[i]!-coarse.v[i]!,0);
    read('step.x.'+i,fine.x[i]!-coarse.x[i]!,0);
    read('mass.momentum.'+i,4*(heavy.v[i]!-v0[i])-2*(coarse.v[i]!-v0[i]),0);
    read('shift.dv.'+i,later.v[i]!-coarse.v[i]!,0);
    read('shift.x.'+i,later.x[i]!-coarse.x[i]!,-(coarse.v[i]!-v0[i])/16);
  }
  let massErrors = 0;
  for (const m of [0,-1,NaN,Infinity]) {
    try { impA4.deltaVelocity(J,m); }
    catch (err) { if (err instanceof RangeError) ++massErrors; else throw err; }
  }
  read('invalidMass.rejected',massErrors,4);

  // A distinct route pair exercises fixed-count additions and a mode-local clock.
  const q = impA4.createTimedTrigger({enabled:true, scopeId:'aux',
    routes:[{inputKind:'onset',target:'extra',action:{kind:'release',count:3}},
      {inputKind:'beat',target:'osc',action:{kind:'restart',mode:'pulse'}}]},0);
  const aux = [event('r1',1/8,0),event('s1',1/4,1,1/4,'beat'),
    event('r2',3/8,1/2),event('s2',3/8,0,3/8,'beat')];
  const particles = ['original-a','original-b'];
  let restarts = 0, lastRestart: number | null = null;
  for (const end of [0.5,1]) {
    for (const cmd of q.advance(end,aux).commands) {
      if (cmd.kind==='release' && cmd.target==='extra') {
        for (let i=0;i<cmd.count;i++) particles.push(cmd.commandId+':'+i);
      } else if (cmd.kind==='restart' && cmd.target==='osc' && cmd.mode==='pulse') {
        restarts++;
        lastRestart = cmd.timeS;
      }
    }
    const tag = end===1 ? 'afterRetry' : 'initial';
    read(tag+'.particles',particles.length,8);
    read(tag+'.distinctParticles',new Set(particles).size,8);
    read(tag+'.restarts',restarts,2);
    read(tag+'.modeAgeS',lastRestart===null ? null : end-lastRestart,end-3/8);
  }
  return rows;
}

/** No work at import; supply absolute tolerances by metric name if desired. */
export function runA4Checks(tolerances: Readonly<Record<string, number>> = {}): A4Check[] {
  return [...runA4Timing(tolerances),...runA4Impulse(tolerances)];
}
