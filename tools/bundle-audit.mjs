#!/usr/bin/env node
/**
 * bundle-audit.mjs — report JS/CSS chunk sizes in a dist folder.
 * Usage: node tools/bundle-audit.mjs <distDir> [--json] [--limit-kb 700]
 *        (--limit-kb=700 form is also accepted)
 * - Lists every .js/.mjs/.css file (recursive) sorted by size, largest
 *   first. (.mjs included since the 2026-12-07 commander decision —
 *   pyodide.mjs in the product dist was previously missed.)
 * - "Initial" total = files referenced by index.html (script src / link
 *   href / modulepreload) when index.html exists; otherwise the total.
 *   References are resolved as dist-relative paths (strict path match,
 *   commander decision 2026-12-07) — a same-named file in a different
 *   folder is NOT counted, and external (protocol) URLs never match.
 * - Warns for any single chunk over the limit and for an initial total
 *   over the limit (default 700 kB, the known product initial-chunk size).
 * - Unreadable entries (broken symlinks, permission errors, symlink
 *   cycles) are SKIPPED and reported in `skipped` — never silently
 *   treated as success: when anything was skipped the audit still prints
 *   its report but exits 1.
 * Exit codes: 0 = clean, 1 = completed with skipped entries,
 *             2 = usage error / target missing or not a directory.
 * Read-only: never modifies the audited folder.
 */
import { readdirSync, readFileSync, statSync, realpathSync, existsSync } from 'node:fs';
import { join, relative, posix } from 'node:path';

// --- argument parsing (--limit-kb takes BOTH "--limit-kb 700" and
//     "--limit-kb=700"; its value is never mistaken for the directory) ---
const argv = process.argv.slice(2);
let dir = null;
let asJson = false;
let limitKb = 700;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--json') {
    asJson = true;
  } else if (a === '--limit-kb') {
    limitKb = Number(argv[++i]);
  } else if (a.startsWith('--limit-kb=')) {
    limitKb = Number(a.split('=')[1]);
  } else if (a.startsWith('--')) {
    console.error(`error: unknown option: ${a}`);
    process.exit(2);
  } else if (dir === null) {
    dir = a;
  } else {
    console.error(`error: unexpected extra argument: ${a}`);
    process.exit(2);
  }
}
const USAGE = 'usage: node tools/bundle-audit.mjs <distDir> [--json] [--limit-kb 700]';
if (!dir) {
  console.error(USAGE);
  process.exit(2);
}
if (!Number.isFinite(limitKb) || limitKb <= 0) {
  console.error(`error: --limit-kb must be a positive number, got: ${limitKb}`);
  process.exit(2);
}
const limitBytes = limitKb * 1024;

let dirStat;
try {
  dirStat = statSync(dir);
} catch {
  console.error(`error: cannot read target: ${dir}`);
  console.error(USAGE);
  process.exit(2);
}
if (!dirStat.isDirectory()) {
  console.error(`error: not a directory: ${dir}`);
  console.error(USAGE);
  process.exit(2);
}

// --- walk: every fs call is guarded; failures land in `skipped` with the
//     OS error code instead of an uncaught stack trace. Directory symlink
//     cycles are detected via the ancestor realpath chain. ---
const skipped = [];
function walk(d, out, ancestors) {
  let names;
  try {
    names = readdirSync(d);
  } catch (e) {
    skipped.push({ path: relative(dir, d) || '.', reason: e.code ?? String(e) });
    return out;
  }
  for (const name of names) {
    const p = join(d, name);
    let st;
    try {
      st = statSync(p); // follows symlinks: broken link -> ENOENT, cycle -> ELOOP
    } catch (e) {
      skipped.push({ path: relative(dir, p), reason: e.code ?? String(e) });
      continue;
    }
    if (st.isDirectory()) {
      let real;
      try {
        real = realpathSync(p);
      } catch (e) {
        skipped.push({ path: relative(dir, p), reason: e.code ?? String(e) });
        continue;
      }
      if (ancestors.has(real)) {
        skipped.push({ path: relative(dir, p), reason: 'symlink cycle' });
        continue;
      }
      ancestors.add(real);
      walk(p, out, ancestors);
      ancestors.delete(real);
    } else if (/\.(mjs|js|css)$/i.test(name)) {
      out.push({ path: p, rel: relative(dir, p), bytes: st.size });
    }
  }
  return out;
}

let rootReal = dir;
try {
  rootReal = realpathSync(dir);
} catch {
  /* statSync above already proved the dir is readable */
}
const files = walk(dir, [], new Set([rootReal])).sort((a, b) => b.bytes - a.bytes);
const total = files.reduce((s, f) => s + f.bytes, 0);

// Initial set: files referenced from index.html, if present. References
// are normalised to dist-relative paths and matched strictly against each
// file's relative path — the old basename match could count a same-named
// file from a different folder (commander decision 2026-12-07).
function normalizeRef(ref) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(ref)) return null; // external URL: never a local file
  const cleaned = ref.replace(/\\/g, '/').replace(/^\/+/, '').replace(/^(\.\/)+/, '');
  const norm = posix.normalize(cleaned);
  return norm === '.' ? null : norm;
}
let initialFiles = null;
const indexPath = join(dir, 'index.html');
if (existsSync(indexPath)) {
  try {
    const html = readFileSync(indexPath, 'utf8');
    const refs = new Set();
    for (const m of html.matchAll(/(?:src|href)="([^"]+\.(?:mjs|js|css))"/g)) {
      const r = normalizeRef(m[1]);
      if (r) refs.add(r);
    }
    initialFiles = files.filter((f) => refs.has(f.rel.replace(/\\/g, '/')));
  } catch (e) {
    skipped.push({ path: 'index.html', reason: e.code ?? String(e) });
  }
}
const initialTotal = initialFiles ? initialFiles.reduce((s, f) => s + f.bytes, 0) : total;

const kb = (b) => `${(b / 1024).toFixed(1)} kB`;
const warnings = [];
for (const f of files) if (f.bytes > limitBytes) warnings.push(`chunk over limit: ${f.rel} (${kb(f.bytes)})`);
if (initialTotal > limitBytes) warnings.push(`initial total over limit: ${kb(initialTotal)}`);
for (const s of skipped) warnings.push(`skipped (unreadable): ${s.path} (${s.reason})`);

const report = {
  dir,
  fileCount: files.length,
  totalBytes: total,
  initialBytes: initialTotal,
  limitBytes,
  files: files.map((f) => ({ file: f.rel, bytes: f.bytes })),
  skipped,
  warnings,
};

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`bundle audit: ${dir}`);
  console.log(`files: ${files.length}  total: ${kb(total)}  initial: ${kb(initialTotal)}  limit: ${kb(limitBytes)}`);
  for (const f of files) console.log(`  ${kb(f.bytes).padStart(10)}  ${f.rel}`);
  if (skipped.length) console.log(`skipped: ${skipped.length} unreadable entr${skipped.length === 1 ? 'y' : 'ies'}`);
  if (warnings.length) {
    console.log('WARNINGS:');
    for (const w of warnings) console.log(`  ! ${w}`);
  } else {
    console.log('no warnings');
  }
}
process.exit(skipped.length ? 1 : 0);
