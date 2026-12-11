// FIX-S5-SHELF dedicated checks: the still-image capture
// selection (format / aspect / quality) must survive the
// shelf closing. Before the fix, ControlPanelFooter held
// the selection in local state initialised from the
// defaults and reset the shared capture store to the
// defaults on unmount, so closing the shelf silently
// discarded the user's selection.
// After the fix: the footer initialises from the shared
// store's current value, there is no unmount reset, and
// the store contract says the selection is kept for the
// whole session. Source-pin checks (the CAM/LOCK pattern
// for React lifecycle wiring) plus the defaults contract.
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { build } from 'esbuild';

const ROOT = process.cwd();
let failures = 0;
const check = (name, ok) => { console.log((ok ? 'PASS ' : 'FAIL ') + name); if (!ok) failures++; };

const chrome = readFileSync(ROOT + '/components/controlPanelChrome.tsx', 'utf8');
const footerStart = chrome.indexOf('export const ControlPanelFooter');
const footer = chrome.slice(footerStart, footerStart + 4000);
check('footer found', footerStart >= 0);
check('footer initialises format from the shared store', footer.includes("React.useState<CaptureImageFormat>(() => getCaptureExportOptions().format)"));
check('footer initialises aspect from the shared store', footer.includes("React.useState<CaptureAspectPreset>(() => getCaptureExportOptions().aspect)"));
check('footer initialises quality from the shared store', footer.includes("React.useState(() => getCaptureExportOptions().quality)"));
// Re-pinned by PBR-EXPORT3: the footer effect also pushes aovChannels (unit 3).
check('footer still pushes changes to the store', footer.includes('setCaptureExportOptions({ format: captureFormat, aspect: captureAspect, quality: captureQuality, aovChannels: captureAov })'));
check('no unmount reset of the store remains', !footer.includes('setCaptureExportOptions({ ...DEFAULT_CAPTURE_EXPORT_OPTIONS })'));
check('chrome file no longer references the defaults constant', !chrome.includes('DEFAULT_CAPTURE_EXPORT_OPTIONS'));
check('chrome imports getCaptureExportOptions', chrome.includes("import { getCaptureExportOptions, setCaptureExportOptions } from './sceneCapture';"));

const capture = readFileSync(ROOT + '/components/sceneCapture.tsx', 'utf8');
check('store setter present', capture.includes('export function setCaptureExportOptions'));
check('store getter present', capture.includes('export function getCaptureExportOptions'));
check('store initial value is the defaults', capture.includes('let sharedCaptureExportOptions: CaptureExportOptions = { ...DEFAULT_CAPTURE_EXPORT_OPTIONS };'));
check('store contract comment: kept for the whole session', capture.includes('the selection is kept for the') && capture.includes('closing the shelf does not reset it'));

// Defaults contract (the value a first-ever mount sees).
const entry = 'scripts/.shelf-entry.mjs';
writeFileSync(ROOT + '/' + entry, `export { DEFAULT_CAPTURE_EXPORT_OPTIONS } from ${JSON.stringify(ROOT + '/lib/captureExport.ts')};\n`);
try {
  const bundled = await build({ entryPoints: [ROOT + '/' + entry], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' });
  const mod = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));
  const d = mod.DEFAULT_CAPTURE_EXPORT_OPTIONS;
  check('defaults are png / original / 0.92', d.format === 'png' && d.aspect === 'original' && d.quality === 0.92);
} finally {
  rmSync(ROOT + '/' + entry, { force: true });
}

console.log(failures === 0 ? 'ALL PASS (13 checks)' : failures + ' FAILURES');
process.exit(failures === 0 ? 0 : 1);
