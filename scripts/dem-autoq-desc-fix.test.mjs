// DEM-AUTOQ-DESC-FIX dedicated checks.
//
// The DEM auto-quality default was flipped to OFF by
// DEM-AUTOQUALITY-DEFAULT-OFF, but four description texts still
// claimed the old default (ON). This test pins the corrected
// wording: for the key gpgpuGrainsDemAutoQuality, each of the
// four description sources must state the OFF default and must
// no longer claim the ON default, while the mechanism text
// (substep cap 64→48→32) stays intact.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const KEY = 'gpgpuGrainsDemAutoQuality';

let failures = 0;
function check(name, cond, detail = '') {
  if (cond) {
    console.log(`  PASS ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function entryLine(relPath) {
  const text = readFileSync(join(ROOT, relPath), 'utf8');
  const line = text.split('\n').find((l) => l.includes(KEY));
  return line ?? '';
}

// 1. Japanese parameter description: （既定は有効） -> （既定は無効）
{
  const line = entryLine('lib/parameterDescriptions.ts');
  check('parameterDescriptions: entry exists', line.length > 0);
  check('parameterDescriptions: no longer claims 既定は有効', !line.includes('既定は有効'));
  check('parameterDescriptions: states 既定は無効', line.includes('既定は無効'));
  check('parameterDescriptions: mechanism text intact', line.includes('64→48→32'));
}

// 2. English parameter description: "enabled by default" -> "disabled by default"
{
  const line = entryLine('lib/parameterDescriptionsEn.ts');
  check('parameterDescriptionsEn: entry exists', line.length > 0);
  check('parameterDescriptionsEn: no longer claims enabled by default', !line.includes('enabled by default'));
  check('parameterDescriptionsEn: states disabled by default', line.includes('disabled by default'));
  check('parameterDescriptionsEn: mechanism text intact', line.includes('64→48→32'));
}

// 3. AI control catalog gloss: 既定ON -> 既定OFF
{
  const line = entryLine('lib/aiControlCatalog.ts');
  check('aiControlCatalog: entry exists', line.length > 0);
  check('aiControlCatalog: no longer claims 既定ON', !line.includes('既定ON'));
  check('aiControlCatalog: states 既定OFF', line.includes('既定OFF'));
  check('aiControlCatalog: mechanism text intact', line.includes('64→48→32'));
}

// 4. Panel toggle entries (generated from the AI gloss): 既定ON -> 既定OFF
{
  const line = entryLine('lib/panelToggleEntries.ts');
  check('panelToggleEntries: entry exists', line.length > 0);
  check('panelToggleEntries: no longer claims 既定ON', !line.includes('既定ON'));
  check('panelToggleEntries: states 既定OFF', line.includes('既定OFF'));
  check('panelToggleEntries: mechanism text intact', line.includes('64→48→32'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
