/**
 * XPBD cloth bake stepper (layer-2 bake solver, slice S3).
 *
 * Grid sheet (n x n vertices) with structural / shear / bend
 * distance links, self-collision through a spatial hash, and
 * floor collision. Runs on the plain particle state of
 * bakeRunner, so checkpoint chaining works unchanged; the
 * topology (links, pinned set) is scene data held by the
 * stepper, never simulation state.
 *
 * The collision form carries two measured findings:
 *
 * (1) S-C sweep (BAKE_SC1_RESULT_RECORD): positional push-out
 *     alone reduced penetrating pairs from 7,314 to 1 but the
 *     sheet never settled, because contacts did not remove
 *     the approaching normal velocity. This stepper therefore
 *     records each substep's contacts and, in a velocity pass,
 *     removes the approaching normal component and damps the
 *     tangential relative velocity (contact friction).
 *
 * (2) S3 diagnosis (BAKE_IMPL_S3_RECORD): iterating the
 *     position solve harder trades penetration for energy —
 *     at thickness 0.02 / substeps 10, one iteration left 116
 *     penetrating pairs with a settled sheet (tail speed
 *     0.056), two iterations reached 0 pairs but the velocity
 *     reconstruction turned the larger corrections into a
 *     tail speed of 6.39. The resolution is ordering, not
 *     force: with `lateCollision`, velocities are
 *     reconstructed from the link-solved positions FIRST and
 *     the floor / self-collision projections run afterwards
 *     as a positional-only pass, so push-out displacement
 *     never becomes velocity; the contact velocity pass then
 *     removes exactly the approaching part.
 */
import { xpbdAlphaTilde, xpbdDeltaLambda } from './xpbdConstraints';
import type { BakeParticleState, BakeStepper } from './bakeRunner';

export interface ClothLink {
  a: number;
  b: number;
  rest: number;
  bend: boolean;
}

export interface ClothSheet {
  state: BakeParticleState;
  links: ClothLink[];
  /** Vertex indices with inverse mass 0. */
  pinned: number[];
  n: number;
}

/** Build a flat sheet in the xz-plane at height y, spanning
 *  [start, start + size] in x and z. */
export function createClothSheet(args: {
  n: number;
  size?: number;
  y?: number;
  start?: number;
  pinTopRow?: boolean;
}): ClothSheet {
  if (!Number.isInteger(args.n) || args.n < 1) {
    throw new Error(`createClothSheet: n must be a positive integer (got ${args.n})`);
  }
  const n = args.n;
  const size = args.size ?? 0.8;
  const y = args.y ?? 0.8;
  const start = args.start ?? 0.1;
  const count = n * n;
  const positions = new Float32Array(count * 3);
  for (let iy = 0; iy < n; iy++) {
    for (let ix = 0; ix < n; ix++) {
      const i = iy * n + ix;
      // n == 1 is a single vertex: the span fraction is 0,
      // not ix / (n - 1) = 0 / 0 (MED-05, review S2 #15).
      const u = n > 1 ? ix / (n - 1) : 0;
      const w = n > 1 ? iy / (n - 1) : 0;
      positions[i * 3] = start + u * size;
      positions[i * 3 + 1] = y;
      positions[i * 3 + 2] = start + w * size;
    }
  }
  const restLen = (a: number, b: number) => Math.hypot(
    positions[b * 3] - positions[a * 3],
    positions[b * 3 + 1] - positions[a * 3 + 1],
    positions[b * 3 + 2] - positions[a * 3 + 2],
  );
  const links: ClothLink[] = [];
  const idx = (x: number, yy: number) => yy * n + x;
  for (let iy = 0; iy < n; iy++) {
    for (let ix = 0; ix < n; ix++) {
      const i = idx(ix, iy);
      if (ix + 1 < n) links.push({ a: i, b: idx(ix + 1, iy), rest: restLen(i, idx(ix + 1, iy)), bend: false });
      if (iy + 1 < n) links.push({ a: i, b: idx(ix, iy + 1), rest: restLen(i, idx(ix, iy + 1)), bend: false });
      if (ix + 1 < n && iy + 1 < n) {
        links.push({ a: i, b: idx(ix + 1, iy + 1), rest: restLen(i, idx(ix + 1, iy + 1)), bend: false });
        links.push({ a: idx(ix + 1, iy), b: idx(ix, iy + 1), rest: restLen(idx(ix + 1, iy), idx(ix, iy + 1)), bend: false });
      }
      if (ix + 2 < n) links.push({ a: i, b: idx(ix + 2, iy), rest: restLen(i, idx(ix + 2, iy)), bend: true });
      if (iy + 2 < n) links.push({ a: i, b: idx(ix, iy + 2), rest: restLen(i, idx(ix, iy + 2)), bend: true });
    }
  }
  const pinned: number[] = [];
  if (args.pinTopRow) for (let ix = 0; ix < n; ix++) pinned.push(idx(ix, 0));
  return {
    state: { positions, velocities: new Float32Array(count * 3), ages: new Float32Array(count) },
    links,
    pinned,
    n,
  };
}

