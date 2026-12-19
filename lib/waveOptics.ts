// 追258 · 追251の独立試作。SI、角度は rad、ピーク複素振幅、実場は Re[F exp(−iωt)]。
// x–z 入射面、+z は媒質1から2へ。s: E_y / p: E_x を接線電場の基準に固定。
export type Complex = { readonly re: number; readonly im: number };
export type CVec3 = readonly [Complex, Complex, Complex];
export type Field = { readonly E: CVec3; readonly H: CVec3 };
export type Polarization = 's' | 'p';
export interface InterfaceConfig {
  readonly n1: number;
  readonly n2: number;
  readonly wavelength: number; // vacuum wavelength [m]
  readonly angle: number; // radians, from +z toward +x; negative = opposite transverse direction
  readonly polarization: Polarization;
}

// SI / CODATA 2022: https://physics.nist.gov/cuu/Constants/Table/allascii.txt
export const C0 = 299792458; // m/s (exact)
export const Z0 = 376.730313412; // ohm, nominal
export const ZERO: Complex = Object.freeze({re: 0, im: 0});
export function cAdd(a: Complex, b: Complex): Complex {
  return {re: a.re + b.re, im: a.im + b.im};
}
export function cSub(a: Complex, b: Complex): Complex {
  return {re: a.re - b.re, im: a.im - b.im};
}
export function cMul(a: Complex, b: Complex): Complex {
  return {re: a.re*b.re - a.im*b.im, im: a.re*b.im + a.im*b.re};
}
export function cScale(z: Complex, x: number): Complex {
  return {re: z.re*x, im: z.im*x};
}
export function cAbs(z: Complex): number { return Math.hypot(z.re, z.im); }
export function cConj(z: Complex): Complex { return {re: z.re, im: -z.im}; }
/** Unit phasor, i.e. exp(i phase). */
export function cExp(phase: number): Complex {
  if (!Number.isFinite(phase)) throw new RangeError('nonfinite phase');
  return {re: Math.cos(phase), im: Math.sin(phase)};
}
export function cDiv(a: Complex, b: Complex): Complex {
  // Scale first so |b|² alone does not overflow or underflow.
  const s = Math.max(Math.abs(b.re), Math.abs(b.im));
  if (!(s > 0 && Number.isFinite(s))) throw new RangeError('invalid complex divisor');
  const u = b.re/s, v = b.im/s, d = u*u + v*v;
  const x = a.re/s, y = a.im/s;
  const re = (x*u + y*v)/d, im = (y*u - x*v)/d;
  if (!Number.isFinite(re) || !Number.isFinite(im)) throw new RangeError('complex quotient out of range');
  return {re, im};
}

export function validateInterface(c: InterfaceConfig): void {
  if (![c.n1, c.n2, c.wavelength].every(x => Number.isFinite(x) && x > 0))
    throw new RangeError('positive finite n1, n2 and vacuum wavelength required');
  if (!(Math.abs(c.angle) < Math.PI/2 && Number.isFinite(c.angle)))
    throw new RangeError('incidence angle must be in (−π/2,π/2)');
  if (c.polarization !== 's' && c.polarization !== 'p')
    throw new RangeError('expected s or p');
  if (c.n1 > c.n2 && Math.abs(Math.sin(c.angle)) >= c.n2/c.n1)
    throw new RangeError('critical incidence and total internal reflection are outside this model');
}

export interface FresnelResult {
  readonly r: Complex; readonly t: Complex;
  readonly R: number; readonly T: number;
  readonly kx: number; readonly kz1: number; readonly kz2: number;
  readonly Y1: number; readonly Y2: number;
}

/** Analytic planar reference. r,t multiply a complex tangential E at z=0.
 * For the lossless propagating branch the coefficients themselves are real.
 * T is the transmitted power ratio, never derived from a power balance. */
