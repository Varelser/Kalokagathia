export type Vec3 = readonly [number, number, number];
/** Cell counts and cell lengths (m), x fastest, open boundaries. */
export interface MagMesh { readonly size: Vec3; readonly step: Vec3 }
export type DemagMethod = 'direct' | 'fft';

export function validateMagMesh(mesh: MagMesh): number {
  const { size, step } = mesh;
  if (size.length !== 3 || step.length !== 3) throw new RangeError('3D mesh required');
  let count = 1;
  for (let i = 0; i < 3; ++i) {
    const n = size[i]!, h = step[i]!;
    if (!Number.isSafeInteger(n) || n < 1 || !(h > 0) || !Number.isFinite(n * h))
      throw new RangeError('mesh: positive counts and finite SI lengths required');
    count *= n;
  }
  if (!Number.isSafeInteger(3 * count)) throw new RangeError('unsafe component count');
  return count;
}

// Newell, Williams & Dunlop (1993), doi:10.1029/93JB00694.
// Primitives on the positive octant. Terms with zero prefactor use their limit.
function newellF(x: number, y: number, z: number, r: number): number {
  const a = x*x, b = y*y, c = z*z;
  return (2*a-b-c)*r/6
    - (x*y*z ? x*y*z*Math.atan2(y*z, x*r) : 0)
    + (a+c ? y*(c-a)*Math.asinh(y/Math.sqrt(a+c))/2 : 0)
    + (a+b ? z*(b-a)*Math.asinh(z/Math.sqrt(a+b))/2 : 0);
}
function newellG(x: number, y: number, z: number, r: number): number {
  if (!x || !y) return 0;
  const a = x*x, b = y*y, c = z*z;
  return x*y*z*Math.asinh(z/Math.sqrt(a+b))
    + y*(3*c-b)*Math.asinh(x/Math.sqrt(b+c))/6
    + x*(3*c-a)*Math.asinh(y/Math.sqrt(a+c))/6
    - z*(c*Math.atan2(x*y,z*r)/6 + b*Math.atan2(x*z,y*r)/2 + a*Math.atan2(y*z,x*r)/2)
    - x*y*r/3;
}

// Positive half of Gaussian rules for w(u)=1-|u| on [-1,1].
// Moments E[u^(2j)] = 2/((2j+1)(2j+2)); odd moments vanish.
const magQuad4 = [[0.26222984265274796,0.4011336954201244],
  [0.7509251433044474,0.09886630457987562]] as const;
const magQuad6 = [[0.1942636767750389,0.32302220463941783],
  [0.5766148082484873,0.14748123370527286],[0.865738294978819,0.029496561655309346]] as const;

type MagTensor = readonly [number, number, number, number, number, number];
/** Dimensionless N at signed integer target-source offsets, xx yy zz xy xz yz;
 * Hd = -Ms sum(N m). Identical uniformly magnetized rectangular cells,
 * volume averaged over the receiving cell too. No periodic images. */
export function demagTensor(mesh: MagMesh, dx: number, dy: number, dz: number): MagTensor {
  validateMagMesh(mesh);
  if (![dx,dy,dz].every(Number.isSafeInteger)) throw new RangeError('integer offsets required');
  const scale = Math.max(...mesh.step);
  const ax = mesh.step[0]/scale, ay = mesh.step[1]/scale, az = mesh.step[2]/scale;
  const vol = ax*ay*az;
  if (!(vol > 0)) throw new RangeError('unrepresentable cell aspect ratio');
  const i = Math.abs(dx), j = Math.abs(dy), k = Math.abs(dz);
  const radius = Math.hypot(i*ax,j*ay,k*az);
  let xx=0, yy=0, zz=0, xy=0, xz=0, yz=0;
  if (radius < 8) {
    // Apply three second differences. Do not assume any self factor.
    const s = new Float64Array(6), e = new Float64Array(6);
    const add = (p:number, v:number) => {
      const old = s[p]!, sum = old+v;
      e[p] = e[p]! + (Math.abs(old)>=Math.abs(v) ? (old-sum)+v : (v-sum)+old);
      s[p] = sum;
    };
    for (let a=-1;a<=1;a++) for (let b=-1;b<=1;b++) for (let c=-1;c<=1;c++) {
      const w = (a ? 1:-2)*(b ? 1:-2)*(c ? 1:-2);
      const x=Math.abs(i+a)*ax, y=Math.abs(j+b)*ay, z=Math.abs(k+c)*az;
      const r=Math.sqrt(x*x+y*y+z*z);
      add(0,w*newellF(x,y,z,r)); add(1,w*newellF(y,x,z,r)); add(2,w*newellF(z,x,y,r));
      // On symmetry planes the entire corresponding mixed difference is zero.
      if (i && j) add(3,w*newellG(x,y,z,r));
      if (i && k) add(4,w*newellG(x,z,y,r));
      if (j && k) add(5,w*newellG(y,z,x,r));
    }
    const component = (p:number) => -(s[p]!+e[p]!)/(4*Math.PI*vol);
    xx=component(0); yy=component(1); zz=component(2);
    xy=component(3); xz=component(4); yz=component(5);
  } else {
    // Avoid far-field cancellation of large Newell primitives. Integrate the
    // cell-pair kernel over differences of two uniform positions (triangular
    // PDF in each coordinate). Finite quadrature, NOT a point dipole cutoff.
    const q = radius < 32 ? magQuad6 : magQuad4;
    for (let a=0;a<2*q.length;a++) for (let b=0;b<2*q.length;b++) for (let c=0;c<2*q.length;c++) {
      const u=q[a>>1]!, v=q[b>>1]!, w=q[c>>1]!;
      const x=(i+(a&1 ? u[0]:-u[0]))*ax, y=(j+(b&1 ? v[0]:-v[0]))*ay;
      const z=(k+(c&1 ? w[0]:-w[0]))*az, rr=x*x+y*y+z*z;
      const f=vol*u[1]*v[1]*w[1]/(4*Math.PI*rr*Math.sqrt(rr)), g=-3*f/rr;
      xx+=f+g*x*x; yy+=f+g*y*y; zz+=f+g*z*z;
      xy+=g*x*y; xz+=g*x*z; yz+=g*y*z;
    }
  }
  if (![xx,yy,zz,xy,xz,yz].every(Number.isFinite)) throw new RangeError('nonfinite demag tensor');
  return [xx,yy,zz,i&&j ? Math.sign(dx)*Math.sign(dy)*xy : 0,
    i&&k ? Math.sign(dx)*Math.sign(dz)*xz : 0, j&&k ? Math.sign(dy)*Math.sign(dz)*yz : 0];
}