export interface ClothBakeOptions {
  fps: number;
  substeps: number;
  gravity?: number;
  compliance?: number;
  bendCompliance?: number;
  /** Self-collision thickness (minimum vertex distance). */
  thickness?: number;
  selfCollision?: boolean;
  /** Global velocity damping factor per step (0..1). */
  damping?: number;
  /** Iterations of the link solve inside each substep. */
  solveIterations?: number;
  /** Run floor + self-collision after the velocity
   *  reconstruction, as a positional-only pass (see the
   *  header's finding (2)). */
  lateCollision?: boolean;
  /** Iterations of the late collision pass. A single
   *  Gauss-Seidel sweep leaves residual penetrations in a
   *  loaded multi-layer pile (later corrections disturb
   *  earlier pairs); the projections are cheap next to the
   *  link solve, so they iterate on their own. */
  lateCollisionIterations?: number;
  /** Tangential relative-velocity damping at contacts in
   *  the velocity pass (0..1, 1 = full stop). */
  contactFriction?: number;
  /** Opt-in read-only outlet for the stepper's contact
   *  pairs (see createClothContactOutlet). Observation
   *  only: the solver never reads it back, and bake output
   *  is byte-identical with or without it. */
  contactOutlet?: ClothContactOutlet;
}

interface Contact { i: number; j: number; nx: number; ny: number; nz: number }

/** One contact pair as published by the contact outlet:
 *  vertex `i` against vertex `j`, or against the floor
 *  when `j` is -1, with the contact normal (unit vector
 *  from `i` toward `j`; (0, 1, 0) for the floor). Same
 *  shape as the stepper's internal Contact. */
export interface ClothContactPair {
  i: number;
  j: number;
  nx: number;
  ny: number;
  nz: number;
}

/** The contact list of one substep, as consumed by the
 *  contact velocity pass of that substep. `frame` is the
 *  frame index handed to the stepper (or its internal
 *  call counter when the caller passes none). */
export interface ClothContactObservation {
  frame: number;
  substep: number;
  contacts: ClothContactPair[];
}

/** One maximal run of consecutive frames in which a pair
 *  was observed in at least one substep. Frames are
 *  inclusive at both ends; a pair that separates and
 *  later reappears opens a new span. */
export interface ClothContactPairSpan {
  startFrame: number;
  endFrame: number;
}

/** Per-pair aggregate over everything an outlet has
 *  recorded: the pair's identity, its contact spans
 *  (formation / continuation / separation are readable
 *  from the span boundaries), the total number of
 *  substep observations, and the most recent normal. */
export interface ClothContactPairRecord {
  i: number;
  j: number;
  firstFrame: number;
  lastFrame: number;
  observations: number;
  spans: ClothContactPairSpan[];
  lastNormal: { nx: number; ny: number; nz: number };
}

/** Read-only contact outlet for the cloth bake stepper
 *  (registration #452, the observation surface #448
 *  builds on). Attach one through
 *  `ClothBakeOptions.contactOutlet`; the stepper then
 *  records, per substep, a copy of the exact contact
 *  list its velocity pass is about to consume — the
 *  most recent projection's list, or the per-pair union
 *  under `lateCollision`. Recording never feeds back
 *  into the solve. */
export interface ClothContactOutlet {
  /** Called by the stepper once per substep. The
   *  contacts are copied; later substeps never mutate
   *  what was recorded. */
  record(frame: number, substep: number, contacts: readonly ClothContactPair[]): void;
  /** Every recorded observation, in order. Returns
   *  fresh copies; mutating them does not affect the
   *  outlet. */
  observations(): ClothContactObservation[];
  /** Per-pair aggregates, sorted by (i, j). */
  pairs(): ClothContactPairRecord[];
  /** Drop all recorded observations. */
  reset(): void;
}

