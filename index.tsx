import React from 'react';
import ReactDOM from 'react-dom/client';
import './styles.css';
import App from './App';
import {
  ensureStorageHydration,
  pruneOversizedMirroredPayloads,
  PRESET_SEQUENCE_PAYLOAD_KEY,
  PRESETS_PAYLOAD_KEY,
  PROJECT_PAYLOAD_KEY,
} from './lib/storageDb';

// 'monosphere-project-v2' is a legacy key that is NOT migrated to
// IndexedDB (current code still reads it as a fallback), so its
// oversized prune keeps the original immediate behaviour.
const LEGACY_KEYS_TO_PRUNE = ['monosphere-project-v2'] as const;
// Migrated keys are pruned only after hydration proves IndexedDB
// holds each payload (FIX-456 (c)): at module load the localStorage
// copy may still be the only copy of a legitimate oversized payload,
// and the old unconditional prune deleted it before migration ran.
const MIGRATED_KEYS_TO_PRUNE = [
  PROJECT_PAYLOAD_KEY,
  PRESETS_PAYLOAD_KEY,
  PRESET_SEQUENCE_PAYLOAD_KEY,
] as const;
const MAX_LOCAL_STORAGE_PAYLOAD_CHARS = 4_000_000;

function pruneOversizedStoragePayloads() {
  if (typeof window === 'undefined') return;

  for (const key of LEGACY_KEYS_TO_PRUNE) {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw && raw.length > MAX_LOCAL_STORAGE_PAYLOAD_CHARS) {
        console.warn(`Removing oversized localStorage payload for ${key}.`);
        window.localStorage.removeItem(key);
      }
    } catch (error) {
      console.warn(`Failed to inspect ${key}:`, error);
    }
  }

  // Kick hydration off at entry load (it previously started at the
  // first hook mount; the promise is shared and rendering is not
  // blocked) and prune the migrated keys' localStorage mirrors once
  // it settles. The guarded prune inside storageDb removes a mirror
  // only for keys IndexedDB provably holds.
  void ensureStorageHydration().then(() => {
    pruneOversizedMirroredPayloads(MIGRATED_KEYS_TO_PRUNE, MAX_LOCAL_STORAGE_PAYLOAD_CHARS);
  });
}

pruneOversizedStoragePayloads();

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Could not find root element to mount to');
}

const root = ReactDOM.createRoot(rootElement);
root.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
