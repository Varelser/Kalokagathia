// Unit #245 (FIX-EXR-CRYPTOMATTE-STANDARD): the #222
// cryptomatte EXR export aligned with the documented
// Cryptomatte specification (v1.2.0). Dedicated checks:
// (1) the header attributes are indexed by the layer
// metadata key — the first seven hex characters of the
// MurmurHash3_32 of the layer name, the method the
// specification suggests; (2) the rank layout follows
// the specification: 00.R/00.G carry rank 1 (ID /
// coverage) and 00.B/00.A carry rank 2 (ID / coverage)
// — no cryptomatte01.R; (3) the stored ID values are
// the specification's uint32_to_float32 conversion of
// the key (bit pattern with the exponent clamped into
// [1, 254]), not the key's numeric value; (4) the
// manifest maps names to IDs (the specification's
// direction), the ID written as the 8-digit hex of the
// converted float's bits; and particle keys carry
// per-key names so each particle is individually
// selectable. The registry key count / fingerprint stay
// untouched (0 new keys). Section 6 pins the #245
// fix: the manifest name <-> ID guard.
import { build } from 'esbuild';
import { writeFileSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const ENTRY = join(ROOT, 'scripts/.pbr-exr-crypto-standard-entry.ts');
const BUNDLE = join(ROOT, 'scripts/.pbr-exr-crypto-standard-bundle.mjs');

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}`);
  else { failures++; console.log(`FAIL  ${name} ${detail}`); }
}

writeFileSync(ENTRY, `
export * as E from ${JSON.stringify(join(ROOT, 'lib/gpgpuPbrExr.ts'))};
export * as X from ${JSON.stringify(join(ROOT, 'lib/gpgpuPbrExport.ts'))};
`);
await build({ entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(pathToFileURL(BUNDLE).href);
rmSync(ENTRY, { force: true });
rmSync(BUNDLE, { force: true });
const E = M.E;
const X = M.X;

const bitsOf = (f) => {
  const v = new DataView(new ArrayBuffer(4));
  v.setFloat32(0, f);
  return v.getUint32(0);
};

// 1. MurmurHash3_32 vectors (the specification's own
// worked examples) and the layer metadata key.
{
  const mmh3 = X.pbrExportMurmurHash3_32;
  check('murmur helper exists', typeof mmh3 === 'function');
  if (typeof mmh3 === 'function') {
    check('mmh3("torus") matches the specification example', mmh3('torus') === 4053562365, String(mmh3('torus')));
    check('mmh3(UTF-8 unicode name) matches the specification example', mmh3('равнина') === 2518896926, String(mmh3('равнина')));
    check('mmh3("") is 0', mmh3('') === 0, String(mmh3('')));
  }
  const layerKey = X.pbrExportCryptoLayerKey;
  check('layer key helper exists', typeof layerKey === 'function');
  if (typeof layerKey === 'function') {
    check('layer key for "cryptomatte" is the pinned 7-char key', layerKey('cryptomatte') === '881c23b', layerKey('cryptomatte'));
    check('layer key is the first 7 hex chars of the name hash',
      layerKey('cryptomatte') === (mmh3('cryptomatte').toString(16).padStart(8, '0')).slice(0, 7));
  }
}

// 2. uint32_to_float32 conversion of the IDs.
{
  const idf = X.pbrExportCryptoIdFloat;
  const idh = X.pbrExportCryptoIdHex;
  check('conversion helpers exist', typeof idf === 'function' && typeof idh === 'function');
  if (typeof idf === 'function' && typeof idh === 'function') {
    check('key 0 converts to bits 0x00800000 (exponent clamped up from 0)', bitsOf(idf(0)) === 0x00800000, bitsOf(idf(0)).toString(16));
    check('key 1 converts to bits 0x00800001', bitsOf(idf(1)) === 0x00800001);
    check('key 2 converts to bits 0x00800002', bitsOf(idf(2)) === 0x00800002);
    check('particle key 100042 converts to bits 0x008186ca', bitsOf(idf(100042)) === 0x008186ca, bitsOf(idf(100042)).toString(16));
    check('the stored ID is not the numeric key value', idf(1) !== 1 && idf(100042) !== 100042);
    check('exponent 255 is clamped: key 0xff800000 -> bits 0xff000000', bitsOf(idf(0xff800000)) === 0xff000000, bitsOf(idf(0xff800000)).toString(16));
    check('an in-range exponent passes through: key 0x3f800000 -> float 1.0', idf(0x3f800000) === 1.0 && bitsOf(idf(0x3f800000)) === 0x3f800000);
    check('hex form is the 8-digit hex of the converted float bits',
      idh(0) === '00800000' && idh(1) === '00800001' && idh(2) === '00800002' && idh(100042) === '008186ca',
      `${idh(0)} ${idh(1)} ${idh(2)} ${idh(100042)}`);
    check('hex round-trips to the stored float bits',
      [0, 1, 2, 100, 100042, 100099, 0x3f800000, 0xff800000].every((k) => parseInt(idh(k), 16) === bitsOf(idf(k))));
  }
}

// 3. Channel layout, coverage, manifest direction and
// per-particle names. Same fixture as the #222 test:
// 2 pixels, spp 4: px0 = sphere 3 + background 1;
// px1 = particle 2 + ground 2.
{
  const crypto = new Float32Array([1, 3, 0, 1, 100042, 2, 2, 2]);
  const { channels, manifest } = X.pbrExportCryptoExrChannels(crypto, 4, 2);
  const by = Object.fromEntries(channels.map((c) => [c.name, c]));
  check('channels are exactly the four FLOAT channels of layer 00 (no cryptomatte01.R)',
    channels.length === 4 && channels.every((c) => c.pixelType === 'float')
      && ['cryptomatte00.R', 'cryptomatte00.G', 'cryptomatte00.B', 'cryptomatte00.A'].every((n) => by[n])
      && !by['cryptomatte01.R'],
    channels.map((c) => c.name).join(','));
  check('rank layout: R=converted id1, G=cov1, B=converted id2, A=cov2',
    !!by['cryptomatte00.A']
      && bitsOf(by['cryptomatte00.R'].data[0]) === 0x00800001 && by['cryptomatte00.G'].data[0] === 0.75
      && bitsOf(by['cryptomatte00.B'].data[0]) === 0x00800000 && by['cryptomatte00.A'].data[0] === 0.25
      && bitsOf(by['cryptomatte00.R'].data[1]) === 0x008186ca && by['cryptomatte00.G'].data[1] === 0.5
      && bitsOf(by['cryptomatte00.B'].data[1]) === 0x00800002 && by['cryptomatte00.A'].data[1] === 0.5);
  check('coverage sums to 1 per pixel across G and A',
    !!by['cryptomatte00.A']
      && Math.abs(by['cryptomatte00.G'].data[0] + by['cryptomatte00.A'].data[0] - 1) < 1e-6
      && Math.abs(by['cryptomatte00.G'].data[1] + by['cryptomatte00.A'].data[1] - 1) < 1e-6);
  check('manifest maps names to converted ID hex (specification direction)',
    manifest['background'] === '00800000' && manifest['sphere'] === '00800001'
      && manifest['ground'] === '00800002' && manifest['particle/100042'] === '008186ca',
    JSON.stringify(manifest));
  check('manifest carries no decimal-ID keys (the pre-#245 direction is gone)',
    manifest['0'] === undefined && manifest['1'] === undefined && manifest['2'] === undefined && manifest['100042'] === undefined,
    JSON.stringify(manifest));
  check('name mapping: fixed names kept, particles are named per key',
    X.pbrExportCryptoNameForKey(0) === 'background' && X.pbrExportCryptoNameForKey(1) === 'sphere'
      && X.pbrExportCryptoNameForKey(2) === 'ground' && X.pbrExportCryptoNameForKey(100) === 'particle/100'
      && X.pbrExportCryptoNameForKey(100042) === 'particle/100042'
      && X.pbrExportCryptoNameForKey(100) !== X.pbrExportCryptoNameForKey(101));
}

// 4. Header attributes: indexed by the layer metadata
// key, and they survive an EXR encode/decode round trip
// together with the converted ID channels.
{
  const attrsFn = X.pbrExportCryptoExrAttributes;
  check('attributes helper exists', typeof attrsFn === 'function');
  if (typeof attrsFn === 'function') {
    const crypto = new Float32Array([1, 3, 0, 1, 100042, 2, 2, 2]);
    const { channels, manifest } = X.pbrExportCryptoExrChannels(crypto, 4, 2);
    const attrs = attrsFn(manifest);
    const keys = Object.keys(attrs).sort();
    check('attribute keys are cryptomatte/881c23b/{conversion,hash,manifest,name}',
      JSON.stringify(keys) === JSON.stringify([
        'cryptomatte/881c23b/conversion', 'cryptomatte/881c23b/hash',
        'cryptomatte/881c23b/manifest', 'cryptomatte/881c23b/name']),
      keys.join(','));
    check('attribute values: name and conversion',
      attrs['cryptomatte/881c23b/name'] === 'cryptomatte'
        && attrs['cryptomatte/881c23b/conversion'] === 'uint32_to_float32');
    check('manifest attribute parses back to the name -> ID map',
      JSON.stringify(JSON.parse(attrs['cryptomatte/881c23b/manifest'])) === JSON.stringify(manifest));
    const back = E.decodeExr(E.encodeExr({ width: 2, height: 1, channels, attributes: attrs }));
    check('layered attributes survive the EXR round trip',
      back.attributes['cryptomatte/881c23b/name'] === 'cryptomatte'
        && back.attributes['cryptomatte/881c23b/conversion'] === 'uint32_to_float32'
        && back.attributes['cryptomatte/name'] === undefined,
      JSON.stringify(Object.keys(back.attributes)));
    const r = back.channels.find((c) => c.name === 'cryptomatte00.R');
    const a = back.channels.find((c) => c.name === 'cryptomatte00.A');
    check('converted IDs and rank-2 coverage survive the EXR round trip exactly',
      r.pixelType === 'float' && bitsOf(r.data[0]) === 0x00800001 && bitsOf(r.data[1]) === 0x008186ca
        && a.pixelType === 'float' && a.data[0] === 0.25 && a.data[1] === 0.5);
  }
  const exp = readFileSync(join(ROOT, 'lib/gpgpuPbrExport.ts'), 'utf8');
  check('export module no longer lays out cryptomatte01.R and uses cryptomatte00.A',
    !exp.includes("'cryptomatte01.R'") && exp.includes("'cryptomatte00.A'"));
}

// 5. Registry untouched: 0 new keys (the base here is
// the #245 landing base -- the product tree after the
// #234 landing, 2,020 keys; count and fingerprint are
// the base's own pins, re-pinned at the landing,
// 2026-12-15).
{
  const reg = JSON.parse(readFileSync(join(ROOT, 'lib/keyRegistry/key_registry.json'), 'utf8'));
  const entry = reg.keys.find((e) => e.key === 'gpgpuPbrExportFormat');
  check('registry: format enum still includes cryptomatte',
    !!entry && entry.type === "'png' | 'exr' | 'cryptomatte'", entry && entry.type);
  const names = reg.keys.map((e) => e.key);
  const fp = createHash('sha256').update([...names].sort().join('\n') + '\n', 'utf8').digest('hex');
  check('registry: key count and fingerprint unchanged by this unit',
    reg.keyCount === names.length && fp.startsWith('bad6c4e5'), // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): fingerprint c11ce0f6… -> abf5a1de… // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): fingerprint abf5a1de… -> 3de82e3a… // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): fingerprint 3de82e3a… -> e023dca5… // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): fingerprint 5379a084… -> ed919c1e… // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): fingerprint ed919c1e… -> bad6c4e5…
    `${reg.keyCount} ${fp.slice(0, 8)}`);
}

// 6. Unit #245 fix: the name <-> ID correspondence
// in the manifest is guarded while it is built. The
// specification's uint32_to_float32 conversion is
// two-to-one on the exponent 0 / 255 bands (keys k
// and k + 2^23 land on the same bits), and every key
// outside 1 / 2 / the particle range shares the name
// 'background', so an unguarded manifest can
// silently lose an ID's name or point a name at the
// wrong ID. Both breaks must fail the export loudly;
// ordinary scenes, repeated keys and band-edge
// neighbours must not throw.
{
  const attempt = (fn) => {
    try { return { threw: false, value: fn() }; }
    catch (e) { return { threw: true, message: String(e && e.message) }; }
  };
  const collA = attempt(() => X.pbrExportCryptoExrChannels(new Float32Array([100042, 4, 0, 0, 8488650, 4, 0, 0]), 4, 2));
  check('conversion collision is detected: keys 100042 and 100042 + 2^23 in one image throw',
    collA.threw && collA.message.includes('008186ca'), collA.threw ? collA.message : 'no throw');
  const collB = attempt(() => X.pbrExportCryptoExrChannels(new Float32Array([0xff800000, 4, 0, 0, 0xff000000, 4, 0, 0]), 4, 2));
  check('exponent-255 collision is detected: keys 0xff800000 and 0xff000000 in one image throw',
    collB.threw && collB.message.includes('ff000000'), collB.threw ? collB.message : 'no throw');
  const alias = attempt(() => X.pbrExportCryptoExrChannels(new Float32Array([0, 2, 5, 2]), 2, 1));
  check("name alias is detected: keys 0 and 5 (both named 'background') in one pixel throw",
    alias.threw && alias.message.includes('background'), alias.threw ? alias.message : 'no throw');
  const repeat = attempt(() => X.pbrExportCryptoExrChannels(new Float32Array([1, 3, 0, 1, 0, 2, 1, 2, 100042, 4, 0, 0]), 4, 3));
  check('repeated keys across pixels and ranks do not throw and resolve as before',
    !repeat.threw && repeat.value.manifest['background'] === '00800000'
      && repeat.value.manifest['sphere'] === '00800001' && repeat.value.manifest['particle/100042'] === '008186ca',
    repeat.threw ? repeat.message : JSON.stringify(repeat.value && repeat.value.manifest));
  const edge = attempt(() => X.pbrExportCryptoExrChannels(new Float32Array([8388607, 2, 8388607, 2, 8388608, 2, 8388608, 2]), 2, 2));
  check('band-edge neighbours 2^23 - 1 and 2^23 do not collide and do not throw',
    !edge.threw && edge.value.manifest['particle/8388607'] === '00ffffff' && edge.value.manifest['particle/8388608'] === '00800000',
    edge.threw ? edge.message : JSON.stringify(edge.value && edge.value.manifest));
  const frac = attempt(() => X.pbrExportCryptoExrChannels(new Float32Array([0.6, 4, 0, 0]), 4, 1));
  check('a fractional key names the rounded key its ID converts (0.6 -> sphere / 00800001)',
    !frac.threw && frac.value.manifest['sphere'] === '00800001' && frac.value.manifest['background'] === '00800000',
    frac.threw ? frac.message : JSON.stringify(frac.value && frac.value.manifest));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
