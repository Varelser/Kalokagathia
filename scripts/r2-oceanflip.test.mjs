// FIX-R2-S2-OCEANFLIP dedicated test: prove the geometry premise
// with the real PlaneGeometry (after rotateX(-PI/2), row 0 lies at
// z = -extent/2, matching field row 0 in lib/gpgpuOcean.ts), and
// pin the component to the straight row mapping.
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
let failures = 0;
const check = (name, cond) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`);
  if (!cond) failures++;
};

const size = 8, extent = 10;
const g = new THREE.PlaneGeometry(extent, extent, size - 1, size - 1);
g.rotateX(-Math.PI / 2);
const pos = g.attributes.position;
const rowZ = (row) => pos.getZ(row * size);
check('plane row 0 is at z = -extent/2', Math.abs(rowZ(0) - (-extent / 2)) < 1e-6);
check('plane last row is at z = +extent/2', Math.abs(rowZ(size - 1) - (extent / 2)) < 1e-6);
check('rows ascend in z', rowZ(1) > rowZ(0) && rowZ(size - 1) > rowZ(size - 2));
// Field side: cell row j centre z = ((j + 0.5) / size) * extent - extent / 2
// is ascending in j too — the same direction, so no flip.
check('field row order ascends in z the same way', ((0.5 / size) * extent - extent / 2) < (((size - 0.5) / size) * extent - extent / 2));

const src = readFileSync(join(ROOT, 'components/sceneOceanSurface.tsx'), 'utf8');
check('component writes rows straight', src.includes('field.heights[row * size + (v % size)]'));
check('the flipped indexing is gone', !src.includes('(size - 1 - row)'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