// Open-boundary convolution. N is dimensionless; the returned field is H_d/Ms = -N*m.
// The FFT is just an accelerator for the *same cell-integrated* finite convolution.
function demagPlan(mesh: MagMesh, method: DemagMethod) {
  const n = validateMagMesh(mesh);
  if (method !== "direct" && method !== "fft") throw new RangeError("demag method");
  function axis(a: number) {
    let p = 1;
    while (p < 2*a-1) p *= 2;
    return p;
  }
  const [nx,ny,nz] = mesh.size;
  const px = axis(nx), py = axis(ny), pz = axis(nz);
  const vol = px*py*pz, len = Math.max(px,py,pz);
  // Six real kernel arrays, three complex work arrays, twiddles and one output.
  const doubles = 3*n + (method === "direct" ? 6*n : 12*vol + (len > 1 ? len : 0));
  if (!Number.isSafeInteger(doubles*8) || (method === "fft" ? vol : 6*n) > 0x7fffffff)
    throw new RangeError("demag array too large");
  return {n,px,py,pz,vol,len,bytes:8*doubles};
}

/** Numeric arrays of one operator + one output; excludes input, retained outputs,
 * other solver buffers, object overhead and allocator/GC headroom. */
export function demagWorkspaceBytes(mesh: MagMesh, method: DemagMethod): number {
  return demagPlan(mesh,method).bytes;
}

function demagFFT(px:number, py:number, pz:number, len:number) {
  const cos = new Float64Array(Math.floor(len/2)), sin = new Float64Array(cos.length);
  for (let i=0; i<cos.length; ++i) {
    cos[i] = Math.cos(2*Math.PI*i/len); sin[i] = Math.sin(2*Math.PI*i/len);
  }
  // In-place, strides in grid points. Inverse normalization is applied once on extraction.
  return (r:Float64Array, im:Float64Array, inverse:boolean) => {
    function transform(n:number,stride:number) {
      if (n===1) return;
      for (let block=0;block<r.length;block+=n*stride) for (let b=block;b<block+stride;b++) {
        let j=0;
        for (let i=1;i<n;i++) {
          let bit=n>>1;
          while (j & bit) { j^=bit; bit>>=1; }
          j^=bit;
          if (i>=j) continue;
          const l=b+i*stride, h=b+j*stride;
          const a=r[l]!, c=im[l]!;
          r[l]=r[h]!; im[l]=im[h]!; r[h]=a; im[h]=c;
        }
        for (let width=2;width<=n;width*=2) {
          const half=width*stride/2, step=len/width;
          for (let start=b;start<b+n*stride;start+=2*half) {
            for (let lo=start,t=0;lo<start+half;lo+=stride,t+=step) {
              const hi=lo+half, u=cos[t]!, v=inverse?sin[t]!: -sin[t]!;
              const x=u*r[hi]!-v*im[hi]!, y=u*im[hi]!+v*r[hi]!;
              r[hi]=r[lo]!-x; im[hi]=im[lo]!-y;
              r[lo]=r[lo]!+x; im[lo]=im[lo]!+y;
            }
          }
        }
      }
    }
    transform(px,1); transform(py,px); transform(pz,px*py);
  };
}

