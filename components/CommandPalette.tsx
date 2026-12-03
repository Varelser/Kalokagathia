// Command palette (⌘K / Ctrl+K): one search box over the whole app —
// presets by name (Enter loads one), the numeric parameter catalog
// (Enter jumps to the tab that owns the parameter) and operation
// commands (D-06 idea 1, Sugi 2026-12-01: actions are search targets
// too, and the palette opens from a search icon on the top bar as
// well as the keyboard). It upgrades the Play tab's parameter search
// into a global, keyboard-first launcher: open with ⌘K from anywhere,
// type, ↑/↓ to choose, Enter to act, Esc to close. Rows run on click
// exactly like Enter runs the selected row (acceptance condition
// carried from the 2026-11-28 audit, verified by the D-06 probe).

import React from 'react';
import type { PresetRecord } from '../types';
import { searchParameters, type ParameterCatalogEntry } from '../lib/parameterCatalog';
import { catalogDescription, catalogLabel, useT, useUiLanguage } from '../lib/i18n';
import type { ControlPanelTab } from './controlPanelParts';

/** One operation command the palette can run. The caller (ControlPanel)
 *  wires `run` to the SAME handler the visible control uses, so the
 *  palette never grows a second execution path. `keywords` carries
 *  both languages' search terms because titles render in the current
 *  UI language only. */
export interface PaletteCommand {
  id: string;
  title: string;
  hint?: string;
  keywords?: string;
  run: () => void;
}

/** Event the top bar's search icon dispatches to open the palette
 *  (same window-event convention as kalokagathia:toggle-cinema). */
export const OPEN_PALETTE_EVENT = 'kalokagathia:open-palette';

type PaletteItem =
  | { kind: 'preset'; id: string; title: string; hint: string; presetId: string }
  | { kind: 'parameter'; id: string; title: string; hint: string; entry: ParameterCatalogEntry }
  | { kind: 'command'; id: string; title: string; hint: string; command: PaletteCommand };

const MAX_PRESETS = 8;
const MAX_PARAMETERS = 8;
const MAX_COMMANDS = 6;

