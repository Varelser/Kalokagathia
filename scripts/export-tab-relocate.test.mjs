// EXPORT-TAB-RELOCATE (#311) — pins for moving the still-image
// export cluster (ControlPanelFooter) out of the preset shelf's
// bottom into the sheet's own "Export" tab (UI prototype stage
// 3 / H), the receiving half that #304-3 did not take.
//
// The pin set is source-assertion based, like the shell-track and
// stream-widget-shelf units: the sheet must carry the export view
// switch and the Export tab at the end of its tab strip, the
// footer must be rendered exactly once across the deck (in the
// sheet, no longer in the shelf), the regular sections must stay
// mounted (hidden) behind the export view so their local state
// survives the switch, and selecting any regular tab must return
// to the sections. The stream section is NOT part of this unit:
// its relocation was #310 (STREAM-RELOCATE-TO-BAND), which landed
// before this unit — the stream state is owned by
// TransportStreamHost and the stream row lives in the transport
// band. This unit leaves that placement untouched, and one pin
// below fixes it in the form #310 left it.
// Run: node scripts/export-tab-relocate.test.mjs   (from the project root)
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const count = (text, needle) => text.split(needle).length - 1;

const panel = read('components/ControlPanel.tsx');
const chrome = read('components/controlPanelChrome.tsx');
const strings = read('lib/uiStrings.ts');

/* ---- the sheet-side view switch ---------------------------------- */
check(
  'sheet declares the export view switch (transient, no config key)',
  panel.includes('const [sheetExportView, setSheetExportView] = React.useState(false);'),
);
check(
  'panel imports the export cluster from chrome',
  panel.includes('ControlPanelFooter,') && panel.includes("from './controlPanelChrome'"),
);

/* ---- the Export tab in the sheet tab strip ------------------------ */
check('sheet tab strip offers the export tab', panel.includes('data-testid="sheet-tab-export"'));
check(
  'export tab sits after the tier tabs in the strip',
  panel.indexOf('data-testid="sheet-tab-export"') > panel.indexOf('getTabsForTier(panelTier).map'),
);
check(
  'export tab label and title come from uiStrings',
  panel.includes("{tShell('export.tab')}") && panel.includes("title={tShell('export.tabTitle')}"),
);
check(
  'uiStrings carries the export tab strings',
  strings.includes("'export.tab':") && strings.includes("'export.tabTitle':"),
);
check(
  'export tab selection state is the export view switch',
  panel.includes('aria-selected={sheetExportView}'),
);
check(
  'regular tabs deselect while the export view is on',
  panel.includes('aria-selected={!sheetExportView && activeTab === tab.id}'),
);

/* ---- the cluster renders once, in the sheet ----------------------- */
check(
  'sheet renders the export cluster inside the export view',
  panel.indexOf('{sheetExportView && (') >= 0
    && panel.indexOf('<ControlPanelFooter') > panel.indexOf('{sheetExportView && (')
    && panel.indexOf('<ControlPanelFooter') < panel.indexOf('<ControlPanelContent'),
);
check(
  'export cluster is rendered exactly once across the deck, in the sheet',
  count(panel, '<ControlPanelFooter') === 1 && count(chrome, '<ControlPanelFooter') === 0,
);
check(
  'sections stay mounted (hidden) behind the export view',
  panel.includes("className={sheetExportView ? 'hidden' : 'contents'}"),
);

/* ---- returning to the sections ------------------------------------ */
{
  const jumpAt = panel.indexOf('const jumpToTab');
  const jumpBlock = jumpAt >= 0 ? panel.slice(jumpAt, jumpAt + 200) : '';
  check('jumpToTab returns to the sections', jumpBlock.includes('setSheetExportView(false);'));
  const barAt = panel.indexOf('const handleSelectBarTab');
  const barBlock = barAt >= 0 ? panel.slice(barAt, barAt + 200) : '';
  check('sheet tab selection returns to the sections', barBlock.includes('setSheetExportView(false);'));
}

/* ---- the shelf side: cluster out, stream placement untouched ------ */
check(
  'shelf no longer renders the export cluster',
  !chrome.includes('<ControlPanelFooter'),
);
check(
  'footer definition stays in chrome (single definition)',
  chrome.includes('export const ControlPanelFooter') && chrome.includes('data-testid="deck-export-view"'),
);
check(
  'stream placement stays in the #310 transport-band form (not part of this unit)',
  chrome.includes('<TransportStreamRow stream={stream} onCopyObsUrl={onCopyStream} />')
    && !chrome.includes('<CanvasStreamWidget stream={stream} />'),
);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