export function createDemag(mesh:MagMesh, method:DemagMethod, maxWorkspaceBytes=512*1024*1024):
    (m:Float64Array)=>Float64Array {
  validateMagMesh(mesh);
  const fixed:MagMesh = {size:[...mesh.size],step:[...mesh.step]};
  const {n,px,py,pz,vol,len,bytes}=demagPlan(fixed,method);
  if (!Number.isSafeInteger(maxWorkspaceBytes) || maxWorkspaceBytes<bytes)
    throw new RangeError("demag workspace requires "+bytes+" bytes");
  const [nx,ny,nz]=fixed.size;
  const check=(m:Float64Array) => {
    if (!(m instanceof Float64Array) || m.length!==3*n) throw new RangeError("demag shape");
    for (let i=0;i<m.length;i++) if (!Number.isFinite(m[i])) throw new RangeError("demag nonfinite");
    return m;
  };
  if (method==="direct") {
    const k=new Float64Array(n*6);
    for (let z=0;z<nz;z++) for (let y=0;y<ny;y++) for (let x=0;x<nx;x++)
      k.set(demagTensor(fixed,x,y,z),6*(x+nx*(y+ny*z)));
    return m=>{
      check(m);
      const h=new Float64Array(3*n);
      for (let z=0;z<nz;z++) for (let y=0;y<ny;y++) for (let x=0;x<nx;x++) {
        let hx=0,hy=0,hz=0,j=0;
        for (let w=0;w<nz;w++) for (let v=0;v<ny;v++) for (let u=0;u<nx;u++,j+=3) {
          const dx=x-u,dy=y-v,dz=z-w;
          const p=6*(Math.abs(dx)+nx*(Math.abs(dy)+ny*Math.abs(dz)));
          const xy=Math.sign(dx*dy)*k[p+3]!, xz=Math.sign(dx*dz)*k[p+4]!, yz=Math.sign(dy*dz)*k[p+5]!;
          const a=m[j]!, b=m[j+1]!, c=m[j+2]!;
          hx-=k[p]!*a+xy*b+xz*c;
          hy-=xy*a+k[p+1]!*b+yz*c;
          hz-=xz*a+yz*b+k[p+2]!*c;
        }
        const i=3*(x+nx*(y+ny*z));
        h[i]=hx; h[i+1]=hy; h[i+2]=hz;
      }
      return check(h);
    };
  }
  const fft=demagFFT(px,py,pz,len);
  const array=()=>new Float64Array(vol);
  const xx=array(), yy=array(), zz=array(), xy=array(), xz=array(), yz=array();
  const rx=array(), ry=array(), rz=array(), ix=array(), iy=array(), iz=array();
  for (let z=0;z<nz;z++) for (let y=0;y<ny;y++) for (let x=0;x<nx;x++) {
    const t=demagTensor(fixed,x,y,z);
    for (let sz=1;sz>=(z?-1:1);sz-=2) for (let sy=1;sy>=(y?-1:1);sy-=2)
      for (let sx=1;sx>=(x?-1:1);sx-=2) {
        const i=(sx===1?x:px-x)+px*((sy===1?y:py-y)+py*(sz===1?z:pz-z));
        xx[i]=t[0]; yy[i]=t[1]; zz[i]=t[2];
        xy[i]=x&&y?sx*sy*t[3]:0; xz[i]=x&&z?sx*sz*t[4]:0; yz[i]=y&&z?sy*sz*t[5]:0;
      }
  }
  // N(-r)=N(r) under *simultaneous* inversion, so the spectra are real.
  for (const k of [xx,yy,zz,xy,xz,yz]) { ix.fill(0); fft(k,ix,false); }
  function product(a:Float64Array,b:Float64Array,c:Float64Array) {
    for (let i=0;i<vol;i++) {
      const x=a[i]!,y=b[i]!,z=c[i]!;
      a[i]=-(xx[i]!*x+xy[i]!*y+xz[i]!*z);
      b[i]=-(xy[i]!*x+yy[i]!*y+yz[i]!*z);
      c[i]=-(xz[i]!*x+yz[i]!*y+zz[i]!*z);
    }
  }
  return m=>{
    check(m);
    for (const a of [rx,ry,rz,ix,iy,iz]) a.fill(0);
    for (let z=0;z<nz;z++) for (let y=0;y<ny;y++) for (let x=0;x<nx;x++) {
      const i=x+px*(y+py*z),j=3*(x+nx*(y+ny*z));
      rx[i]=m[j]!; ry[i]=m[j+1]!; rz[i]=m[j+2]!;
    }
    fft(rx,ix,false); fft(ry,iy,false); fft(rz,iz,false);
    product(rx,ry,rz); product(ix,iy,iz);
    fft(rx,ix,true); fft(ry,iy,true); fft(rz,iz,true);
    const h=new Float64Array(3*n);
    for (let z=0;z<nz;z++) for (let y=0;y<ny;y++) for (let x=0;x<nx;x++) {
      const i=x+px*(y+py*z),j=3*(x+nx*(y+ny*z));
      h[j]=rx[i]!/vol; h[j+1]=ry[i]!/vol; h[j+2]=rz[i]!/vol;
    }
    return check(h);
  };
}

