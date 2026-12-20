/**
 * Splat load request gate (unit #457).
 *
 * The splat store (lib/gpgpuSplatColumns.ts) has three
 * owners in the data-source section: a file load (async —
 * the buffer read and the ingest parse both complete at an
 * uncontrolled time), a streamed SOG session (which
 * republishes into the store as chunks land), and the
 * clear button. Before this gate existed, a file load's
 * completion applied unconditionally: a slow file finishing
 * after the user had started a stream destroyed that
 * session and published over it, a load finishing after a
 * second load overwrote the newer file, and a load
 * finishing after a clear republished the cleared columns.
 *
 * The gate is a monotonic request counter shared by those
 * owners. Starting a file load or a stream takes the next
 * token (begin); clearing invalidates without taking one.
 * An async completion — publish, session destroy, failure
 * display — applies only while its token is still current
 * (isCurrent); a superseded completion drops silently,
 * which is the same "the newest user action wins" rule the
 * streamed session's own dispose flag already applies
 * inside lib/gaussianSplatStream.ts.
 */
export interface SplatLoadGate {
  /** Take the token for a new request, superseding every
   *  earlier one. Returns the token to check at completion. */
  begin(): number;
  /** Supersede any pending request without starting a new
   *  one (the clear button's action). */
  invalidate(): void;
  /** True while `token` still names the latest request. */
  isCurrent(token: number): boolean;
}

export function createSplatLoadGate(): SplatLoadGate {
  let current = 0;
  return {
    begin() {
      current += 1;
      return current;
    },
    invalidate() {
      current += 1;
    },
    isCurrent(token: number) {
      return token === current;
    },
  };
}

/** The one gate for the splat store's ownership. Module
 *  level, like the streamed session's active-session slot:
 *  the store itself is a module-level singleton, so its
 *  ownership gate is one too. */
export const splatLoadGate: SplatLoadGate = createSplatLoadGate();