export function fresnel(c: InterfaceConfig): FresnelResult {
  validateInterface(c);
  const {n1,n2,angle,wavelength,polarization} = c;
  const k0 = 2*Math.PI/wavelength;
  const kx = k0*n1*Math.sin(angle);
  const cos1 = Math.cos(angle);
  const sin2 = (n1/n2)*Math.sin(angle);
  const cos2 = n1 === n2 ? cos1 : Math.sqrt((1 - sin2)*(1 + sin2));
  const kz1 = k0*n1*cos1, kz2 = k0*n2*cos2;
  const Y = (n: number, ct: number) => (n/Z0)*(polarization === 's' ? ct : 1/ct);
  const Y1 = Y(n1, cos1), Y2 = Y(n2, cos2);
  if (!Number.isFinite(kx) || ![kz1,kz2,Y1,Y2,Y1+Y2].every(x => Number.isFinite(x) && x > 0))
    throw new RangeError('unrepresentable wave number or admittance');
  const r = {re: (Y1 - Y2)/(Y1 + Y2), im: 0};
  const t = {re: 2*(Y1/(Y1 + Y2)), im: 0};
  const R = cAbs(r)**2, T = (Y2/Y1)*cAbs(t)**2;
  if (!(T > 0 && Number.isFinite(T))) throw new RangeError('transmitted power out of range');
  return {r,t,R,T,kx,kz1,kz2,Y1,Y2};
}


// ── Coherent fields and local observations, exp(−iωt), x-z plane ──
export interface PlaneWaveConfig {
  readonly n: number;
  readonly wavelength: number; // vacuum wavelength [m]
  readonly angle: number; // signed angle [rad] from +z towards +x; cos(angle)>0
  readonly polarization: Polarization;
  readonly amplitude?: Complex; // tangential E at (0,0), Ey for s or Ex for p [V/m]
}

function checkedWaveField(f: Field): Field {
  for (const vector of [f.E, f.H]) {
    if (vector.length !== 3) throw new RangeError("expected three field components");
    for (const c of vector)
      if (!Number.isFinite(c.re) || !Number.isFinite(c.im))
        throw new RangeError("nonfinite complex field");
  }
  return f;
}

/** Homogeneous lossless medium. H = (n/Z0) khat × E. */
export function planeWave(config: PlaneWaveConfig, x: number, z: number): Field {
  const { n, wavelength, angle, polarization, amplitude = { re: 1, im: 0 } } = config;
  if (![n, wavelength, angle, x, z, amplitude.re, amplitude.im].every(Number.isFinite) ||
      !(n > 0 && wavelength > 0 && Math.abs(angle) < Math.PI/2) ||
      (polarization !== "s" && polarization !== "p"))
    throw new RangeError("invalid plane-wave parameters");
  const k = 2*Math.PI*n/wavelength, sx = Math.sin(angle), cz = Math.cos(angle);
  const phase = k * (sx*x + cz*z);
  if (!(k > 0 && Number.isFinite(phase))) throw new RangeError("unrepresentable wave phase");
  const e = cMul(amplitude, cExp(phase));
  return checkedWaveField(polarization === "s" ? {
    E: [ZERO, e, ZERO],
    H: [cScale(e, -n*cz/Z0), ZERO, cScale(e, n*sx/Z0)]
  } : {
    E: [e, ZERO, cScale(e, -sx/cz)],
    H: [ZERO, cScale(e, n/(Z0*cz)), ZERO]
  });
}

/** Add amplitudes before measuring flux. Caller aligns frequency, point,
 * coordinates, units and phase reference; Field does not encode those. */
export function superpose(fields: readonly Field[]): Field {
  if (!fields.length) throw new RangeError("at least one field required");
  let E: CVec3 = [ZERO, ZERO, ZERO], H: CVec3 = [ZERO, ZERO, ZERO];
  const sum = (a: CVec3, b: CVec3): CVec3 =>
    [cAdd(a[0],b[0]), cAdd(a[1],b[1]), cAdd(a[2],b[2])];
  for (const f of fields) {
    checkedWaveField(f);
    E = sum(E, f.E);
    H = sum(H, f.H);
  }
  return checkedWaveField({E, H});
}