// SI convention used for the benchmark. H [A/m], Ms [A/m], A [J/m], t [s].
// Gilbert/LL conversion: https://math.nist.gov/oommf/doc/userguide20b0/userguide/Evolvers.html
export const MU0 = 4 * Math.PI * 1e-7;
export interface MicroConfig {
  readonly mesh: MagMesh;
  readonly ms: number;
  readonly exchange: number;
  readonly alpha: number;
  readonly gammaGilbert: number; // positive magnitude [m/(A s)], not [rad/(T s)]
  readonly demag: DemagMethod | 'none'; // 'none': analytic controls only
  readonly maxWorkspaceBytes?: number;
}
export interface MicroModel {
  readonly config: MicroConfig;
  readonly cells: number;
  step(m: Float64Array, h: Vec3, dt: number, alpha?: number): {m: Float64Array; maxRawNormError: number};
  diagnose(m: Float64Array, h: Vec3): {mean: Vec3; maxTorque: number; energy: number; maxNormError: number};
  effectiveField(m: Float64Array, h: Vec3): Float64Array;
}
function microVector(v: Vec3): void {
  if (v.length !== 3 || !Number.isFinite(v[0]) || !Number.isFinite(v[1]) || !Number.isFinite(v[2]))
    throw new RangeError('expected finite three-vector');
}
export function uniformMagnetization(mesh: MagMesh, direction: Vec3): Float64Array {
  const n = validateMagMesh(mesh);
  microVector(direction);
  const l = Math.hypot(...direction);
  if (!(l > 0 && Number.isFinite(l))) throw new RangeError('invalid direction');
  const m = new Float64Array(3*n);
  for (let i=0; i<m.length; ++i) m[i] = direction[i%3]! / l;
  return m;
}
function microNormError(m: Float64Array, n: number): number {
  if (!(m instanceof Float64Array) || m.length !== 3*n) throw new RangeError('spin array shape');
  let e = 0;
  for (let i=0; i<m.length; i+=3) {
    const l = Math.hypot(m[i]!, m[i+1]!, m[i+2]!);
    if (!(l > 0 && Number.isFinite(l))) throw new RangeError('undefined spin');
    e = Math.max(e, Math.abs(l-1));
  }
  return e;
}
// One visit per internal face; no wrap, no ghost exchange across the surface.
function microFaces(mesh: MagMesh, visit: (i: number, j: number, axis: number) => void): void {
  const [nx,ny,nz] = mesh.size;
  let i = 0;
  for (let z=0; z<nz; ++z) for (let y=0; y<ny; ++y) for (let x=0; x<nx; ++x, ++i) {
    if (x+1<nx) visit(i,i+1,0);
    if (y+1<ny) visit(i,i+nx,1);
    if (z+1<nz) visit(i,i+nx*ny,2);
  }
}
/** Largest neighboring rotation per cell [rad]. A spatial diagnostic, not a wall label. */
export function wallAngles(mesh: MagMesh, m: Float64Array): Float64Array {
  const n = validateMagMesh(mesh);
  microNormError(m,n);
  const a = new Float64Array(n);
  microFaces(mesh, (i,j) => {
    const x=m[3*i]!, y=m[3*i+1]!, z=m[3*i+2]!, u=m[3*j]!, v=m[3*j+1]!, w=m[3*j+2]!;
    const r = Math.atan2(Math.hypot(y*w-z*v,z*u-x*w,x*v-y*u), x*u+y*v+z*w);
    if (!Number.isFinite(r)) throw new RangeError('neighbor angle overflow');
    a[i] = Math.max(a[i]!,r); a[j] = Math.max(a[j]!,r);
  });
  return a;
}

