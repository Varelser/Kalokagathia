#!/usr/bin/env node
// layer1-wp2b-wiring.test.mjs — Layer 1 WP2 phase B3: the
// scene wiring for the two generators completed in B1 / B2.
//
// The attribute stage order in components/sceneGpgpuSystem.tsx
// is now
//   bake -> feedback | dyn -> chain -> mapping -> REP
//        -> rule-write -> consumers
// and this file pins that order and the consumer hand-off
// with source-string pins (the stage5-rep-two-phase test's
// discipline), because the wiring itself only exists as the
// scene's useFrame body:
//
// (a) imports + fragment construction: the mapping fragment
//     is built from parseAttrMappings(config.gpgpuAttrMappings)
//     under the chain's own !groupGateBaked guard; the
//     rule-write fragment is built by
//     buildRuleAttrWriteFragment over ruleLiveRules.
// (b) execution order: chain run < mapping run < REP run(s)
//     < rule-write run, the write run lands after the
//     fracture readback, and attrFinalTexture composes
//     mapping ?? chain ?? dyn.
// (c) consumers: runSimulationPasses receives
//     attrTex: consumerAttrTex and syncVisualUniforms
//     receives attrTexture: drawAttrTex, both defined as the
//     held write texture falling back to the pre-B3 values;
//     the REP's own bindings keep reading simAttrTex.
// (d) the stage-6 L1-2 liquid arguments in the
//     runSimulationPasses call are byte-unchanged.
// (e) the write stage has its own signature, independent of
//     ruleLiveSignature (no interval / merged-plan inputs).
//
// Run: node scripts/layer1-wp2b-wiring.test.mjs

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(join(ROOT, 'components', 'sceneGpgpuSystem.tsx'), 'utf8');

let failures = 0;
let checks = 0;
const check = (name, cond) => {
  checks += 1;
  if (!cond) { failures += 1; console.error(`FAIL: ${name}`); }
};
const count = (needle) => src.split(needle).length - 1;
const idx = (needle) => src.indexOf(needle);

// ── (a) imports + fragment construction ──────────────────
check('a imports the mapping builder + parser from lib/gpgpuAttrMappings',
  src.includes("import { buildAttrMappingFragment, parseAttrMappings } from '../lib/gpgpuAttrMappings';"));
check('a imports buildRuleAttrWriteFragment from lib/gpgpuParticleRulesLive',
  src.includes('buildRuleAttrWriteFragment,')
  && src.includes("} from '../lib/gpgpuParticleRulesLive';"));
check('a mapping fragment is built under the !groupGateBaked guard from the parsed table',
  src.includes('const attrMappingFragment = !groupGateBaked')
  && src.includes("parseAttrMappings(config.gpgpuAttrMappings ?? '')"));
check('a rule-write fragment is built over the merged rule list',
  src.includes('const ruleAttrWriteFragment = buildRuleAttrWriteFragment(\n    ruleLiveRules,'));
check('a both stages reuse the dyn pass class',
  src.includes('new GpgpuAttrDynPass(texSize, attrMappingFragment)')
  && src.includes('new GpgpuAttrDynPass(texSize, ruleAttrWriteFragment)'));

// ── (b) execution order ──────────────────────────────────
const chainRun = idx('attrChainPass.run(');
const mappingRun = idx('attrMappingPass.run(');
const repRunFirst = idx('ruleEvalPass.run(');
const repRunLast = src.lastIndexOf('ruleEvalPass.run(');
const fractureReadback = idx('runtime.noteLiveFractureMask(');
const writeRun = idx('ruleAttrWritePassRef.current.run(');
check('b all four stage runs are present',
  chainRun >= 0 && mappingRun >= 0 && repRunFirst >= 0 && writeRun >= 0);
check('b mapping runs after chain', chainRun < mappingRun);
check('b REP runs after mapping', mappingRun < repRunFirst);
check('b rule-write runs after the REP (both phases)', repRunLast < writeRun);
check('b rule-write runs after the fracture readback', fractureReadback >= 0 && fractureReadback < writeRun);
check('b the write pass reads simAttrTex (the REP input = the final attribute texture)',
  src.includes('ruleAttrWritePassRef.current.run(\n              glCtx, simAttrTex, timeRef.current,\n              {\n                ...attrPassExtra,'));