/** Signed +z component of Re(E × H*)/2 [W/m²], not squared color or |E|². */
export function normalFlux(field: Field): number {
  const { E, H } = checkedWaveField(field);
  const dot = (e: Complex, h: Complex) => e.re*h.re + e.im*h.im;
  const flux = (dot(E[0],H[1]) - dot(E[1],H[0]))/2;
  if (!Number.isFinite(flux)) throw new RangeError("unrepresentable normal flux");
  return flux;
}

export interface ComponentSample {
  readonly value: Complex;
  readonly amplitude: number;
  readonly phase: number | null; // radians; null at or below its floor
}
export interface ElectricEllipse {
  readonly major: number; // semiaxis [V/m]
  readonly minor: number;
  /** Unit direction of major axis, up to sign; null when the two
   * lengths are unresolved (including circular polarization). */
  readonly majorAxis: readonly [number,number,number] | null;
  /** Time-oriented unit normal of the local E ellipse, not a propagation label.
   * Undefined for a line or an unresolved minor axis. */
  readonly rotation: readonly [number,number,number] | null;
}
export interface FieldObservation {
  readonly E: readonly [ComponentSample,ComponentSample,ComponentSample];
  readonly H: readonly [ComponentSample,ComponentSample,ComponentSample];
  readonly polarization: ElectricEllipse | null;
  readonly fluxZ: number;
}

function electricEllipse(E: CVec3, floor: number): ElectricEllipse | null {
  // E(t)=u cos(ωt)+v sin(ωt); semiaxes = singular values of [u v].
  // Common scaling keeps the Gram matrix finite; area/major avoids
  // subtracting almost equal eigenvalues at near-linear polarization.
  const scale = Math.max(cAbs(E[0]), cAbs(E[1]), cAbs(E[2]));
  if (scale === 0) return null;
  const [x,y,z] = E;
  const ux=x.re/scale, uy=y.re/scale, uz=z.re/scale;
  const vx=x.im/scale, vy=y.im/scale, vz=z.im/scale;
  const uu=ux*ux+uy*uy+uz*uz, vv=vx*vx+vy*vy+vz*vz, uv=ux*vx+uy*vy+uz*vz;
  const a = Math.sqrt((uu+vv+Math.hypot(uu-vv,2*uv))/2);
  const cx=uy*vz-uz*vy, cy=uz*vx-ux*vz, cz=ux*vy-uy*vx;
  const area=Math.hypot(cx,cy,cz);
  const b = Math.min(a,area/a);
  const major=a*scale, minor=b*scale;
  if (!Number.isFinite(major)) throw new RangeError("unrepresentable ellipse");
  if (major <= floor) return null;
  // The epsilon guard concerns only numerical degeneracy of directions;
  // it is not an accuracy threshold for the optical model.
  const guard = Math.max(floor/scale,32*Number.EPSILON*a);
  let majorAxis: ElectricEllipse["majorAxis"] = null;
  if (a-b > guard) {
    const t = 0.5*Math.atan2(2*uv,uu-vv), c = Math.cos(t), s = Math.sin(t);
    const dx=ux*c+vx*s, dy=uy*c+vy*s, dz=uz*c+vz*s;
    // The physical axis is unoriented. Fix the largest component positive.
    const dominant = [dy,dz].reduce((p,q) => Math.abs(p)>=Math.abs(q) ? p : q,dx);
    const norm = Math.hypot(dx,dy,dz)*(dominant < 0 ? -1 : 1);
    majorAxis = [dx/norm,dy/norm,dz/norm];
  }
  return {major, minor, majorAxis,
    rotation: b <= guard ? null : [cx/area,cy/area,cz/area]};
}

/** Read-only phasor meter. Electric floor in V/m, magnetic floor in A/m;
 * the default magnetic floor uses vacuum impedance, not a local field fit.
 * No clipping is applied to the complex fields or to the flux. */
