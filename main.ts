// Chainword — entrypoint for the make.fun submission.
//
// Chainword is a five-letter deduction word game with a chain twist:
// each solved word seeds the next puzzle, so a run feels like one long
// linked chain instead of isolated boards. Players spend hint coins to
// reveal letters, protect a daily streak, and build persistent stats
// (games played, wins, best streak) that survive between sessions.
//
// The playable game is plain static files — no build step — living in
// the sibling game/ folder next to this file. Marketing renders live
// in screenshots/. This program only packages what already exists:
// it copies game/ (and screenshots/, when present) into the output
// directory and asks the vendored dossier builder to describe them.
//
// Run the game locally for a quick look:
//
//     node serve.ts
//
// That serves game/ in a browser. To produce a dossier the way the
// scorer does, run this file instead and point the output elsewhere
// when you do not want the default /output location:
//
//     MAKEFUN_OUTPUT_DIR=/tmp/chainword-out node main.ts
//
// Output directory resolution is simply MAKEFUN_OUTPUT_DIR when set,
// otherwise /output.

import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildDossier,
  DossierError,
  DOSSIER_MAX_BYTES,
  DOSSIER_MAX_IMAGES,
  GAME_PATH_MAX_BYTES,
  INDEX_HTML_MAX_BYTES,
} from './vendor/makefun-game.ts';
import type { DossierCaps } from './vendor/makefun-game.ts';

// The dossier-wide ceilings are imported above so a future reader can
// see where the hard platform limits sit (DOSSIER_MAX_BYTES and
// DOSSIER_MAX_IMAGES), even though the per-entry caps below are the
// values this particular competition actually enforces.
void DOSSIER_MAX_BYTES;
void DOSSIER_MAX_IMAGES;
void GAME_PATH_MAX_BYTES;

const caps: DossierCaps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};

const here = dirname(fileURLToPath(import.meta.url));
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// --- small filesystem helpers -------------------------------------------

type WalkedEntry = {
  rel: string;
  abs: string;
  isDirectory: boolean;
  isFile: boolean;
  size: number;
};

function walkTree(root: string): WalkedEntry[] {
  // Recursive descent keeps the ordering obvious: visit a directory,
  // record each child in sorted name order, then descend into it.
  // The earlier stack-based walk produced the same set, but its LIFO
  // order made per-directory ordering harder to reason about when
  // debugging the refusal report.
  const found: WalkedEntry[] = [];
  const visit = (relDir: string): void => {
    const absDir = relDir === '' ? root : join(root, ...relDir.split('/'));
    let names: string[];
    try {
      names = readdirSync(absDir);
    } catch {
      return;
    }
    names.sort();
    for (const name of names) {
      const rel = relDir === '' ? name : `${relDir}/${name}`;
      const abs = join(root, ...rel.split('/'));
      let info;
      try {
        info = lstatSync(abs);
      } catch {
        found.push({ rel, abs, isDirectory: false, isFile: false, size: 0 });
        continue;
      }
      found.push({
        rel,
        abs,
        isDirectory: info.isDirectory(),
        isFile: info.isFile(),
        size: info.isFile() ? info.size : 0,
      });
      if (info.isDirectory()) visit(rel);
    }
  };
  if (existsSync(root)) visit('');
  found.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return found;
}

/** Human-friendly byte count for report lines, e.g. 50331648 -> "50331648 bytes (48.0 MiB)". */
function describeBytes(n: number): string {
  if (n < 1024) return `${n} bytes`;
  const mib = (n / (1024 * 1024)).toFixed(1);
  return `${n} bytes (${mib} MiB)`;
}

function startsWithBytes(bytes: Uint8Array, magic: readonly number[]): boolean {
  if (bytes.length < magic.length) return false;
  for (let i = 0; i < magic.length; i++) {
    if (bytes[i] !== magic[i]) return false;
  }
  return true;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff];
const SCREENSHOT_NAME_OK = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