check('b attrFinalTexture composes mapping ?? chain ?? dyn',
  src.includes('const attrFinalTexture = attrMappingTexture ?? attrChainTexture ?? attrDynTexture;'));
check('b mapping input is the chain output (else stage-1, else bake)',
  src.includes('const chainAttrTex = attrChainTexture ?? attrDynTexture ?? attrTexRef.current;'));
check('b rule-write joins the density-supply detection (a set-attr expression may read den)',
  src.includes('ruleLiveFragment, ruleAttrWriteFragment, ruleVelFxFragments?.fragmentA, ruleVelFxFragments?.fragmentB, ruleVelFxFragments?.fragmentC]'));

// ── (c) consumers ────────────────────────────────────────
check('c consumerAttrTex falls back to simAttrTex',
  src.includes('const consumerAttrTex = ruleAttrWriteTextureRef.current ?? simAttrTex;'));
check('c drawAttrTex falls back to the pre-B3 draw value (via drawAttrBase)',
  src.includes('const drawAttrBase = simZoneOnlyFeedback ? attrTexRef.current : (attrFinalTexture ?? attrTexRef.current);')
  && src.includes('const drawAttrTex = ruleAttrWriteTextureRef.current ?? drawAttrBase;'));
// Pin follow-up (BATCH3-U8 blender-sim-zone landing, 2026-12-10):
// drawAttrTex now goes through drawAttrBase so that a sim-zone-only
// feedback drive keeps the initial bake texture instead of widening
// to the draw side. The fallback chain itself is unchanged.
// Pin follow-up (FIX-R2-LOW-MISC / G3-11, 2026-12-05): the
// spin and orient stages moved after the rule-write stage
// and now also receive consumerAttrTex, so the first
// file-wide occurrence of the hand-off is the spin stage's,
// not the sim passes'. The two checks below keep their
// original meaning by scoping the search to the
// runSimulationPasses call.
check('c runSimulationPasses receives the consumer texture exactly once',
  src.slice(idx('runSimulationPasses({'), idx('liquidPass: liquidPassRef.current,')).split('attrTex: consumerAttrTex,').length - 1 === 1);
check('c the consumer hand-off sits inside the runSimulationPasses call (before the liquid args)',
  idx('runSimulationPasses({') < src.indexOf('attrTex: consumerAttrTex,', idx('runSimulationPasses({'))
  && src.indexOf('attrTex: consumerAttrTex,', idx('runSimulationPasses({')) < idx('liquidPass: liquidPassRef.current,'));
check('c syncVisualUniforms receives the draw texture',
  src.includes('attrTexture: drawAttrTex,'));
check('c pre-B3 consumers keep simAttrTex (REP bindings, stacks; spin/orient read consumerAttrTex since G3-11)',
  count('attrTex: simAttrTex,') >= 3 && count('attrTex: consumerAttrTex,') === 3);

// ── (d) stage-6 L1-2 liquid arguments unchanged ──────────
check('d liquidPass argument is present exactly once, unchanged',
  count('liquidPass: liquidPassRef.current,') === 1);
check('d liquidSpareRT argument is present exactly once, unchanged',
  count('liquidSpareRT: prevPosRTRef.current,') === 1);

// ── (e) independent write signature ──────────────────────
const sigStart = idx('const ruleAttrWriteSignature');
const sigBlock = sigStart >= 0 ? src.slice(sigStart, sigStart + 700) : '';
check('e the write signature exists with its own prefix',
  sigBlock.includes('`raw|'));
check('e the write signature does not ride ruleLiveSignature',
  sigBlock.length > 0 && !sigBlock.includes('ruleLiveSignature'));
check('e the write signature excludes the REP interval and merged plan',
  sigBlock.length > 0 && !sigBlock.includes('ruleLiveInterval') && !sigBlock.includes('merged'));

console.log(`layer1-wp2b-wiring: ${checks - failures}/${checks} checks passed`);
if (failures > 0) process.exit(1);