export function createClothContactOutlet(): ClothContactOutlet {
  const log: ClothContactObservation[] = [];
  return {
    record(frame, substep, contacts) {
      log.push({
        frame,
        substep,
        contacts: contacts.map((c) => ({ i: c.i, j: c.j, nx: c.nx, ny: c.ny, nz: c.nz })),
      });
    },
    observations() {
      return log.map((o) => ({
        frame: o.frame,
        substep: o.substep,
        contacts: o.contacts.map((c) => ({ ...c })),
      }));
    },
    pairs() {
      const byPair = new Map<string, {
        i: number; j: number; frames: Set<number>; observations: number;
        lastNormal: { nx: number; ny: number; nz: number };
      }>();
      for (const o of log) {
        for (const c of o.contacts) {
          const key = `${c.i},${c.j}`;
          let rec = byPair.get(key);
          if (!rec) {
            rec = { i: c.i, j: c.j, frames: new Set(), observations: 0, lastNormal: { nx: c.nx, ny: c.ny, nz: c.nz } };
            byPair.set(key, rec);
          }
          rec.frames.add(o.frame);
          rec.observations++;
          rec.lastNormal = { nx: c.nx, ny: c.ny, nz: c.nz };
        }
      }
      const out: ClothContactPairRecord[] = [];
      for (const rec of byPair.values()) {
        const frames = [...rec.frames].sort((a, b) => a - b);
        const spans: ClothContactPairSpan[] = [];
        for (const f of frames) {
          const last = spans[spans.length - 1];
          if (last && f === last.endFrame + 1) last.endFrame = f;
          else spans.push({ startFrame: f, endFrame: f });
        }
        out.push({
          i: rec.i,
          j: rec.j,
          firstFrame: frames[0],
          lastFrame: frames[frames.length - 1],
          observations: rec.observations,
          spans,
          lastNormal: rec.lastNormal,
        });
      }
      out.sort((a, b) => (a.i - b.i) || (a.j - b.j));
      return out;
    },
    reset() {
      log.length = 0;
    },
  };
}

