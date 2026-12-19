/** A4: discrete time-stamped triggers only. All times share one seconds clock. */
export type TriggerKind = 'onset' | 'beat';
export type Vec3 = readonly [number, number, number];

export interface TriggerInput {
  readonly id: string;
  readonly kind: TriggerKind;
  readonly timeS: number;           // physical onset / beat time
  readonly windowStartS: number;
  readonly windowEndS: number;
  readonly availableS: number;      // first causal availability, not retransmission time
  readonly valid: boolean;
  readonly strength: number | null; // dimensionless [0,1] or explicitly missing
  readonly reason?: string;
}

export type TriggerAction =
  | {readonly kind: 'release'; readonly count: number}
  | {readonly kind: 'restart'; readonly mode: string}
  | {readonly kind: 'impulse'; readonly J: Vec3}; // N·s at unit strength in route; actual N·s in command

export interface TriggerRoute {
  readonly inputKind: TriggerKind;
  readonly target: string;
  readonly action: TriggerAction;
}

export interface TriggerConfig {
  readonly enabled?: boolean;
  readonly scopeId: string;
  readonly routes: readonly TriggerRoute[];
}

export type TriggerCommand = TriggerAction & {
  readonly commandId: string;
  readonly inputId: string;
  readonly target: string;
  readonly timeS: number;            // execution, not analysis or display time
  readonly originTimeS: number;
  readonly availableS: number;
};

function triggerLabel(x: unknown): x is string {
  return typeof x === 'string' && x.trim().length > 0;
}
function triggerKind(x: unknown): x is TriggerKind {
  return x === 'onset' || x === 'beat';
}
function triggerVector(v: Vec3): Vec3 {
  if (!Array.isArray(v) || v.length !== 3)
    throw new RangeError('A4: expected a 3-vector');
  const [x, y, z] = v;
  if (![x, y, z].every(Number.isFinite))
    throw new RangeError('A4: nonfinite vector component');
  return Object.freeze([x === 0 ? 0 : x, y === 0 ? 0 : y, z === 0 ? 0 : z] as const);
}

/** Convert a delivered impulse once, with mass in kg. No frame duration factor. */
export function deltaVelocity(J: Vec3, mass: number): Vec3 {
  if (!Number.isFinite(mass) || mass <= 0)
    throw new RangeError('A4: expected a finite positive mass');
  const [x, y, z] = triggerVector(J);
  return triggerVector([x / mass, y / mass, z / mass]);
}

// Keep the map private. Copy route payloads so later edits cannot alter queued actions.
function compileTriggerRoutes(routes: readonly TriggerRoute[]): ReadonlyMap<TriggerKind, TriggerRoute> {
  if (!Array.isArray(routes)) throw new TypeError('A4: expected routes');
  const byKind = new Map<TriggerKind, TriggerRoute>();
  for (const route of routes as readonly TriggerRoute[]) {
    if (!route || !triggerKind(route.inputKind) || !triggerLabel(route.target)
      || byKind.has(route.inputKind) || !route.action)
      throw new RangeError('A4: invalid or duplicate input route');
    const {inputKind, target, action: a} = route;
    let action: TriggerAction;
    switch (a.kind) {
      case 'release':
        if (!Number.isSafeInteger(a.count) || a.count <= 0)
          throw new RangeError('A4: release must add a positive integer count');
        action = Object.freeze({kind: 'release', count: a.count});
        break;
      case 'restart':
        if (!triggerLabel(a.mode)) throw new RangeError('A4: missing mode');
        action = Object.freeze({kind: 'restart', mode: a.mode});
        break;
      case 'impulse':
        action = Object.freeze({kind: 'impulse', J: triggerVector(a.J)});
        break;
      default:
        throw new RangeError('A4: unknown action kind');
    }
    byKind.set(inputKind, Object.freeze({inputKind, target, action}));
  }
  return byKind;
}

function copyTriggerInput(input: TriggerInput): TriggerInput {
  if (!input) throw new TypeError('A4: missing input');
  const {id, kind, timeS, windowStartS, windowEndS, availableS, valid, strength, reason} = input;
  if (!triggerLabel(id) || !triggerKind(kind)
    || ![windowStartS, timeS, windowEndS, availableS].every(Number.isFinite)
    || !(windowStartS <= timeS && timeS <= windowEndS && windowEndS <= availableS)
    || typeof valid !== 'boolean' || (reason !== undefined && !triggerLabel(reason))
    || (valid ? strength === null || !Number.isFinite(strength) || strength < 0 || strength > 1
              : strength !== null || !triggerLabel(reason)))
    throw new RangeError('A4: malformed trigger, time order, strength or missingness');
  return Object.freeze({id, kind, timeS, windowStartS, windowEndS, availableS, valid, strength,
    ...(reason === undefined ? {} : {reason})});
}

function buildTriggerCommand(scopeId: string, input: TriggerInput, route: TriggerRoute,
  timeS: number): TriggerCommand {
  if (!triggerLabel(scopeId) || !input.valid || input.strength === null
    || route.inputKind !== input.kind || !Number.isFinite(timeS) || timeS < input.availableS)
    throw new RangeError('A4: invalid, mismatched or premature dispatch');
  const a = route.action;
  // A discrete release or restart remains a single fixed action even at zero strength.
  const action: TriggerAction = a.kind !== 'impulse' ? a : {
    kind: 'impulse',
    J: triggerVector([a.J[0] * input.strength, a.J[1] * input.strength, a.J[2] * input.strength])
  };
  return Object.freeze({...action, commandId: JSON.stringify([scopeId, input.id]),
    inputId: input.id, target: route.target, timeS, originTimeS: input.timeS, availableS: input.availableS});
}