export function createMicroModel(c: MicroConfig): MicroModel {
  const cells = validateMagMesh(c.mesh);
  const mesh: MagMesh = Object.freeze({
    size: Object.freeze([...c.mesh.size] as const), step: Object.freeze([...c.mesh.step] as const)
  });
  const config = Object.freeze({...c, mesh});
  const {ms,exchange,alpha,gammaGilbert,demag,maxWorkspaceBytes} = config;
  const [dx,dy,dz] = mesh.step, volume = dx*dy*dz;
  const weights = mesh.step.map(d => exchange / (d*d));
  if (!(ms>0 && exchange>=0 && gammaGilbert>0 && alpha>=0 && volume>0) ||
      ![ms,exchange,gammaGilbert,alpha*alpha,volume,...weights].every(Number.isFinite) ||
      (maxWorkspaceBytes !== undefined && !(Number.isSafeInteger(maxWorkspaceBytes) && maxWorkspaceBytes>0)))
    throw new RangeError('invalid material or mesh scale');
  const hd = demag==='none' ? null : createDemag(mesh,demag,maxWorkspaceBytes);
  const fieldFactor = 2/(MU0*ms);
  // K=0. Sum the exchange energy once per face, demagnetization with factor 1/2,
  // and the externally imposed Zeeman term without that factor.
  function evaluate(m: Float64Array, h: Vec3, needEnergy: boolean) {
    const d = hd ? hd(m) : null;
    const f = new Float64Array(3*cells);
    let e = 0;
    for (let i=0; i<f.length; ++i) {
      const applied=h[i%3]!, stray=d ? ms*d[i]! : 0;
      f[i] = applied + stray;
      if (needEnergy) e -= MU0*ms*m[i]!*(applied+0.5*stray);
    }
    if (exchange>0) microFaces(mesh, (i,j,axis) => {
      const w = weights[axis]!;
      for (let k=0; k<3; ++k) {
        const a=3*i+k, b=3*j+k, delta=m[b]!-m[a]!, df=fieldFactor*w*delta;
        f[a] = f[a]! + df; f[b] = f[b]! - df;
        if (needEnergy) e += w*delta*delta;
      }
    });
    const energy = e*volume;
    if (!Number.isFinite(energy) || !f.every(Number.isFinite)) throw new RangeError('effective field or energy overflow');
    return {f, energy};
  }
  function effectiveField(m: Float64Array, h: Vec3) {
    microVector(h); microNormError(m,cells);
    return evaluate(m,h,false).f;
  }
  function diagnose(m: Float64Array, h: Vec3) {
    microVector(h);
    const maxNormError = microNormError(m,cells), {f,energy} = evaluate(m,h,true);
    let sx=0, sy=0, sz=0, maxTorque=0;
    for (let i=0; i<m.length; i+=3) {
      const x=m[i]!, y=m[i+1]!, z=m[i+2]!, u=f[i]!, v=f[i+1]!, w=f[i+2]!;
      sx+=x; sy+=y; sz+=z;
      maxTorque = Math.max(maxTorque, Math.hypot(y*w-z*v,z*u-x*w,x*v-y*u));
    }
    const mean: Vec3 = [sx/cells,sy/cells,sz/cells];
    microVector(mean);
    if (!Number.isFinite(maxTorque)) throw new RangeError('torque overflow');
    return {mean, maxTorque, energy, maxNormError}; // dimensionless mean, max |m x H| [A/m], E [J]
  }
  // Classical RK4, external h held fixed. Internal fields are recomputed at each
  // stage from unprojected trial vectors. Only the completed step is projected.
  function step(m: Float64Array, h: Vec3, dt: number, damping=alpha) {
    microVector(h);
    if (!(dt>0 && Number.isFinite(dt) && damping>=0 && Number.isFinite(damping*damping)))
      throw new RangeError('dt or damping');
    if (microNormError(m,cells)>Math.sqrt(Number.EPSILON)) throw new RangeError('unit input spins required');
    const scale = -dt*gammaGilbert/(1+damping*damping);
    function increment(b: Float64Array) {
      const {f} = evaluate(b,h,false);
      for (let i=0; i<b.length; i+=3) {
        const x=b[i]!, y=b[i+1]!, z=b[i+2]!, u=f[i]!, v=f[i+1]!, w=f[i+2]!;
        const p=y*w-z*v, q=z*u-x*w, r=x*v-y*u;
        f[i]   = scale*(p+damping*(y*r-z*q));
        f[i+1] = scale*(q+damping*(z*p-x*r));
        f[i+2] = scale*(r+damping*(x*q-y*p));
      }
      return f;
    }
    const tmp = new Float64Array(m.length);
    function trial(k: Float64Array, factor: number) {
      for (let i=0; i<m.length; ++i) tmp[i] = m[i]! + factor*k[i]!;
      return increment(tmp);
    }
    const a=increment(m), b=trial(a,0.5), c2=trial(b,0.5), d=trial(c2,1);
    for (let i=0; i<m.length; ++i) tmp[i] = m[i]! + (a[i]!+2*b[i]!+2*c2[i]!+d[i]!)/6;
    let maxRawNormError=0;
    for (let i=0; i<tmp.length; i+=3) {
      const l=Math.hypot(tmp[i]!,tmp[i+1]!,tmp[i+2]!);
      // Gross numerical breakdown only; not a convergence criterion. No hidden retry.
      if (!(l>=0.5 && l<=2)) throw new RangeError('RK4 projection unsafe; review time step');
      maxRawNormError=Math.max(maxRawNormError,Math.abs(l-1));
      for (let k=i; k<i+3; ++k) tmp[k]=tmp[k]!/l;
    }
    return {m:tmp,maxRawNormError};
  }
  return Object.freeze({config,cells,effectiveField,diagnose,step});
}