export function createClothBakeStepper(sheet: ClothSheet, opts: ClothBakeOptions): BakeStepper {
  // Input defenses (MED-05, review S2 #15): fps, substeps
  // and thickness flow straight into dt, the substep length
  // and the spatial-hash cell size, where a zero, negative
  // or non-finite value silently produced NaN state or a
  // broken hash instead of an error.
  if (!Number.isFinite(opts.fps) || opts.fps <= 0) {
    throw new Error(`createClothBakeStepper: fps must be a positive finite number (got ${opts.fps})`);
  }
  if (!Number.isInteger(opts.substeps) || opts.substeps < 1) {
    throw new Error(`createClothBakeStepper: substeps must be a positive integer (got ${opts.substeps})`);
  }
  if (opts.thickness !== undefined && (!Number.isFinite(opts.thickness) || opts.thickness <= 0)) {
    throw new Error(`createClothBakeStepper: thickness must be a positive finite number (got ${opts.thickness})`);
  }
  const n = sheet.n;
  const count = n * n;
  const invMass = new Float32Array(count).fill(1);
  for (const p of sheet.pinned) invMass[p] = 0;
  const dt = 1 / opts.fps;
  const gravity = opts.gravity ?? 9.8;
  const thickness = opts.thickness ?? 0.01;
  const selfCollision = opts.selfCollision ?? true;
  const damping = opts.damping ?? 0;
  const contactFriction = opts.contactFriction ?? 0.5;
  const contactOutlet = opts.contactOutlet;
  const links = sheet.links;
  let stepCalls = 0;

  return (state: BakeParticleState, frameIndex?: number) => {
    const frameNo = frameIndex !== undefined && Number.isFinite(frameIndex) ? frameIndex : stepCalls;
    stepCalls++;
    const h = dt / opts.substeps;
    const p = state.positions;
    const v = state.velocities;
    const prev = new Float32Array(p);
    const lambdas = new Float64Array(links.length);
    const contacts: Contact[] = [];

    /** Floor + self-collision projections; records contacts.
     * The list is cleared on entry (MED-05, review S2 #15):
     * with lateCollision off, collide() runs once per solve
     * iteration, and without the clear the same contact was
     * registered once per iteration, so the velocity pass
     * applied its correction that many times over. The pass
     * now always sees exactly the contacts of the most
     * recent projection, as the late path already did. */
    const collide = () => {
      contacts.length = 0;
      const floorY = thickness / 2;
      for (let i = 0; i < count; i++) {
        if (invMass[i] <= 0) continue;
        if (p[i * 3 + 1] < floorY) {
          p[i * 3 + 1] = floorY;
          contacts.push({ i, j: -1, nx: 0, ny: 1, nz: 0 });
        }
      }
      if (!selfCollision) return;
      const cell = thickness;
      // HOTSPOT-16: integer-packed cell keys instead of
      // template-string keys (one string per particle plus
      // 27 per lookup, rebuilt on every collide() call).
      // Packing: each axis gets a 17-bit field with a 2^16
      // bias, key = ((x + B) * R + (y + B)) * R + (z + B)
      // with R = 2^17. In-range keys are < 2^51, far below
      // the 2^53 exact-integer limit of a double, and the
      // base-R representation of a triple is unique, so
      // distinct in-range cells never share a key (negative
      // coordinates included, via the bias). The hash is
      // only ever probed by key — never iterated — and each
      // cell's list is appended in particle order exactly
      // as before, so the candidate enumeration order (and
      // therefore the collision resolution order) is
      // unchanged. Cells outside [-2^16, 2^16) on any axis
      // (at the default thickness 0.01 that is a position
      // beyond ±655 units, far outside any cloth sheet) —
      // and non-finite coordinates — fall back to the exact
      // string key in a separate map, so no coordinate can
      // ever collide through the packing.
      const CELL_BIAS = 65536;
      const CELL_RANGE = 131072;
      const cellInRange = (c: number) => c >= -CELL_BIAS && c < CELL_BIAS;
      const packCell = (x: number, y: number, z: number) =>
        ((x + CELL_BIAS) * CELL_RANGE + (y + CELL_BIAS)) * CELL_RANGE + (z + CELL_BIAS);
      const hash = new Map<number, number[]>();
      const hashFar = new Map<string, number[]>();
      for (let i = 0; i < count; i++) {
        const cx = Math.floor(p[i * 3] / cell), cy = Math.floor(p[i * 3 + 1] / cell), cz = Math.floor(p[i * 3 + 2] / cell);
        if (cellInRange(cx) && cellInRange(cy) && cellInRange(cz)) {
          const key = packCell(cx, cy, cz);
          const arr = hash.get(key);
          if (arr) arr.push(i); else hash.set(key, [i]);
        } else {
          const key = `${cx},${cy},${cz}`;
          const arr = hashFar.get(key);
          if (arr) arr.push(i); else hashFar.set(key, [i]);
        }
      }
      const seen = new Set<number>();
      for (let i = 0; i < count; i++) {
        const cx = Math.floor(p[i * 3] / cell), cy = Math.floor(p[i * 3 + 1] / cell), cz = Math.floor(p[i * 3 + 2] / cell);
        const ix = i % n, iy = Math.floor(i / n);
        for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) for (let oz = -1; oz <= 1; oz++) {
          const nx = cx + ox, ny = cy + oy, nz = cz + oz;
          const arr = cellInRange(nx) && cellInRange(ny) && cellInRange(nz)
            ? hash.get(packCell(nx, ny, nz))
            : hashFar.get(`${nx},${ny},${nz}`);
          if (!arr) continue;
          for (const j of arr) {
            if (j <= i) continue;
            const jx = j % n, jy = Math.floor(j / n);
            if (Math.abs(jx - ix) <= 1 && Math.abs(jy - iy) <= 1) continue;
            const pairKey = i * count + j;
            if (seen.has(pairKey)) continue;
            seen.add(pairKey);
            const dx = p[j * 3] - p[i * 3];
            const dy = p[j * 3 + 1] - p[i * 3 + 1];
            const dz = p[j * 3 + 2] - p[i * 3 + 2];
            const d2 = dx * dx + dy * dy + dz * dz;
            if (d2 >= thickness * thickness || d2 < 1e-14) continue;
            const d = Math.sqrt(d2);
            const nx = dx / d; const ny = dy / d; const nz = dz / d;
            const wa = invMass[i]; const wb = invMass[j];
            if (wa + wb <= 0) continue;
            const pen = thickness - d;
            p[i * 3] -= nx * pen * (wa / (wa + wb)); p[i * 3 + 1] -= ny * pen * (wa / (wa + wb)); p[i * 3 + 2] -= nz * pen * (wa / (wa + wb));
            p[j * 3] += nx * pen * (wb / (wa + wb)); p[j * 3 + 1] += ny * pen * (wb / (wa + wb)); p[j * 3 + 2] += nz * pen * (wb / (wa + wb));
            contacts.push({ i, j, nx, ny, nz });
          }
        }
      }
    };

    for (let sub = 0; sub < opts.substeps; sub++) {
      lambdas.fill(0);
      contacts.length = 0;
      for (let i = 0; i < count; i++) {
        prev[i * 3] = p[i * 3]; prev[i * 3 + 1] = p[i * 3 + 1]; prev[i * 3 + 2] = p[i * 3 + 2];
        if (invMass[i] <= 0) continue;
        v[i * 3 + 1] -= gravity * h;
        p[i * 3] += v[i * 3] * h; p[i * 3 + 1] += v[i * 3 + 1] * h; p[i * 3 + 2] += v[i * 3 + 2] * h;
      }
      const solveIterations = opts.solveIterations ?? 1;
      for (let iter = 0; iter < solveIterations; iter++) {
        for (let li = 0; li < links.length; li++) {
          const link = links[li];
          const a = link.a; const b = link.b;
          const wa = invMass[a]; const wb = invMass[b];
          if (wa + wb <= 0) continue;
          const dx = p[b * 3] - p[a * 3];
          const dy = p[b * 3 + 1] - p[a * 3 + 1];
          const dz = p[b * 3 + 2] - p[a * 3 + 2];
          const d = Math.hypot(dx, dy, dz);
          if (d < 1e-12) continue;
          const C = d - link.rest;
          const alphaTilde = xpbdAlphaTilde(link.bend ? (opts.bendCompliance ?? 1e-4) : (opts.compliance ?? 0), h);
          const dl = xpbdDeltaLambda(C, lambdas[li], alphaTilde, wa + wb);
          lambdas[li] += dl;
          const nx = dx / d; const ny = dy / d; const nz = dz / d;
          p[a * 3] -= nx * dl * wa; p[a * 3 + 1] -= ny * dl * wa; p[a * 3 + 2] -= nz * dl * wa;
          p[b * 3] += nx * dl * wb; p[b * 3 + 1] += ny * dl * wb; p[b * 3 + 2] += nz * dl * wb;
        }
        if (!opts.lateCollision) collide();
      }
      // Velocity reconstruction from the solved positions.
      for (let i = 0; i < count; i++) {
        if (invMass[i] <= 0) { v[i * 3] = 0; v[i * 3 + 1] = 0; v[i * 3 + 2] = 0; continue; }
        v[i * 3] = (p[i * 3] - prev[i * 3]) / h;
        v[i * 3 + 1] = (p[i * 3 + 1] - prev[i * 3 + 1]) / h;
        v[i * 3 + 2] = (p[i * 3 + 2] - prev[i * 3 + 2]) / h;
        if (damping > 0) { v[i * 3] *= 1 - damping; v[i * 3 + 1] *= 1 - damping; v[i * 3 + 2] *= 1 - damping; }
      }
      if (opts.lateCollision) {
        const citers = opts.lateCollisionIterations ?? 3;
        // MED-12: accumulate the union of the contacts
        // across the iterations. A contact resolved by an
        // earlier iteration's projection is not re-detected
        // by the later ones, but it still belongs to this
        // step: the velocity pass below needs it to remove
        // the approaching velocity, or the particle keeps
        // its inward velocity and re-penetrates next step.
        // Per pair the freshest detection wins.
        const union = new Map<number, Contact>();
        for (let cit = 0; cit < citers; cit++) {
          contacts.length = 0;
          collide();
          for (const c of contacts) union.set((c.i + 1) * (count + 1) + (c.j + 1), c);
        }
        contacts.length = 0;
        for (const c of union.values()) contacts.push(c);
      }
      // Contact outlet (#452): publish the contact list
      // exactly as the velocity pass below consumes it.
      // Observation only — the list is copied by the
      // outlet and nothing here reads it back.
      if (contactOutlet) contactOutlet.record(frameNo, sub, contacts);
      // Contact velocity pass: kill the approaching normal
      // component, damp the tangential relative velocity.
      for (const c of contacts) {
        if (c.j < 0) {
          const i = c.i;
          const vn = v[i * 3] * c.nx + v[i * 3 + 1] * c.ny + v[i * 3 + 2] * c.nz;
          if (vn < 0) { v[i * 3] -= vn * c.nx; v[i * 3 + 1] -= vn * c.ny; v[i * 3 + 2] -= vn * c.nz; }
          if (contactFriction > 0) {
            const tx = v[i * 3] - (v[i * 3] * c.nx + v[i * 3 + 1] * c.ny + v[i * 3 + 2] * c.nz) * c.nx;
            const ty = v[i * 3 + 1] - (v[i * 3] * c.nx + v[i * 3 + 1] * c.ny + v[i * 3 + 2] * c.nz) * c.ny;
            const tz = v[i * 3 + 2] - (v[i * 3] * c.nx + v[i * 3 + 1] * c.ny + v[i * 3 + 2] * c.nz) * c.nz;
            v[i * 3] -= tx * contactFriction; v[i * 3 + 1] -= ty * contactFriction; v[i * 3 + 2] -= tz * contactFriction;
          }
        } else {
          const wa = invMass[c.i]; const wb = invMass[c.j];
          if (wa + wb <= 0) continue;
          let rvx = v[c.j * 3] - v[c.i * 3];
          let rvy = v[c.j * 3 + 1] - v[c.i * 3 + 1];
          let rvz = v[c.j * 3 + 2] - v[c.i * 3 + 2];
          const vn = rvx * c.nx + rvy * c.ny + rvz * c.nz;
          let corrX = 0; let corrY = 0; let corrZ = 0;
          if (vn < 0) { corrX += vn * c.nx; corrY += vn * c.ny; corrZ += vn * c.nz; }
          if (contactFriction > 0) {
            const tx = rvx - vn * c.nx; const ty = rvy - vn * c.ny; const tz = rvz - vn * c.nz;
            corrX += tx * contactFriction; corrY += ty * contactFriction; corrZ += tz * contactFriction;
          }
          const fi = wa / (wa + wb); const fj = wb / (wa + wb);
          v[c.i * 3] += corrX * fi; v[c.i * 3 + 1] += corrY * fi; v[c.i * 3 + 2] += corrZ * fi;
          v[c.j * 3] -= corrX * fj; v[c.j * 3 + 1] -= corrY * fj; v[c.j * 3 + 2] -= corrZ * fj;
          rvx = 0; rvy = 0; rvz = 0; void rvx; void rvy; void rvz;
        }
      }
    }
    for (let i = 0; i < count; i++) state.ages[i] += dt;
  };
}

/** Count penetrating pairs (excluding topological
 *  neighbours) — the S-C decision metric. A pair counts only
 *  below thickness * factor (default 0.9): pairs resting AT
 *  the thickness distance are contact, not penetration, and
 *  float32 storage puts a correctly projected pair a hair
 *  under the exact threshold (measured: 0.0199990 against
 *  thickness 0.02 across a whole folded layer — the S3
 *  diagnosis that separated artifact from failure). */
export function countClothPenetrations(state: BakeParticleState, n: number, thickness: number, factor = 0.9): number {
  const p = state.positions;
  const count = n * n;
  const limit = thickness * factor;
  let bad = 0;
  for (let i = 0; i < count; i++) {
    const ix = i % n, iy = Math.floor(i / n);
    for (let j = i + 1; j < count; j++) {
      const jx = j % n, jy = Math.floor(j / n);
      if (Math.abs(jx - ix) <= 1 && Math.abs(jy - iy) <= 1) continue;
      const dx = p[j * 3] - p[i * 3];
      const dy = p[j * 3 + 1] - p[i * 3 + 1];
      const dz = p[j * 3 + 2] - p[i * 3 + 2];
      if (dx * dx + dy * dy + dz * dz < limit * limit) bad++;
    }
  }
  return bad;
}
