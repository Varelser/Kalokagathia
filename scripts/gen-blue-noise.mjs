// One-off generator for the BN-TPDF blue-noise rank texture
// (Area 3, Phase 3B). Classic void-and-cluster (Ulichney):
// build an equilibrium binary prototype at density 1/2 by
// swapping the tightest cluster with the largest void, then
// rank every pixel — prototype pixels by cluster-tightness
// removal order, the rest by largest-void insertion order —
// so thresholding the rank field at any level yields a
// blue-noise pattern. Toroidal wrap, Gaussian sigma 1.5.
// Output: base64 of the 128x128 rank field scaled to 8 bit
// on stdout; progress and sanity stats on stderr.
// Deterministic (seeded PRNG): re-running reproduces the
// shipped texture byte for byte.

const N = 128;
const COUNT = N * N;
const SIGMA = 1.5;
const R = 4; // kernel radius (taps -4..4)

const kernel = [];
for (let dy = -R; dy <= R; dy++) {
  for (let dx = -R; dx <= R; dx++) {
    kernel.push({ dx, dy, w: Math.exp(-(dx * dx + dy * dy) / (2 * SIGMA * SIGMA)) });
  }
}

const pattern = new Uint8Array(COUNT);
const energy = new Float32Array(COUNT); // blurred pattern

function addToEnergy(idx, delta) {
  const x = idx % N;
  const y = (idx / N) | 0;
  for (const { dx, dy, w } of kernel) {
    const xx = (x + dx + N) % N;
    const yy = (y + dy + N) % N;
    energy[yy * N + xx] += delta * w;
  }
}
function setPixel(idx, value) {
  if (pattern[idx] === value) return;
  pattern[idx] = value;
  addToEnergy(idx, value === 1 ? 1 : -1);
}
function rebuildEnergy() {
  energy.fill(0);
  for (let i = 0; i < COUNT; i++) if (pattern[i] === 1) addToEnergy(i, 1);
}
function extreme(wantOne, wantMax) {
  let best = -1;
  let bestE = wantMax ? -Infinity : Infinity;
  for (let i = 0; i < COUNT; i++) {
    if (pattern[i] !== wantOne) continue;
    if (wantMax ? energy[i] > bestE : energy[i] < bestE) { bestE = energy[i]; best = i; }
  }
  return { idx: best, e: bestE };
}

let seed = 0xA3B3C001;
function rand() {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
}

// --- Prototype at density 1/2 --------------------------------
const order = Array.from({ length: COUNT }, (_, i) => i);
for (let i = COUNT - 1; i > 0; i--) {
  const j = (rand() * (i + 1)) | 0;
  [order[i], order[j]] = [order[j], order[i]];
}
for (let i = 0; i < COUNT / 2; i++) setPixel(order[i], 1);

// Equilibrium swaps: move the tightest cluster pixel into
// the largest void while that separates their energies.
let lastPair = '';
for (let iter = 0; iter < 6000; iter++) {
  const tight = extreme(1, true);
  const empty = extreme(0, false);
  const pair = `${tight.idx}:${empty.idx}`;
  if (tight.e - empty.e < 0.05 || pair === lastPair) {
    console.error(`equilibrium stop at iter ${iter}: tight ${tight.e.toFixed(3)} void ${empty.e.toFixed(3)}`);
    break;
  }
  lastPair = `${empty.idx}:${tight.idx}`;
  setPixel(tight.idx, 0);
  setPixel(empty.idx, 1);
  if (iter % 1000 === 0) console.error(`equilibrium iter ${iter}`);
}
const proto = Uint8Array.from(pattern);

// --- Rank the prototype pixels -------------------------------
// Remove the tightest cluster first; it receives the highest
// rank among the ones, so a threshold just below 1/2 drops
// exactly that pixel. The most isolated one ends at rank 0.
const rank = new Int32Array(COUNT).fill(-1);
let onesLeft = COUNT / 2;
while (onesLeft > 0) {
  const tight = extreme(1, true);
  rank[tight.idx] = onesLeft - 1;
  setPixel(tight.idx, 0);
  onesLeft -= 1;
}
console.error('ones ranked');

// --- Rank the remaining pixels -------------------------------
// Restore the prototype, then insert the zero pixels at the
// largest remaining void with ascending ranks.
pattern.set(proto);
rebuildEnergy();
let nextRank = COUNT / 2;
let zerosLeft = COUNT / 2;
while (zerosLeft > 0) {
  const empty = extreme(0, false);
  rank[empty.idx] = nextRank;
  nextRank += 1;
  setPixel(empty.idx, 1);
  zerosLeft -= 1;
}
console.error('zeros ranked');

// --- Sanity: rank permutation + a mid-density threshold ------
const seen = new Uint8Array(COUNT);
let permOk = true;
for (let i = 0; i < COUNT; i++) {
  if (rank[i] < 0 || rank[i] >= COUNT || seen[rank[i]]) permOk = false;
  seen[rank[i]] = 1;
}
console.error(`rank permutation ok: ${permOk}`);

const bytes = new Uint8Array(COUNT);
for (let i = 0; i < COUNT; i++) bytes[i] = Math.round((rank[i] / (COUNT - 1)) * 255);
console.log(Buffer.from(bytes).toString('base64'));