// µMAG #4: https://www.ctcms.nist.gov/~rdm/std4/spec4.html
// gamma is the Gilbert value, NOT the separately rounded gamma' (LL).
export type Standard4Arm = 1 | 2;
export function standard4Config(size:Vec3, demag:DemagMethod='fft', maxWorkspaceBytes?:number):MicroConfig {
  const [x,y,z]=size;
  const mesh:MagMesh={size:[x,y,z],step:[500e-9/x,125e-9/y,3e-9/z]};
  validateMagMesh(mesh);
  return {mesh,demag,ms:8e5,exchange:1.3e-11,alpha:0.02,gammaGilbert:221100,
    ...(maxWorkspaceBytes===undefined ? {} : {maxWorkspaceBytes})};
}
export function standard4Field(arm:Standard4Arm):Vec3 {
  if (arm!==1 && arm!==2) throw new RangeError('Field 1 or 2');
  const u=1e-3/MU0; // specified mu0 H in mT -> H in A/m
  return arm===1 ? [-24.6*u,4.3*u,0] : [-35.5*u,-6.3*u,0];
}
function std4SameMesh(a:MagMesh,b:MagMesh):boolean {
  return a.size.every((n,i)=>n===b.size[i] &&
    Math.abs(a.step[i]!-b.step[i]!)<=8*Number.EPSILON*b.step[i]!);
}
function std4Validate(model:MicroModel):MagMesh {
  const c=model.config;
  if (c.demag==='none' || !std4SameMesh(c.mesh,standard4Config(c.mesh.size).mesh) ||
      c.ms!==8e5 || c.exchange!==1.3e-11 || c.alpha!==0.02 || c.gammaGilbert!==221100)
    throw new RangeError('not the fixed #4 configuration');
  return c.mesh;
}
function std4Steps(duration:number,dt:number):number {
  const n=Math.ceil(duration/dt);
  if (!(dt>0 && Number.isFinite(dt) && duration>=0 && Number.isSafeInteger(n)) ||
      (duration>0 && (!n || duration/n===0))) throw new RangeError('invalid SI time schedule');
  return n;
}
export interface Standard4Ramp {
  saturatingH:number; holdS:number; rampS:number; settleS:number; maxDtS:number; alphaPrep:number;
}
const std4Zero:Vec3=[0,0,0];
type Std4Diagnostics=ReturnType<MicroModel['diagnose']>;
export interface Standard4Initial {
  mesh:MagMesh; source:string; m:Float64Array; zeroField:Std4Diagnostics;
  route:'ramp'|'external'; ramp:Standard4Ramp|null; maxRawNormError:number;
  equilibrium:'unverified';
}
/** Candidate only. Check saturation, spatial S pattern, torque, energy and refinement separately. */
export function prepareStandard4(model:MicroModel,p:Standard4Ramp):Standard4Initial {
  const mesh=std4Validate(model);
  if (!(p.saturatingH>0 && p.alphaPrep>0 && Number.isFinite(p.alphaPrep) &&
        Number.isFinite(p.saturatingH) && p.rampS>0 && p.settleS>0))
    throw new RangeError('saturation, ramp, settling and preparation damping required');
  let m:Float64Array=uniformMagnetization(mesh,[1,1,1]), maxRawNormError=0;
  const phases=[[p.holdS,1,1],[p.rampS,1,0],[p.settleS,0,0]] as const;
  for (const [seconds,start,end] of phases) {
    const n=std4Steps(seconds,p.maxDtS);
    for (let j=0;j<n;j++) {
      // Midpoint-held linear ramp, along normalized [111].
      const v=p.saturatingH/Math.sqrt(3)*(start+(end-start)*((j+0.5)/n));
      const r=model.step(m,[v,v,v],seconds/n,p.alphaPrep);
      maxRawNormError=Math.max(maxRawNormError,r.maxRawNormError);
      m=r.m;
    }
  }
  return {mesh,m,source:'[111] hold / linear ramp / zero field',route:'ramp',ramp:{...p},
    maxRawNormError,zeroField:model.diagnose(m,std4Zero),equilibrium:'unverified'};
}
/** Caller decodes source to cell-centred xyz interleaved m=M/Ms, x fastest;
 * same origin/axes and mesh, no regridding. Preserve the input and report normalization. */
export function importStandard4(model:MicroModel,input:{
  source:string; mesh:MagMesh; m:Float64Array; maxNormError:number
}):Standard4Initial {
  const mesh=std4Validate(model);
  validateMagMesh(input.mesh);
  if (!input.source.trim() || !std4SameMesh(input.mesh,mesh) || input.m.length!==3*model.cells ||
      !Number.isFinite(input.maxNormError) || input.maxNormError<0)
    throw new RangeError('source, SI grid or normalization policy');
  const m=input.m.slice();
  let maxRawNormError=0;
  for (let i=0;i<m.length;i+=3) {
    const length=Math.hypot(m[i]!,m[i+1]!,m[i+2]!);
    if (!(length>0 && Math.abs(length-1)<=input.maxNormError)) throw new RangeError('nonunit initial m');
    maxRawNormError=Math.max(maxRawNormError,Math.abs(length-1));
    for(let d=0;d<3;d++) m[i+d]=m[i+d]!/length;
  }
  return {mesh,m,source:input.source,route:'external',ramp:null,maxRawNormError,
    zeroField:model.diagnose(m,std4Zero),equilibrium:'unverified'};
}
export interface Standard4Sample {timeS:number; mean:Vec3}
export type Standard4Crossing =
  | {kind:'bracket'; fromS:number; toS:number}
  | {kind:'zero-observed-no-reversal'|'no-bracket'|'insufficient'};