function reportGameProblems(outDir: string, problems: string[]): void {
  const gameRoot = join(outDir, 'game');
  if (!existsSync(gameRoot)) {
    problems.push('game/: missing entirely from the output directory');
    return;
  }
  let rootInfo;
  try {
    rootInfo = lstatSync(gameRoot);
  } catch {
    problems.push('game/: cannot be stat-ed in the output directory');
    return;
  }
  if (!rootInfo.isDirectory()) {
    problems.push('game/: exists in the output but is not a directory');
    return;
  }
  const entries = walkTree(gameRoot);
  const fileCap = caps.game_max_files ?? Number.POSITIVE_INFINITY;
  if (entries.length > fileCap) {
    problems.push(
      `game/: ${entries.length} entries, over the game_max_files limit of ${fileCap}`,
    );
    const perTop = new Map<string, number>();
    for (const e of entries) {
      const top = e.rel.includes('/') ? e.rel.split('/')[0] : '(root)';
      perTop.set(top, (perTop.get(top) ?? 0) + 1);
    }
    const ordered = [...perTop.entries()].sort((a, b) => b[1] - a[1]);
    for (const [top, n] of ordered) {
      problems.push(`  game/ top-level "${top}": ${n} entries`);
    }
  }
  const totalBytes = entries.reduce((sum, e) => sum + (e.isFile ? e.size : 0), 0);
  const byteCap = caps.game_max_bytes ?? Number.POSITIVE_INFINITY;
  if (totalBytes > byteCap) {
    problems.push(
      `game/: ${describeBytes(totalBytes)} in total, over the game_max_bytes limit of ${describeBytes(byteCap)}`,
    );
    const heaviest = entries
      .filter((e) => e.isFile)
      .sort((a, b) => b.size - a.size)
      .slice(0, 10);
    for (const f of heaviest) {
      problems.push(`  largest: game/${f.rel} — ${f.size} bytes`);
    }
  }
  const pathCap = caps.game_path_max_bytes ?? GAME_PATH_MAX_BYTES;
  for (const e of entries) {
    const len = Buffer.byteLength(e.rel, 'utf8');
    if (len > pathCap) {
      problems.push(
        `game/${e.rel}: path is ${len} UTF-8 bytes, over game_path_max_bytes (${pathCap})`,
      );
    }
  }
  const indexAbs = join(gameRoot, 'index.html');
  if (!existsSync(indexAbs)) {
    problems.push('game/index.html: missing');
  } else {
    let indexInfo;
    try {
      indexInfo = lstatSync(indexAbs);
    } catch {
      problems.push('game/index.html: cannot be stat-ed');
      return;
    }
    if (!indexInfo.isFile()) {
      problems.push('game/index.html: present but is not a regular file');
    } else if (indexInfo.size > INDEX_HTML_MAX_BYTES) {
      problems.push(
        `game/index.html: ${indexInfo.size} bytes, over INDEX_HTML_MAX_BYTES (${INDEX_HTML_MAX_BYTES})`,
      );
    }
  }
}

function reportScreenshotProblems(outDir: string, problems: string[]): void {
  const shotsRoot = join(outDir, 'screenshots');
  const shotCaps = caps.screenshots;
  if (!shotCaps) return;
  if (!existsSync(shotsRoot)) {
    problems.push('screenshots/: missing entirely from the output directory');
    return;
  }
  const files = walkTree(shotsRoot).filter((e) => e.isFile);
  if (files.length > shotCaps.max) {
    problems.push(
      `screenshots/: ${files.length} files, over the screenshots.max limit of ${shotCaps.max}`,
    );
  }
  for (const shot of files) {
    const baseName = shot.rel.split('/').pop() ?? shot.rel;
    if (shot.rel.includes('/') || !SCREENSHOT_NAME_OK.test(baseName)) {
      problems.push(`screenshots/${shot.rel}: bad screenshot filename`);
    }
    if (shot.size > shotCaps.max_bytes) {
      problems.push(
        `screenshots/${shot.rel}: ${shot.size} bytes, over screenshots.max_bytes (${shotCaps.max_bytes})`,
      );
    }
    let head: Uint8Array;
    try {
      head = readFileSync(shot.abs).subarray(0, 8);
    } catch {
      problems.push(`screenshots/${shot.rel}: cannot be read`);
      continue;
    }
    const looksPng = startsWithBytes(head, PNG_SIGNATURE);
    const looksJpeg = startsWithBytes(head, JPEG_SIGNATURE);
    if (!looksPng && !looksJpeg) {
      problems.push(
        `screenshots/${shot.rel}: first bytes are neither PNG nor JPEG magic`,
      );
    }
  }
}

function printRefusalReport(outDir: string, cause: DossierError): void {
  const problems: string[] = [];
  reportGameProblems(outDir, problems);
  reportScreenshotProblems(outDir, problems);
  const lines: string[] = [];
  lines.push('Chainword: dossier refused.');
  lines.push(`Reason given by buildDossier: ${cause.message}`);
  if (cause.limit) lines.push(`Limit that refused: ${cause.limit}`);
  lines.push('');
  if (problems.length === 0) {
    lines.push('No additional violations were found by re-walking the output.');
    lines.push('(The refusal may concern the dossier text cap or dossier size.)');
  } else {
    lines.push(`All violations found in ${outDir}${sep}:`);
    for (const p of problems) lines.push(`- ${p}`);
  }
  console.error(lines.join('\n'));
}

mkdirSync(outputDir, { recursive: true });
cpSync(join(here, 'game'), join(outputDir, 'game'), { recursive: true });
const localShots = join(here, 'screenshots');
if (existsSync(localShots)) {
  cpSync(localShots, join(outputDir, 'screenshots'), { recursive: true });
}

try {
  const dossierBytes = buildDossier(outputDir, caps);
  writeFileSync(join(outputDir, 'dossier.json'), dossierBytes);
} catch (err) {
  if (err instanceof DossierError) {
    printRefusalReport(outputDir, err);
    process.exitCode = 1;
  } else {
    throw err;
  }
}
