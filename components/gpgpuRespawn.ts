import * as THREE from 'three';
import {
  claimGpuStateInstanceSuffix, registerGpuState, renderTargetBytes, unregisterGpuState,
} from '../lib/gpuStateAccounting';

// Repeat the position decision with exactly the same uniforms. A sparse
// write keeps an earlier pulse alive across skipped evaluations. Early
// exits (parked, pinned, dead, rigid) never reach the decision.
export function respawnFragment(position: string): string {
  const anchor = 'if (doRespawn) {';
  const decision = position.indexOf(anchor);
  if (decision < 0) throw new Error('Missing position respawn decision');
  const prefix = position.slice(0, decision).replace(/gl_FragColor\s*=\s*[^;]+;/g, 'discard;');
  return prefix + `if (doRespawn && !spawnActivating) { gl_FragColor = vec4(1.0); return; }
    discard;
  }
`;
}

export function clearLiveTargets(gl: THREE.WebGLRenderer, targets: (THREE.WebGLRenderTarget | null)[]): void {
  const old = gl.getRenderTarget();
  const color = gl.getClearColor(new THREE.Color());
  const alpha = gl.getClearAlpha();
  try {
    gl.setClearColor(0, 0);
    for (const target of targets) {
      if (!target) continue;
      gl.setRenderTarget(target);
      gl.clear(true, false, false);
    }
  } finally {
    gl.setRenderTarget(old);
    gl.setClearColor(color, alpha);
  }
}

function target(size: number) {
  return new THREE.WebGLRenderTarget(size, size, {
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false,
  });
}

export class RespawnSignal {
  readonly output: THREE.WebGLRenderTarget;
  private readonly account = 'ruleRespawn' + claimGpuStateInstanceSuffix();
  private materials = new Map<THREE.ShaderMaterial, THREE.ShaderMaterial>();
  private scratch = new Map<number, THREE.WebGLRenderTarget>();

  constructor(gl: THREE.WebGLRenderer, size: number) {
    this.output = target(size);
    clearLiveTargets(gl, [this.output]);
    registerGpuState(this.account, 'solver-state', renderTargetBytes(this.output));
  }

  stackTarget(size: number) {
    let rt = this.scratch.get(size);
    if (!rt) {
      rt = target(size);
      this.scratch.set(size, rt);
      registerGpuState(this.account + ':' + size, 'solver-state', renderTargetBytes(rt));
    }
    return rt;
  }

  record(gl: THREE.WebGLRenderer, mesh: THREE.Mesh, scene: THREE.Scene, camera: THREE.Camera,
    position: THREE.ShaderMaterial, stack?: THREE.WebGLRenderTarget) {
    let mat = this.materials.get(position);
    if (!mat || mat.userData.version !== position.version) {
      mat?.dispose();
      mat = new THREE.ShaderMaterial({
        vertexShader: position.vertexShader, fragmentShader: respawnFragment(position.fragmentShader),
        defines: position.defines, uniforms: position.uniforms, depthTest: false, depthWrite: false,
      });
      mat.userData.version = position.version;
      this.materials.set(position, mat);
    }
    const old = gl.getRenderTarget();
    const auto = gl.autoClear;
    try {
      if (stack) clearLiveTargets(gl, [stack]);
      gl.autoClear = false;
      mesh.material = mat;
      gl.setRenderTarget(stack ?? this.output);
      gl.render(scene, camera);
    } finally {
      mesh.material = position;
      gl.autoClear = auto;
      gl.setRenderTarget(old);
    }
  }

  dispose() {
    this.output.dispose();
    unregisterGpuState(this.account);
    this.materials.forEach(m => m.dispose());
    this.scratch.forEach((t, size) => {
      t.dispose();
      unregisterGpuState(this.account + ':' + size);
    });
  }
}