function std4Crossing(samples:readonly Standard4Sample[]):Standard4Crossing {
  if (samples.length<2 || !(samples[0]!.mean[0]>0)) return {kind:'insufficient'};
  let fromS=0,touch=false;
  for(const {timeS,mean} of samples) {
    if(mean[0]<0) return {kind:'bracket',fromS,toS:timeS};
    if(mean[0]===0) touch=true; else fromS=timeS;
  }
  return {kind:touch?'zero-observed-no-reversal':'no-bracket'};
}
// Use the *same* initial candidate twice. Each branch restarts physical time at zero.
// Integrate individually to each requested physical time; do not shift or interpolate peaks.
export function runStandard4(model:MicroModel,initial:Standard4Initial,arm:Standard4Arm,
                             timesS:readonly number[],maxDtS:number) {
  const mesh=std4Validate(model), field=standard4Field(arm);
  if (!std4SameMesh(initial.mesh,mesh) || timesS.length<1 || timesS[0]!==0 ||
      timesS.some((t,i)=>!Number.isFinite(t) || (i>0 && t<=timesS[i-1]!)))
    throw new RangeError('same mesh and increasing SI output times starting at 0 required');
  std4Steps(0,maxDtS);
  let m:Float64Array=initial.m.slice(), t=0, maxRawNormError=0, steps=0;
  const d0=model.diagnose(m,field);
  const samples=[{timeS:0,...d0}];
  let lastPositive=d0.mean[0]>0 ? {timeS:0,m} : null;
  let crossingStates:{before:{timeS:number;m:Float64Array};after:{timeS:number;m:Float64Array}}|null=null;
  for (let i=1;i<timesS.length;i++) {
    const target=timesS[i]!,span=target-t,n=std4Steps(span,maxDtS);
    for(let j=0;j<n;j++) {
      const r=model.step(m,field,span/n); // uses reversal alpha, never alphaPrep
      m=r.m; ++steps; maxRawNormError=Math.max(maxRawNormError,r.maxRawNormError);
      if (!crossingStates && lastPositive) {
        let x=0;
        for(let k=0;k<m.length;k+=3) x+=m[k]!;
        const state={timeS:j===n-1 ? target : t+span*((j+1)/n),m};
        if (x<0) crossingStates={before:lastPositive,after:state};
        else if (x>0) lastPositive=state;
      }
    }
    t=target;
    samples.push({timeS:t,...model.diagnose(m,field)});
  }
  return {arm,field,mesh,initial,maxDtS,steps,maxRawNormError,samples,finalM:m,
          crossing:std4Crossing(samples),crossingStates,convergence:'unverified' as const};
}

// Donahue & Porter (2014), OOMMF 3-D, 1 nm cubes. Published numerical solution,
// not exact or experimental data. Parse only the two independently supplied tables.
// https://www.ctcms.nist.gov/~rdm/std4/Donahue.html
export function readStandard4Odt(arm:Standard4Arm,text:string) {
  standard4Field(arm);
  const raw=text.replace(/\r\n?/g,'\n').trimEnd();
  // Accidental swap/truncation guard (FNV-1a on canonical text); NOT authentication.
  let hash=2166136261;
  for(let i=0;i<raw.length;i++) hash=Math.imul(hash^raw.charCodeAt(i),16777619);
  if((hash>>>0)!==(arm===1?1964590986:568970159))
    throw new Error('expected original Donahue-Porter ODT for this arm; check file and revision');
  const lines=raw.split('\n');
  function header(label:string) {
    const line=lines.find(s=>s.startsWith(label));
    if(!line) throw new Error('ODT missing '+label);
    return (line.slice(label.length).match(/\{[^{}]*\}|\S+/g)??[]).map(t=>t.replace(/[{}]/g,''));
  }
  const names=header('# Columns:'),units=header('# Units:');
  const idx=['Simulation time','mx','my','mz'].map((s,i)=>{
    const j=names.indexOf('Oxs_TimeDriver::'+s);
    if(j<0 || units[j]!== (i===0?'s':'')) throw new Error('ODT column/unit mismatch');
    return j;
  });
  const samples:Standard4Sample[]=[];
  for(const line of lines) {
    if(!line.trim() || line.startsWith('#')) continue;
    const cells=line.trim().split(/\s+/);
    const v=idx.map(j=>Number(cells[j])),timeS=v[0]!;
    if(cells.length!==names.length || !v.every(Number.isFinite) ||
       (samples.length? timeS<=samples[samples.length-1]!.timeS : timeS!==0))
      throw new Error('malformed ODT data or clock');
    samples.push({timeS,mean:[v[1]!,v[2]!,v[3]!]});
  }
  if(samples.length!==5001) throw new Error('incomplete reference');
  const url='https://www.ctcms.nist.gov/~rdm/std4/Donahue/stdprob4'+(arm===1?'a':'b')+'.odt';
  return {arm,url,samples,crossing:std4Crossing(samples),fnv1a:hash>>>0};
}
export function compareStandard4(run:ReturnType<typeof runStandard4>,ref:ReturnType<typeof readStandard4Odt>) {
  if(run.arm!==ref.arm) throw new RangeError('incompatible arm');
  const selected:Standard4Sample[]=[];
  let j=0;
  const rows=run.samples.map(v=>{
    while(j<ref.samples.length && ref.samples[j]!.timeS<v.timeS) ++j;
    const row=ref.samples[j++];
    if(!row || row.timeS!==v.timeS)
      throw new RangeError('supply ODT timeS verbatim in order; no realignment');
    selected.push(row);
    const {timeS,mean}=row;
    const difference:Vec3=[v.mean[0]-mean[0],v.mean[1]-mean[1],v.mean[2]-mean[2]];
    return {timeS,computed:v.mean,reference:mean,difference};
  });
  return {arm:run.arm,source:ref.url,rows,computedCrossing:run.crossing,
    referenceCrossing:std4Crossing(selected),fullReferenceCrossing:ref.crossing,
    matched:rows.length,available:ref.samples.length,fullSeries:rows.length===ref.samples.length,
    startS:rows[0]!.timeS,endS:rows[rows.length-1]!.timeS,
    referenceMeshMatch:std4SameMesh(run.mesh,standard4Config([500,125,3]).mesh),
    initialIdentity:'unverified' as const};
}

