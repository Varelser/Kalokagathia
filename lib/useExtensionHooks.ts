import { useSyncExternalStore } from 'react';
import {
  getExtensionRecords,
  subscribeExtensionRecords,
  type ExtensionRecord,
} from './gpgpuExtensionStore';
import {
  getExtensionProjectNotice,
  subscribeExtensionProjectNotice,
  type ExtensionProjectNoticeState,
} from './gpgpuExtensionProject';

/**
 * React read hooks for the extension store and the project
 * notice (EXT-1/EXT-3). The hooks live apart from the store
 * modules on purpose (the userPresetStore / useUserPresets
 * separation): the stores stay React-free pure logic, so
 * Node-side bundles that shim 'react' (the project-transfer
 * tests) can include them.
 */
export function useExtensionRecords(): readonly ExtensionRecord[] {
  return useSyncExternalStore(subscribeExtensionRecords, getExtensionRecords, getExtensionRecords);
}

export function useExtensionProjectNotice(): ExtensionProjectNoticeState {
  return useSyncExternalStore(subscribeExtensionProjectNotice, getExtensionProjectNotice, getExtensionProjectNotice);
}
