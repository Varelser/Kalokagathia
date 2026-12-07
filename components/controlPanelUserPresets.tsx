import React from 'react';
import { Copy, FolderOpen, Pencil, Save, Trash2 } from 'lucide-react';
import type { UseUserPresetsResult } from '../lib/useUserPresets';
import { useT } from '../lib/i18n';
import { NoticeBanner } from './controlPanelTabsShared';

type ControlPanelUserPresetsProps = {
  formatPresetDate: (value: string) => string;
  userPresetsApi: UseUserPresetsResult;
};

/**
 * "My Presets" block (user presets, public scope only): the visitor's
 * own saved presets, stored in this browser under a payload key that is
 * separate from the bundled library (lib/userPresetStore.ts). Rendered
 * only in the public build — the private build keeps its existing
 * library save UI and never shows this block. Visually it is its own
 * bordered box, distinct from the "Browse Library" box below it, so the
 * read-only bundled library and the visitor's writable list are never
 * confused. All state lives in useUserPresets (App); this component is
 * presentational apart from the name / rename inputs.
 */
export const ControlPanelUserPresets: React.FC<ControlPanelUserPresetsProps> = ({
  formatPresetDate,
  userPresetsApi,
}) => {
  const t = useT();
  const {
    userPresets,
    activeUserPresetId,
    userPresetNotice,
    userPresetLimit,
    isUserPresetLimitReached,
    dismissUserPresetNotice,
    createUserPreset,
    overwriteUserPreset,
    renameUserPreset,
    duplicateUserPreset,
    deleteUserPreset,
    loadUserPreset,
    transitionToUserPreset,
  } = userPresetsApi;

  const [newPresetName, setNewPresetName] = React.useState('');
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [editingName, setEditingName] = React.useState('');

  const handleCreate = () => {
    const created = createUserPreset(newPresetName);
    if (created) {
      setNewPresetName('');
    }
  };

  const handleSubmitRename = (presetId: string) => {
    renameUserPreset(presetId, editingName);
    setEditingId(null);
    setEditingName('');
  };

  return (
    <div className="mt-4 rounded border border-white/10 bg-white/5 p-3">
      <div className="mb-2 text-[10px] uppercase tracking-widest font-bold text-white/70">
        {t('preset.user.heading')}
      </div>
      <p className="mb-3 text-[10px] leading-relaxed text-white/40">
        {t('preset.user.description')}
      </p>
      <div className="grid grid-cols-[1fr_auto] gap-2 mb-2">
        <input
          type="text"
          value={newPresetName}
          onChange={(e) => setNewPresetName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              handleCreate();
            }
          }}
          placeholder={t('preset.user.namePlaceholder')}
          className="w-full bg-black/20 border border-white/10 rounded px-3 py-2 text-xs tracking-wide outline-none focus:border-white/40"
        />
        <button
          onClick={handleCreate}
          disabled={isUserPresetLimitReached}
          className="px-3 py-2 text-[10px] font-bold uppercase rounded border border-white/20 bg-white text-black disabled:opacity-30 disabled:cursor-not-allowed"
        >
          {t('preset.user.saveNew')}
        </button>
      </div>
      <div className="text-[10px] uppercase tracking-widest text-white/40">
        {t('preset.user.count', { count: userPresets.length, limit: userPresetLimit })}
        {isUserPresetLimitReached && (
          <span className="ml-2 text-red-200">{t('preset.user.limitReached')}</span>
        )}
      </div>
      <NoticeBanner notice={userPresetNotice} onDismiss={dismissUserPresetNotice} className="mt-2" />
      {userPresets.length > 0 ? (
        <div className="space-y-2 max-h-72 overflow-y-auto pr-1 mt-3">
          {userPresets.map((preset) => {
            const isActive = preset.id === activeUserPresetId;
            const isEditing = editingId === preset.id;
            return (
              <div
                key={preset.id}
                className={`rounded border transition-colors ${isActive ? 'border-white/35 bg-white/10' : 'border-white/10 bg-black/20'}`}
              >
                {isEditing ? (
                  <div className="p-3 space-y-2">
                    <input
                      type="text"
                      value={editingName}
                      onChange={(e) => setEditingName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          handleSubmitRename(preset.id);
                        }
                        if (e.key === 'Escape') {
                          setEditingId(null);
                          setEditingName('');
                        }
                      }}
                      className="w-full bg-black/30 border border-white/10 rounded px-3 py-2 text-xs outline-none focus:border-white/40"
                    />
                    <div className="flex gap-2">
                      <button onClick={() => handleSubmitRename(preset.id)} className="flex-1 py-2 text-[10px] font-bold uppercase rounded bg-white text-black">
                        Apply
                      </button>
                      <button
                        onClick={() => {
                          setEditingId(null);
                          setEditingName('');
                        }}
                        className="flex-1 py-2 text-[10px] font-bold uppercase rounded border border-white/20"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <button onClick={() => loadUserPreset(preset.id)} className="w-full text-left p-3 hover:bg-white/5 transition-colors">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-xs font-semibold tracking-wide truncate">{preset.name}</div>
                          <div className="mt-1 text-[9px] uppercase tracking-widest text-white/40">
                            Updated {formatPresetDate(preset.updatedAt)}
                          </div>
                        </div>
                        {isActive && (
                          <span className="px-2 py-0.5 text-[8px] font-bold uppercase tracking-widest rounded-full bg-white text-black shrink-0">
                            Active
                          </span>
                        )}
                      </div>
                    </button>
                    <div className="px-3 pb-3 flex gap-2">
                      <button
                        onClick={() => loadUserPreset(preset.id)}
                        className="flex-1 flex items-center justify-center gap-1 py-2 text-[10px] font-bold uppercase rounded border border-white/20 hover:bg-white/10 transition-colors"
                      >
                        <FolderOpen size={12} /> Load
                      </button>
                      <button
                        onClick={() => transitionToUserPreset(preset.id)}
                        className="flex-1 py-2 text-[10px] font-bold uppercase rounded border border-white/20 hover:bg-white/10 transition-colors"
                      >
                        Morph
                      </button>
                      <button
                        onClick={() => overwriteUserPreset(preset.id)}
                        className="px-3 py-2 text-[10px] font-bold uppercase rounded border border-white/20 hover:bg-white/10 transition-colors"
                        title={t('preset.user.overwriteTitle')}
                      >
                        <Save size={12} />
                      </button>
                      <button
                        onClick={() => duplicateUserPreset(preset.id)}
                        disabled={isUserPresetLimitReached}
                        className="px-3 py-2 text-[10px] font-bold uppercase rounded border border-white/20 hover:bg-white/10 transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                        title={t('preset.user.duplicateTitle')}
                      >
                        <Copy size={12} />
                      </button>
                      <button
                        onClick={() => {
                          setEditingId(preset.id);
                          setEditingName(preset.name);
                        }}
                        className="px-3 py-2 text-[10px] font-bold uppercase rounded border border-white/20 hover:bg-white/10 transition-colors"
                        title={t('preset.user.renameTitle')}
                      >
                        <Pencil size={12} />
                      </button>
                      <button
                        onClick={() => deleteUserPreset(preset.id)}
                        className="px-3 py-2 text-[10px] font-bold uppercase rounded border border-red-400/30 text-red-200 hover:bg-red-400/10 transition-colors"
                        title={t('settings.delete')}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <p className="mt-3 text-[10px] text-white/35">{t('preset.user.empty')}</p>
      )}
    </div>
  );
};