/** Published Donahue–Porter 1 nm start-grid values; no resampling or scale fitting. */
export interface Standard4OvfStart {
  readonly mesh: MagMesh;
  readonly origin: Vec3; // lower corner in m
  readonly m: Float64Array; // dimensionless; x fastest, three interleaved components
  readonly rawMaxNormError: number;
}
/**
 * Read the released rectangular OVF 2.0 Binary 8 start-grid format, M in A/m.
 * This validates format and coordinates, not the provenance or equilibrium
 * of arbitrary files. Caller must retain file identity separately.
 */
export function readStandard4OvfStart(bytes: Uint8Array): Standard4OvfStart {
  const lines: string[] = [];
  let start = 0;
  let dataStart = -1;
  while (start < Math.min(bytes.length, 65536)) {
    const end = bytes.indexOf(10, start);
    if (end < 0 || end >= 65536) break;
    let line = '';
    for (let i = start; i < end; i++) line += String.fromCharCode(bytes[i]!);
    line = line.trim();
    start = end + 1;
    if (/^#\s*Begin:\s*Data Binary 8$/i.test(line)) { dataStart = start; break; }
    lines.push(line);
  }
  if (dataStart < 0 || lines[0] !== '# OOMMF OVF 2.0') throw new Error('Expected OVF 2.0 binary8 header');
  const metadata = new Map<string, string>();
  for (const line of lines) {
    const match = /^#\s*([^:]+):\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1]!.trim().toLowerCase();
    if (/^(?:desc|begin|end)$/.test(key)) continue;
    if (metadata.has(key)) throw new Error('Duplicate OVF metadata: ' + key);
    metadata.set(key, match[2]!.trim());
  }
  function coord(key: string, expected: number): number {
    const raw = metadata.get(key);
    const value = Number(raw);
    // Tolerance only for textual serialization of grid geometry, not physics.
    if (!raw || !Number.isFinite(value) ||
        Math.abs(value - expected) > 32 * Number.EPSILON * Math.abs(expected))
      throw new Error('OVF #4 grid or origin does not match: ' + key);
    return value;
  }
  if (metadata.get('segment count') !== '1' || metadata.get('meshunit') !== 'm' ||
      metadata.get('meshtype') !== 'rectangular' || metadata.get('valuedim') !== '3' ||
      metadata.get('valueunits')?.replace(/\s+/g,' ') !== 'A/m A/m A/m' ||
      metadata.get('valuelabels')?.replace(/\s+/g,' ') !== 'Magnetization_x Magnetization_y Magnetization_z')
    throw new Error('Unexpected OVF segment, coordinate or magnetization units/order');
  const size: Vec3 = [500,125,3];
  for (let i = 0; i < 3; i++) {
    const axis = 'xyz'[i]!;
    if (Number(metadata.get(axis + 'nodes')) !== size[i]!) throw new Error('Unexpected OVF node count: ' + axis);
    coord(axis+'stepsize', 1e-9); coord(axis+'base', .5e-9);
    coord(axis+'min',0); coord(axis+'max',size[i]!*1e-9);
  }
  const entries = 3 * 500 * 125 * 3;
  const end = dataStart + 8 * (entries + 1);
  if (end >= bytes.length || bytes.length - end > 256) throw new Error('Unexpected OVF Binary 8 length');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getFloat64(dataStart, true) !== 123456789012345)
    throw new Error('Incorrect OVF 2.0 Binary 8 check word');
  let tail = '';
  for (let i = end; i < bytes.length; i++) tail += String.fromCharCode(bytes[i]!);
  if (!/^# End: Data Binary 8\r?\n# End: Segment$/.test(tail.trim()))
    throw new Error('Missing final OVF segment markers');
  const m = new Float64Array(entries);
  let rawMaxNormError = 0;
  for (let off = 0; off < entries; off += 3) {
    for (let i = 0; i < 3; i++)
      m[off+i] = view.getFloat64(dataStart + 8 * (1 + off + i), true) / 800000;
    const norm = Math.hypot(m[off]!,m[off+1]!,m[off+2]!);
    if (!(Number.isFinite(norm) && norm > 0)) throw new Error('Invalid OVF magnetization');
    rawMaxNormError = Math.max(rawMaxNormError, Math.abs(norm - 1));
  }
  return {mesh:{size,step:[1e-9,1e-9,1e-9]},origin:[0,0,0],m,rawMaxNormError};
}
