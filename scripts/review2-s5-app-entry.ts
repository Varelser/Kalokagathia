// REVIEW2 S5/B-6 behavioral checks (isolated unit REVIEW2-S5-APP):
// the starter fill-in's "untouched" judgment in App.tsx now compares
// full sequence-item content via presetSequenceEquals /
// presetSequenceItemEquals (lib/appStateLibrary.ts). The previous
// judgment compared ids only, so edits to label / holdSeconds /
// transitionSeconds / easing / drive fields / keyframeConfig were
// invisible to it. Bundled and run by scripts/review2-s5-app.test.mjs
// (the structural pins for B-6's dependency change and for B-7 live
// in that runner; B-7's runtime behaviour is pinned by the unit's
// browser probe on the mini).
import { presetSequenceEquals, presetSequenceItemEquals } from '../lib/appStateLibrary';
import { normalizeConfig } from '../lib/appStateConfig';
import type { ParticleConfig, PresetSequenceItem } from '../types';

let failures = 0;
function check(name: string, condition: boolean, detail = ''): void {
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${condition ? '' : ` — ${detail}`}`);
  if (!condition) failures += 1;
}

function makeItem(overrides: Partial<PresetSequenceItem> = {}): PresetSequenceItem {
  return {
    id: 'seq-1',
    presetId: 'preset-1',
    label: 'Keyframe',
    holdSeconds: 3.02,
    transitionSeconds: 1.12,
    transitionEasing: 'ease-in-out',
    screenSequenceDriveMode: 'inherit',
    screenSequenceDriveStrengthMode: 'inherit',
    screenSequenceDriveStrengthOverride: null,
    screenSequenceDriveMultiplier: 1.02,
    keyframeConfig: null,
    ...overrides,
  };
}

// Same content, independently constructed objects -> untouched.
check(
  'B-6 identical content compares equal',
  presetSequenceEquals([makeItem(), makeItem({ id: 'seq-2', presetId: 'preset-2' })],
    [makeItem(), makeItem({ id: 'seq-2', presetId: 'preset-2' })]),
);
check('B-6 empty sequences compare equal', presetSequenceEquals([], []));

// Every non-id field edit must be visible to the judgment.
check('B-6 holdSeconds edit is detected', !presetSequenceItemEquals(makeItem(), makeItem({ holdSeconds: 5 })));
check('B-6 transitionSeconds edit is detected', !presetSequenceItemEquals(makeItem(), makeItem({ transitionSeconds: 0.5 })));
check('B-6 label edit is detected', !presetSequenceItemEquals(makeItem(), makeItem({ label: 'Intro' })));
check('B-6 transitionEasing edit is detected', !presetSequenceItemEquals(makeItem(), makeItem({ transitionEasing: 'linear' })));
check('B-6 drive mode edit is detected', !presetSequenceItemEquals(makeItem(), makeItem({ screenSequenceDriveMode: 'off' })));
check(
  'B-6 drive strength override edit is detected',
  !presetSequenceItemEquals(
    makeItem({ screenSequenceDriveStrengthMode: 'override', screenSequenceDriveStrengthOverride: 0.5 }),
    makeItem({ screenSequenceDriveStrengthMode: 'override', screenSequenceDriveStrengthOverride: 0.75 }),
  ),
);
check('B-6 drive multiplier edit is detected', !presetSequenceItemEquals(makeItem(), makeItem({ screenSequenceDriveMultiplier: 2 })));
check('B-6 id change is detected', !presetSequenceItemEquals(makeItem(), makeItem({ id: 'seq-9' })));
check('B-6 presetId change is detected', !presetSequenceItemEquals(makeItem(), makeItem({ presetId: 'preset-9' })));
check(
  'B-6 length change is detected',
  !presetSequenceEquals([makeItem()], [makeItem(), makeItem({ id: 'seq-2', presetId: 'preset-2' })]),
);

// keyframeConfig: deep-compared, key order irrelevant, values decisive.
const configA = normalizeConfig({ cameraDistance: 42, layer1Count: 1234 } as Partial<ParticleConfig>);
const configBReordered = Object.fromEntries(
  Object.entries(structuredClone(configA)).reverse(),
) as ParticleConfig;
check(
  'B-6 keyframeConfig with reordered keys compares equal',
  presetSequenceItemEquals(makeItem({ keyframeConfig: configA }), makeItem({ keyframeConfig: configBReordered })),
);
const configC = normalizeConfig({ cameraDistance: 43, layer1Count: 1234 } as Partial<ParticleConfig>);
check(
  'B-6 keyframeConfig value edit is detected',
  !presetSequenceItemEquals(makeItem({ keyframeConfig: configA }), makeItem({ keyframeConfig: configC })),
);
check(
  'B-6 keyframeConfig null vs present is detected',
  !presetSequenceItemEquals(makeItem({ keyframeConfig: null }), makeItem({ keyframeConfig: configA })),
);
check(
  'B-6 keyframeConfig undefined vs null compares equal',
  presetSequenceItemEquals(
    makeItem({ keyframeConfig: undefined }),
    makeItem({ keyframeConfig: null }),
  ),
);

if (failures > 0) {
  console.error(`review2-s5-app-entry: ${failures} check(s) failed`);
  process.exit(1);
}
console.log('review2-s5-app-entry: all checks passed');
