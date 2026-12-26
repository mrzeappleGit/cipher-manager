import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { approve, describe, findPrivate, ownerWords, stateDir } from './check-private.mjs';

const rootFiles = new Set(['README.md','LICENSE','SECURITY.md','THIRD_PARTY_NOTICES.md','ROADMAP.md','DESIGN.md','.gitignore','.gitleaks.toml','package.json','package-lock.json','index.html','vite.config.ts','tsconfig.json','tsconfig.node.json']);
// Stays private: it names the words that are.
const listFile = 'public-export.json';
const releaseDocs = new Set(['docs/releasing.md','docs/dependencies.md','docs/testing-windows.md','docs/release-notes.md']);

export function publicPath(path) {
  const parts = path.split('/');
  if (/^browser\/continuity\/(manifest\.json|filter\.js|filter\.test\.mjs|worker\.js|options\.(html|js))$/.test(path)) return true;
  if (isAbsolute(path) || path.includes('\\') || parts.some(p => !p || p === '.' || p === '..')) return false;
  if (parts.some(p => ['.git','.claude','.agents','.codex','node_modules','target','binaries','build','dist','dist-snapshot','.gradle','.idea','gen'].includes(p))) return false;
  if (parts.some(p => p.startsWith('.env')) || /(?:\.pem|\.pfx|\.p12|\.key|\.keystore|\.jks|\.log|\.jsonl|\.exe|\.apk|\.msi)$/i.test(path)) return false;
  // The character art stays private; without it the avatar is a drawn ring.
  if (path.startsWith('src-tauri/vendor/cipher-monitor/assets/avatar/')) return false;
  if (/(?:^|\/)(?:local\.properties|settings\.local\.json|snapshot-data\.json|snapshot\.html)$/.test(path)) return false;
  return rootFiles.has(path) || releaseDocs.has(path) || /^(?:src|src-tauri|public|scripts|mobile|even-g2|streamdeck)\//.test(path) || /^\.github\//.test(path);
}

// Links always go to the public repository.
const publicBytes = bytes => bytes.includes('mrzeappleGit/cipher') ? Buffer.from(bytes.toString('utf8').replace(/mrzeappleGit\/cipher-?manager\b/gi, 'mrzeappleGit/cipher-manager')) : bytes;

/** `check` gets every file before anything is written, and throws to stop the export. */
export function exportPublic(root, destination, paths, check = () => {}) {
  root = resolve(root);
  destination = resolve(destination);
  const relDest = relative(root, destination).replaceAll('\\', '/');
  if (!/^\.release-private\/public-source-[a-zA-Z0-9._-]+$/.test(relDest)) throw new Error('Export destination must be .release-private/public-source-<name> inside this repository');
  if (existsSync(destination)) throw new Error('Export destination already exists; use a new name to avoid stale private files');
  // Refuse linked destination ancestors as well as linked source files.
  const privateDir = join(root, '.release-private');
  if (existsSync(privateDir) && lstatSync(privateDir).isSymbolicLink()) throw new Error('Linked export destination refused');
  const files = [];
  for (const path of [...new Set(paths)].sort()) {
    if (!publicPath(path)) continue;
    let source = root;
    for (const part of path.split('/')) {
      source = join(source, part);
      if (!existsSync(source) || lstatSync(source).isSymbolicLink()) throw new Error(`Missing or linked source refused: ${path}`);
    }
    if (!lstatSync(source).isFile()) continue;
    files.push({ path, bytes: publicBytes(readFileSync(source)) });
  }
  check(files);
  mkdirSync(destination, {recursive: true});
  for (const { path, bytes } of files) {
    const target = join(destination, ...path.split('/'));
    mkdirSync(dirname(target), {recursive: true});
    writeFileSync(target, bytes);
  }
  writeFileSync(join(destination, 'SOURCE_EXPORT.txt'), 'Clean source export. No Git history, tags, credentials or local agent notes are intentionally included. Review and scan before publication.\n');
  return files.map(f => f.path);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = process.cwd(), args = process.argv.slice(2), approving = args.includes('--approve');
  const git = (...a) => execFileSync('git', a, {encoding:'utf8', maxBuffer:32*1024*1024}).split('\0').filter(Boolean);
  const stop = message => { console.error(message); process.exit(1); };
  const unsaved = git('status','--porcelain','--no-renames','--untracked-files=all','-z').map(l => l.slice(3)).filter(publicPath);
  if (unsaved.length) stop(`Only committed files are exported. Commit or remove these first:\n  ${unsaved.join('\n  ')}`);
  const owner = ownerWords(stateDir);
  if (!owner && !process.env.CI) stop('The app data on this PC was not found, so there is nothing to compare the export with. Nothing was exported.');
  if (owner && !owner.titles) stop('The app data on this PC holds no meetings or tasks to compare the export with. Open the app once so it can load them. Nothing was exported.');
  // When nothing at all could be read, the app keeps what it had and saves no error.
  if (owner?.old) stop("The app hasn't read a calendar or Asana for a day, so newer meetings and tasks would be missed. Open the app, and check Calendar & tasks in Settings if that doesn't help. Nothing was exported.");
  if (owner?.failed) stop("The app couldn't read a calendar or Asana the last time it tried, so part of the comparison is missing. Open Calendar & tasks until it shows no error. Nothing was exported.");
  const known = existsSync(join(root, listFile)), list = known ? JSON.parse(readFileSync(join(root, listFile), 'utf8')) : {};
  const destination = resolve(root, args.find(a => a !== '--approve') || `.release-private/public-source-${new Date().toISOString().replace(/[:]/g,'-')}`);
  const included = exportPublic(root, destination, git('ls-files','-z'), files => {
    // Without app data, such as on GitHub, the list still says what must not go out.
    const found = owner || known ? findPrivate(files, owner ?? { whole: new Map(), names: new Map(), pairs: new Map() }, list) : [];
    if (approving) {
      writeFileSync(join(root, listFile), JSON.stringify(approve(found, list), null, 2) + '\n');
      stop(`${found.length} added to ${listFile}. Nothing was exported. Check it with git diff, commit it and export again.`);
    }
    if (found.length) stop(`${describe(found)}\n${found.length} places to look at. Nothing was exported.\nReplace what is private with something made up. If all that is left is harmless, run this again with --approve.`);
  });
  console.log(owner ? `Compared with ${owner.titles} meetings and tasks and ${owner.size} private words: nothing found.` : 'Not compared with private words: this PC has no app data.');
  console.log(`Exported ${included.length} files without Git history to ${destination}`);
}