export function observeField(field: Field, amplitudeFloor: number,
                             magneticFloor = amplitudeFloor/Z0): FieldObservation {
  if (![amplitudeFloor,magneticFloor].every(v => Number.isFinite(v) && v >= 0))
    throw new RangeError("amplitude floors must be nonnegative and finite");
  const fluxZ = normalFlux(field);
  const sample = (c: Complex, floor: number): ComponentSample => {
    const amplitude = cAbs(c);
    if (!Number.isFinite(amplitude)) throw new RangeError("unrepresentable amplitude");
    return { value: {re:c.re, im:c.im}, amplitude,
      phase: amplitude <= floor ? null : Math.atan2(c.im,c.re) };
  };
  const read = (v: CVec3, floor: number) =>
    [sample(v[0],floor),sample(v[1],floor),sample(v[2],floor)] as const;
  return { E: read(field.E,amplitudeFloor), H: read(field.H,magneticFloor),
    polarization: electricEllipse(field.E,amplitudeFloor), fluxZ };
}

// -- Independent spatial solve, not an evaluation of the Fresnel reference. --
export interface InterfaceGridConfig extends InterfaceConfig {
  readonly nx: number;       // x samples in one Bloch period (period = nx*dx)
  readonly nzLeft: number;   // cell centres strictly below z = 0
  readonly nzRight: number;  // cell centres strictly above z = 0
  readonly dx: number;       // metres
  readonly dz: number;       // metres
  readonly incident?: Complex; // incident tangential E at x = z = 0 [V/m]
}

/**
 * Monochromatic x-z 5-point FDFD on a flat interface; exp(-i omega t).
 * Scalar u=Ey (s), u=Z0 Hy (p). Solve div(a grad u)+k0² b u=0, with
 * (a,b)=(1,n²) or (1/n²,1), respectively. Constant-in-x coefficients
 * allow an exact reduction of the *discrete* system into Bloch sectors.
 * Only the driven sector is solved; x neighbours contribute the discrete
 * symbol -4 sin²(kx dx/2)/dx², not the continuum -kx². nx controls the
 * observed width. The interface is at z=0, between rows L-1 and L.
 * Both outer z ends use the outgoing root of the homogeneous stencil;
 * add the incident source only to the left end. x has a Bloch phase
 * exp(i kx nx dx), not necessarily periodic with zero phase.
 * Samples are indexed from zero, at (ix*dx,(iz-L+1/2)*dz).
 * Not a general heterogeneous 2D or evanescent solver.
 */