export const CommandPalette: React.FC<{
  presets: PresetRecord[];
  onLoadPreset: (presetId: string) => void;
  onJumpToTab?: (tab: ControlPanelTab) => void;
  onRevealParameter?: (entry: ParameterCatalogEntry) => void;
  commands?: PaletteCommand[];
}> = ({ presets, onLoadPreset, onJumpToTab, onRevealParameter, commands }) => {
  const t = useT();
  const language = useUiLanguage();
  const [isOpen, setIsOpen] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const [selectedIndex, setSelectedIndex] = React.useState(0);
  const inputRef = React.useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    const openFresh = () => {
      setQuery('');
      setSelectedIndex(0);
      setIsOpen(true);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setIsOpen((prev) => {
          if (!prev) {
            setQuery('');
            setSelectedIndex(0);
          }
          return !prev;
        });
      } else if (event.key === 'Escape') {
        setIsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener(OPEN_PALETTE_EVENT, openFresh);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener(OPEN_PALETTE_EVENT, openFresh);
    };
  }, []);

  React.useEffect(() => {
    if (isOpen) {
      const timer = window.setTimeout(() => inputRef.current?.focus(), 30);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [isOpen]);

  const items = React.useMemo<PaletteItem[]>(() => {
    const q = query.trim().toLowerCase();
    const presetItems: PaletteItem[] = presets
      .filter((preset) => q === '' || preset.name.toLowerCase().includes(q))
      .slice(0, MAX_PRESETS)
      .map((preset) => ({
        kind: 'preset' as const,
        id: `preset:${preset.id}`,
        title: preset.name,
        hint: t('palette.loadPresetHint'),
        presetId: preset.id,
      }));
    const parameterItems: PaletteItem[] = (q === '' ? [] : searchParameters(query, MAX_PARAMETERS)).map((entry) => {
      const description = catalogDescription(entry.key as string, language);
      return {
        kind: 'parameter' as const,
        id: `param:${entry.tab}:${entry.key}`,
        title: catalogLabel(entry.key as string, entry.label, language),
        hint: description
          ? t('palette.jumpHint', { desc: description, tab: entry.tab })
          : t('palette.jumpHintKey', { key: entry.key as string, tab: entry.tab }),
        entry,
      };
    });
    const commandItems: PaletteItem[] = (commands ?? [])
      .filter((command) => {
        if (q === '') return true;
        const haystack = `${command.title} ${command.keywords ?? ''}`.toLowerCase();
        return haystack.includes(q);
      })
      .slice(0, MAX_COMMANDS)
      .map((command) => ({
        kind: 'command' as const,
        id: `cmd:${command.id}`,
        title: command.title,
        hint: command.hint ?? '',
        command,
      }));
    return [...presetItems, ...commandItems, ...parameterItems];
  }, [presets, query, t, language, commands]);

  const clampedIndex = Math.min(selectedIndex, Math.max(0, items.length - 1));

  if (!isOpen) {
    return null;
  }

  const runItem = (item: PaletteItem | undefined) => {
    if (!item) return;
    if (item.kind === 'preset') {
      onLoadPreset(item.presetId);
    } else if (item.kind === 'command') {
      item.command.run();
    } else {
      onJumpToTab?.(item.entry.tab);
      onRevealParameter?.(item.entry);
    }
    setIsOpen(false);
  };

  const onInputKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      setIsOpen(false);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSelectedIndex((prev) => Math.min(items.length - 1, prev + 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSelectedIndex((prev) => Math.max(0, prev - 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      runItem(items[clampedIndex]);
    }
  };

  return (
    <div
      data-testid="command-palette"
      className="fixed inset-0 z-[100] flex items-start justify-center bg-black/60 backdrop-blur-sm pt-[12vh] px-4"
      onClick={() => setIsOpen(false)}
    >
      <div
        className="w-full max-w-xl rounded-2xl border border-white/15 bg-neutral-900/95 text-white shadow-2xl overflow-hidden"
        onClick={(event) => event.stopPropagation()}
      >
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(event) => { setQuery(event.target.value); setSelectedIndex(0); }}
          onKeyDown={onInputKeyDown}
          placeholder={t('palette.placeholder')}
          className="w-full bg-transparent px-4 py-3.5 text-sm outline-none placeholder:text-white/30 border-b border-white/10"
        />
        <div className="max-h-[50vh] overflow-y-auto py-2">
          {items.length === 0 && (
            <p className="px-4 py-3 text-[11px] text-white/40">{t('palette.empty')}</p>
          )}
          {items.map((item, index) => (
            <button
              key={item.id}
              type="button"
              data-testid="palette-row"
              data-palette-kind={item.kind}
              data-palette-title={item.title}
              onMouseEnter={() => setSelectedIndex(index)}
              onClick={() => runItem(item)}
              className={`flex w-full items-center justify-between gap-3 px-4 py-2 text-left ${index === clampedIndex ? 'bg-white/10' : ''}`}
            >
              <span className="min-w-0">
                <span className="block truncate text-xs font-medium">{item.title}</span>
                <span className="block truncate font-mono text-[9px] text-white/35">{item.hint}</span>
              </span>
              <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[9px] uppercase tracking-wider ${item.kind === 'preset' ? 'border-white/25 text-white/60' : 'border-white/15 text-white/40'}`}>
                {item.kind === 'preset' ? 'Preset' : item.kind === 'command' ? t('palette.kindCommand') : 'Param'}
              </span>
            </button>
          ))}
        </div>
        <p className="px-4 py-2 text-[10px] text-white/30 border-t border-white/10">
          {t('palette.footer')}
        </p>
      </div>
    </div>
  );
};
