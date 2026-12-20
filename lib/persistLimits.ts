// Shared persistence size limits (R3 L12). These constants used to be
// declared separately in presetLibraryPersist.ts, appStateLibrary.ts and
// storageDb.ts and kept equal by hand (a comment said "must stay
// readable"). One definition removes the drift risk; the cross-file
// invariants (client sync cap <= server cap) are pinned by
// scripts/r3-persist-limits.test.mjs.

/** localStorage payloads above this many characters are neither written
 *  (presetLibraryPersist), mirrored (storageDb) nor read back
 *  (appStateLibrary). */
export const LOCAL_STORAGE_PAYLOAD_MAX_CHARS = 4_000_000;