export interface TriggerIngress {
  readonly inputId: string;
  readonly status: 'queued' | 'duplicate' | 'conflict' | 'invalid' | 'unrouted';
  readonly reason: string | null;
}

export interface TriggerFrame {
  readonly fromS: number;
  readonly toS: number;
  readonly commands: readonly TriggerCommand[];
  readonly ingress: readonly TriggerIngress[];
  readonly pending: number;
  readonly reason: string | null;
}

export interface TimedTrigger {
  readonly timeS: number;
  advance(toS: number, arrivals?: readonly TriggerInput[]): TriggerFrame;
}

function sameTrigger(a: TriggerInput, b: TriggerInput): boolean {
  return a.id === b.id && a.kind === b.kind && a.timeS === b.timeS &&
    a.windowStartS === b.windowStartS && a.windowEndS === b.windowEndS &&
    a.availableS === b.availableS && a.valid === b.valid &&
    a.strength === b.strength && a.reason === b.reason;
}

// Min-heap keyed by physical time, then raw UTF-16 input ID, never locale or frame index.
function beforeTrigger(a: TriggerCommand, b: TriggerCommand): boolean {
  return a.timeS < b.timeS || (a.timeS === b.timeS && a.inputId < b.inputId);
}

function enqueueTrigger(q: TriggerCommand[], command: TriggerCommand): void {
  let i = q.length;
  while (i > 0) {
    const parent = Math.floor((i - 1) / 2);
    if (!beforeTrigger(command, q[parent]!)) break;
    q[i] = q[parent]!;
    i = parent;
  }
  q[i] = command;
}

function takeTrigger(q: TriggerCommand[]): TriggerCommand {
  const first = q[0]!;
  const tail = q.pop()!;
  if (q.length > 0) {
    let i = 0;
    while (2 * i + 1 < q.length) {
      let child = 2 * i + 1;
      if (child + 1 < q.length && beforeTrigger(q[child + 1]!, q[child]!)) child++;
      if (!beforeTrigger(q[child]!, tail)) break;
      q[i] = q[child]!;
      i = child;
    }
    q[i] = tail;
  }
  return first;
}

/**
 * One instance owns one uninterrupted run. The first well-formed payload owns
 * its ID, including invalid/unrouted inputs. No eviction or automatic retry.
 * Host-side application across failures/restarts needs its own commandId ledger.
 */
export function createTimedTrigger(config: TriggerConfig, startS: number): TimedTrigger {
  if (!Number.isFinite(startS)) throw new RangeError('startS must be finite');
  const { enabled = false } = config;
  if (typeof enabled !== 'boolean') throw new TypeError('enabled must be boolean');
  const scopeId = enabled ? config.scopeId : '';
  if (enabled && !triggerLabel(scopeId)) throw new TypeError('scopeId must be nonblank');
  const routes = enabled ? compileTriggerRoutes(config.routes) : undefined;
  const seen = new Map<string, TriggerInput>();
  const queue: TriggerCommand[] = [];
  let cursor = startS;
  let busy = false;

  function advance(toS: number, arrivals: readonly TriggerInput[] = []): TriggerFrame {
    if (busy) throw new Error('reentrant advance');
    if (!Number.isFinite(toS) || toS < cursor) throw new RangeError('invalid end time');
    busy = true;
    try {
      const fromS = cursor;
      const ingress: TriggerIngress[] = [];
      const commands: TriggerCommand[] = [];
      if (routes) {
        if (!Array.isArray(arrivals)) throw new TypeError('arrivals must be an array');
        // Validate and compile the entire batch before changing any persistent state.
        const staged = new Map<string, TriggerInput>();
        const additions: TriggerCommand[] = [];
        for (const raw of arrivals as readonly TriggerInput[]) {
          const input = copyTriggerInput(raw);
          const inputId = input.id;
          const previous = staged.get(inputId) ?? seen.get(inputId);
          if (previous) {
            const status = sameTrigger(input, previous) ? 'duplicate' : 'conflict';
            ingress.push(Object.freeze({ inputId, status, reason: status }));
            continue;
          }
          staged.set(inputId, input);
          if (!input.valid) {
            ingress.push(Object.freeze({ inputId, status: 'invalid', reason: input.reason ?? 'invalid' }));
            continue;
          }
          const route = routes.get(input.kind);
          if (!route) {
            ingress.push(Object.freeze({ inputId, status: 'unrouted', reason: 'unrouted' }));
            continue;
          }
          // Late input is applied at the cursor, never retroactively.
          const at = Math.max(input.timeS, input.availableS, fromS);
          additions.push(buildTriggerCommand(scopeId, input, route, at));
          ingress.push(Object.freeze({ inputId, status: 'queued',
            reason: fromS > input.availableS ? 'late-arrival' : null }));
        }
        for (const [id, input] of staged) seen.set(id, input);
        for (const command of additions) enqueueTrigger(queue, command);
        // Contiguous [fromS, toS); even an empty interval may receive a batch.
        while (queue.length && queue[0]!.timeS < toS) commands.push(takeTrigger(queue));
      }
      cursor = toS;
      return Object.freeze({
        fromS, toS, commands: Object.freeze(commands), ingress: Object.freeze(ingress),
        pending: queue.length, reason: enabled ? null : 'disabled'
      });
    } finally {
      busy = false;
    }
  }

  return Object.freeze({ get timeS() { return cursor; }, advance });
}