export function solveInterfaceGrid(c: InterfaceGridConfig) {
  validateInterface(c);
  const { nx, nzLeft: L, nzRight: Rn, dx, dz, n1, n2, polarization } = c;
  const N = L + Rn;
  if (![nx,L,Rn].every(v => Number.isSafeInteger(v) && v >= 3)
      || !Number.isSafeInteger(N))
    throw new RangeError("invalid grid: nx, nzLeft, nzRight must each be >= 3");
  // Scratch-memory guard for two arrays of complex row objects. Never coarsen.
  if (N > 1_048_576) throw new RangeError("small-grid solver: z-row allocation exceeds 1048576");
  if (!(dx > 0 && dz > 0 && Number.isFinite(dx*nx) && Number.isFinite(dz*N)))
    throw new RangeError("invalid grid lengths");
  const incident = c.incident === undefined ? {re:1, im:0} : c.incident;
  if (!(cAbs(incident) > 0 && Number.isFinite(cAbs(incident))))
    throw new RangeError("finite nonzero incident tangential E required");
  const s = polarization === "s";
  const k0 = 2*Math.PI / c.wavelength, kx = k0*n1*Math.sin(c.angle);
  const px = kx*dx, h = k0*dz;
  if (!(Math.abs(px) < Math.PI && Number.isFinite(kx) && Number.isFinite(k0*dx)
        && k0*dx > 0 && Number.isFinite(h) && h > 0))
    throw new RangeError("aliased tangential phase or unrepresentable step");
  const sinc = (t:number) => t===0 ? 1 : Math.sin(t)/t;
  const qx = kx*dz*sinc(px/2);
  function medium(n: number) {
    const a = s ? 1 : 1/(n*n);
    const q2 = (n*h)**2 - qx*qx;
    // Reject evanescent / band-edge roots and numerically singular separation.
    if (!(q2 > 0 && q2 < 4 && a > 0 && Number.isFinite(a)))
      throw new RangeError("grid has no resolved propagating port; refine or change incidence");
    const phase = 2*Math.asin(Math.sqrt(q2)/2), eta = cExp(phase);
    if (!(eta.im > Math.sqrt(Number.EPSILON)))
      throw new RangeError("unresolved forward/backward modes at discrete cutoff");
    const f = a*eta.im/h; // centered derivative: a sin(q) / (k0 dz)
    if (!(f > 0 && Number.isFinite(f))) throw new RangeError("invalid port normalization");
    return {a, q2, phase, eta, f};
  }
  const left = medium(n1), right = medium(n2);
  const side = (j:number) => j < L ? left : right;
  // Dimensionless (dz²-scaled) operator. Interface lies on the shared
  // face: equal half-cell resistances add. No reflection input imposed.
  const edge = 2/(1/left.a + 1/right.a);
  if (!(edge > 0 && Number.isFinite(edge))) throw new RangeError("invalid interface coefficient");
  const face = (j:number) => j === L-1 ? edge : side(j).a; // between j and j+1
  const zCell = (j:number) => (j-L+0.5)*dz;
  const x = (i:number) => {
    if (!Number.isInteger(i) || i < 0 || i >= nx) throw new RangeError("x index outside grid");
    return i*dx;
  };
  const z = (j:number) => {
    if (!Number.isInteger(j) || j < 0 || j >= N) throw new RangeError("z index outside grid");
    return zCell(j);
  };

  // A forward u wave has Ex = f*u for p. Source is prescribed as E.
  const uInc = s ? incident : cScale(incident,1/left.f);
  const incidentAtStart = cMul(uInc,cExp((0.5-L)*left.phase));
  // Outgoing discrete ghost relation u[-1]=eta1*u[0]+source,
  // u[N]=eta2*u[N-1]. There is NO incoming wave from medium 2.
  const source = cMul(incidentAtStart,{re:0,im:-2*left.eta.im});
  const diagonal = (j:number):Complex => {
    const m = side(j);
    let d:Complex = {re:m.a*m.q2 - face(j-1) - face(j),im:0};
    if (j === 0 || j === N-1) d = cAdd(d,cScale(m.eta,m.a));
    return d;
  };
  const rhs = cScale(source,-left.a);
  const upper:Complex[] = [], u:Complex[] = [];
  for (let j=0;j<N;j++) {
    const sub = face(j-1);
    const pivot = j===0 ? diagonal(0) : cSub(diagonal(j),cScale(upper[j-1]!,sub));
    if (!(cAbs(pivot) > 0 && Number.isFinite(cAbs(pivot))))
      throw new RangeError("singular grid pivot");
    upper.push(cDiv({re:j+1<N ? face(j) : 0,im:0},pivot));
    u.push(cDiv(j===0 ? rhs : cScale(u[j-1]!,-sub),pivot));
  }
  for (let j=N-2;j>=0;j--) u[j] = cSub(u[j]!,cMul(upper[j]!,u[j+1]!));
  const before = cAdd(cMul(left.eta,u[0]!),source);
  const after = cMul(right.eta,u[N-1]!);
  const at = (j:number) => j<0 ? before : j>=N ? after : u[j]!;
  // Relative stencil residual, normalised by largest row absolute term sum.
  let absResidual = 0, maxScale = 0;
  for (let j=0;j<N;j++) {
    const lo = cScale(at(j-1),face(j-1)), hi = cScale(at(j+1),face(j));
    const mid = cScale(u[j]!,side(j).a*side(j).q2-face(j-1)-face(j));
    absResidual = Math.max(absResidual,cAbs(cAdd(mid,cAdd(lo,hi))));
    maxScale = Math.max(maxScale,cAbs(lo)+cAbs(mid)+cAbs(hi));
  }
  const residual = absResidual/maxScale;
  if (!Number.isFinite(residual)) throw new RangeError("nonfinite grid residual");

  // Separate the two travelling modes from adjacent solved scalar samples.
  // De-embed phases using the *discrete* propagation constant to x=z=0.
  function readPort(j:number) {
    const m=side(j), den={re:0,im:2*m.eta.im};
    const fwd = cDiv(cSub(u[j+1]!,cMul(cConj(m.eta),u[j]!)),den);
    const rev = cDiv(cSub(cMul(m.eta,u[j]!),u[j+1]!),den);
    const phase = (j-L+0.5)*m.phase;
    const plus = cMul(fwd,cExp(-phase)), minus = cMul(rev,cExp(phase));
    // Signed normal Re(E x H*)/2 for EACH directional field. For s use
    // -Ey Hx*, for p use Ex Hy*. The derivative has opposite sign on return.
    function mode(v:Complex,sign:1|-1) {
      const e = s ? v : cScale(v,sign*m.f);
      const hTangential = s ? cScale(v,-sign*m.f/Z0) : cScale(v,1/Z0);
      const flux = (s ? -0.5 : 0.5)*cMul(e,cConj(hTangential)).re;
      return { e, flux };
    }
    return {forward:mode(plus,1),backward:mode(minus,-1)};
  }
  const input=readPort(0), output=readPort(N-2);
  const incidentFlux=input.forward.flux, reflectedFlux=input.backward.flux;
  const transmittedFlux=output.forward.flux, incomingRightFlux=output.backward.flux;
  if (!(incidentFlux>0) || ![incidentFlux,reflectedFlux,transmittedFlux,incomingRightFlux].every(Number.isFinite))
    throw new RangeError("invalid incident or measured power");
  const r=cDiv(input.backward.e,input.forward.e), t=cDiv(output.forward.e,input.forward.e);
  const R=-reflectedFlux/incidentFlux, T=transmittedFlux/incidentFlux;
  if (![R,T,cAbs(r),cAbs(t)].every(Number.isFinite)) throw new RangeError("nonfinite grid ratio");

  // Reconstruct E,H at cell centres via Maxwell curls. Collocate the two
  // adjacent face fluxes. At the interface this is a one-cell reconstruction,
  // not a separate measurement exactly on the discontinuity.
  function sample(ix:number,iz:number):Field {
    x(ix); z(iz);
    const ph=cExp(px*ix);
    const v=cMul(at(iz),ph);
    const d1=cScale(cSub(at(iz),at(iz-1)),face(iz-1));
    const d2=cScale(cSub(at(iz+1),at(iz)),face(iz));
    const gz=cMul(cMul(cAdd(d1,d2),ph),{re:0,im:-0.5/h});
    const gx=cScale(v,side(iz).a*(kx/k0)*sinc(px));
    return checkedWaveField(s ? { E:[ZERO,v,ZERO], H:[cScale(gz,-1/Z0),ZERO,cScale(gx,1/Z0)] }
             : { E:[gz,ZERO,cScale(gx,-1)], H:[ZERO,cScale(v,1/Z0),ZERO] });
  }
  return {r,t,R,T,incidentFlux,reflectedFlux,transmittedFlux,incomingRightFlux,
    incidentAtInterface:input.forward.e, reflectedAtInterface:input.backward.e,
    transmittedAtInterface:output.forward.e, residual, kx,
    kz1:left.phase/dz, kz2:right.phase/dz, x,z,sample};
}
