// Finds private things in files that are about to be published. What is private is read from this PC when it runs:
// the app's settings, calendar, tasks and keys. None of it is stored here, and none of it is printed.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { homedir, hostname, networkInterfaces } from 'node:os';
import { join } from 'node:path';

export const stateDir = process.env.CIPHER_STATE_DIR || join(homedir(), '.claude/cipher-manager');

const media = /\.(?:png|jpe?g|gif|webp|bmp|ico|icns|svg|woff2?|ttf|otf|mp3|wav|ogg|m4a|mp4|mkv|webm|pdf|jar|zip|csv|tsv|db|sqlite|ppn|onnx|ics|vcf|eml|vtt|srt)$|fixture/i;
const licence = /(?:^|[/-])(?:LICENSE|OFL\.txt)$/;
const lockFile = /(?:package-lock\.json|Cargo\.lock)$/;
const stop = new Set('a an and are as at be by do due for from get has have how in into is it its me my new no not of off on one or our out per re so that the their then this to up us use via was we what when will with you your am pm task tasks meeting call team review update project week weekly daily monthly today tomorrow time date day mon tue wed thu fri sat sun jan feb mar apr jun jul aug sep oct nov dec'.split(' '));
const sampleUsers = new Set(['me', 'you', 'user', 'test', 'demo', 'example', 'name', 'public', 'default', 'alex', 'art', 'x']);

// Things that give themselves away by their shape. The last entry says whether a match counts.
const shapes = [
  ['an IP address', /\b\d{1,3}(?:\.\d{1,3}){3}\b/g, m => !/^(?:127\.|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.)/.test(m[0]) && !['0.0.0.0', '6.0.0.0', '192.168.1.50', '100.64.0.0'].includes(m[0])],
  ['an email address', /[\w.+-]{1,64}@((?:[a-z0-9-]+\.)+[a-z]{2,})\b/gi, m => !/(?:^|\.)(?:example|invalid|test|local)(?:\.(?:com|org|net))?$|\.(?:png|svg|webp)$/i.test(m[1]) && m[0] !== 'git@github.com'],
  ["somebody's user folder", /(?:\b[a-z]:(?:\\+|\/)users|\/home|\/Users)(?:\\+|\/)([\w.-]+)/gi, m => !sampleUsers.has(m[1].toLowerCase())],
  ['a private calendar feed', /https?:\/\/[^\s"'`]{0,2000}\/(?:private-)?[0-9a-f-]{16,}[^\s"'`]{0,2000}\.ics\b/gi],
  ['a link with a key in it', /https?:\/\/[^\s"'`]{0,2000}[?&#](?:t|pair|auth|sig|pwd|[\w-]{0,20}(?:token|key|secret|password|signature))=[\w-]{16,}/gi],
  ['a key of a service', /\b[12]\/\d{10,}(?:\/\d{10,})?:[0-9a-f]{32}\b|\bsk_[0-9a-f]{32,}\b|\bGOCSPX-[\w-]{20,}|\b1\/\/0[\w-]{30,}/g],
  ['a picture or file written out as text', /[\w+/=-]{1000}/g],
  ['a login on a server', /\bssh\s+(?:-\S+\s+)*[\w.-]+@([\w.-]+)/gi, m => !/example/.test(m[1])],
  ['another repository of the owner', /github\.com\/mrzeappleGit\/(?!cipher-manager\b)[\w.-]+/gi],
  ['an order number', /\b(?:order|bestellung)\b[^\n]{0,14}?#?\s?(?:[A-Z]{2,5})?\d{6,}\b|\b\d{3}-\d{7}-\d{7}\b/gi],
  ['a note that this is real', /\b(?:captured|copied|taken|pasted) (?:read-only )?from (?:a |the |my |this )?(?:real|live|user|owner|machine|pc)\b|\breal (?:e-?mails?|orders?|inbox|subject lines?)\b|\bthis user'?s\b/gi],
];

// A folder is written with \, \\ or /, and Claude's project names have a - for every sign in it.
const flat = text => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-');
// In "\nName" the n belongs to the line break, so everything is read a second time without such signs.
const plain = text => text.replace(/%40/g, '@').replace(/\\(?:[nrt]|u[\da-f]{4})|%[\da-f]{2}/gi, ' ');
const textOf = bytes => bytes.toString('utf8').replaceAll('\r\n', '\n');
const digest = bytes => createHash('sha256').update(bytes.toString('latin1').replaceAll('\r\n', '\n'), 'latin1').digest('hex');
const capitalised = text => text.match(/(?<![\p{L}\p{N}])\p{Lu}[\p{L}\p{N}]{2,}/gu) ?? [];
const pairsOf = text => {
  const words = (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(w => !stop.has(w));
  return words.slice(1).map((next, i) => `${words[i]} ${next}`).filter(p => p.split(' ').every(w => /\p{L}{2}/u.test(w)));
};
const privateRepos = () => execFileSync('gh', ['repo', 'list', '--limit', '500', '--visibility', 'private', '--json', 'name', '--jq', '.[].name'], { encoding: 'utf8' }).split('\n').filter(Boolean);

/** The owner's private words, or null on a PC without app data. */
export function ownerWords(dir, repos = privateRepos) {
  const read = file => {
    if (!existsSync(join(dir, file))) return null;
    const value = JSON.parse(readFileSync(join(dir, file), 'utf8'));
    return typeof value === 'string' ? JSON.parse(value) : value;
  };
  const settings = read('settings.json');
  if (!settings) return null;
  const whole = new Map(), names = new Map(), pairs = new Map();
  const add = (kind, value) => {
    value = String(value ?? '').trim().toLowerCase();
    // "Agenda:" and --search are ordinary words with signs around them, so they count like a title of one word.
    const word = value.match(/^[^\p{L}\p{N}]*(\p{L}{3,})[^\p{L}\p{N}]*$/u)?.[1];
    if (word && word !== value && !(value.includes('@') && word.length > 4)) { if (!stop.has(word)) names.set(word, kind); }
    else if (value.length > 4 && flat(value).replaceAll('-', '').length > 2 && /\p{L}|(?:\d\D{0,2}){7}/u.test(value)) whole.set(value, kind);
  };
  // Free text counts line by line, a line of one word like a title, and every link for itself.
  const links = value => String(value ?? '').match(/https?:\S+/g) ?? [];
  const text = (kind, value) => { for (const part of [...String(value ?? '').split('\n'), ...links(value)]) (/^\s*\p{L}+\s*$/u.test(part) ? title : add)(kind, part); };
  const setting = (key, value) => {
    if (typeof value === 'string') {
      add(`your setting ${key}`, value);
      if (URL.canParse(value)) add(`the server in your setting ${key}`, new URL(value).hostname);
    } else for (const [k, v] of Object.entries(value ?? {})) {
      if (!Array.isArray(value)) add(`your setting ${key}`, k);
      setting(key, v);
    }
  };
  for (const [key, value] of Object.entries(settings)) setting(key, value);
  add('the server in your setting sshHost', settings.sshHost?.split('@').pop());
  const title = (kind, value) => {
    for (const link of links(value)) add(kind, link);
    value = String(value ?? '').replace(/https?:\S+/g, ' ').trim();
    const oneWord = /^\p{L}[\p{L}\p{N}]{2,}$/u.test(value);
    if (!oneWord || value.includes('İ')) add(kind, value); // İ is two signs in small letters, which no single word matches
    for (const p of pairsOf(value)) pairs.set(p, kind);
    for (const n of oneWord ? [value] : capitalised(value)) if (!stop.has(n.toLowerCase())) names.set(n.toLowerCase(), kind);
    const bare = value.normalize('NFD').replace(/\p{M}/gu, '');
    if (bare !== value) title(kind, bare); // José is often written Jose
  };
  for (const n of [settings.deckName, settings.asanaMe].join(' ').split(/\s+/)) title('your name', n);
  const deck = read('deck-cache.json');
  // With only Asana or only a calendar set up, the other half is the app's own sample data.
  if (deck?.eventsLive === false && !deck.eventsAt) deck.events = [];
  if (deck?.tasksLive === false) deck.tasks = [];
  for (const e of deck?.events ?? []) { title('your calendar', e.title); title('a place in your calendar', e.location); add('a link in your calendar', e.url); text('an invitation in your calendar', e.description); }
  for (const t of deck?.tasks ?? []) { title('a task of yours', t.name); title('a project of yours', t.proj); add('a link in your tasks', t.url); for (const v of [t.section, t.assignee, ...t.tags ?? [], ...(t.fields ?? []).map(f => f.value)]) title('a person, section, tag or field in your tasks', v); }
  for (const t of read('deck-todos.json') ?? []) { title('a to-do of yours', t.text); title('your calendar', t.meeting?.title); }
  for (const a of read('automations.json') ?? []) { title('an automation of yours', a.name); text('an automation of yours', a.prompt); }
  for (const m of read('missions.json')?.missions ?? []) { for (const name of [m.title, m.goal?.title, ...(m.plan ?? []).map(p => p.text)]) title('a mission of yours', name); for (const free of [m.objective, m.reviewNote, m.cwd]) text('a mission of yours', free); }
  for (const b of read('missions.json')?.briefs ?? []) text('a project brief of yours', b.text);
  for (const b of read('bookmarks.json')?.items ?? []) { title('a bookmark of yours', b.name); title('a bookmark of yours', b.group); add('a bookmark of yours', b.target); }
  for (const f of readdirSync(dir).filter(f => /(?:pass|token|secret|key)[^/]*\.txt$/i.test(f)))
    for (const secret of readFileSync(join(dir, f), 'utf8').split(/\s+/)) if (secret.replace(/^-{5}|-{5}$/g, '').length > 7) whole.set(secret.toLowerCase(), 'a key in the app folder');
  add('the name of this PC', hostname());
  add('your user folder', homedir());
  for (const a of Object.values(networkInterfaces()).flat()) if (!a.internal) {
    whole.set(a.address, "this PC's address");
    if (!/^[0:]+$/.test(a.mac)) whole.set(a.mac, "this PC's address");
  }
  const own = repos();
  if (!own.length) throw new Error('GitHub listed no private repositories, so they cannot be compared. Check which account gh uses.');
  // cipherDeck is also written cipher-deck, and the other way round.
  for (const name of own) for (const n of [name, name.replace(/(?<=[a-z\d])(?=[A-Z])/g, '-'), name.replace(/(?<=\w)[-_.]+/g, '')]) add('a private repository', n);
  return { whole, names, pairs, size: whole.size + names.size + pairs.size, titles: (deck?.events?.length ?? 0) + (deck?.tasks?.length ?? 0), old: !!deck && Date.now() - lstatSync(join(dir, 'deck-cache.json')).mtimeMs > 864e5, failed: (deck?.notes ?? []).some(n => / failed: /.test(n)) };
}

/**
 * What must not go out yet. `files` are `{ path, bytes }`. The list holds `never`, more private words, and
 * what somebody looked at and found harmless: `words`, `lines` and the pictures and data `files`.
 */
export function findPrivate(files, owner, { never = [], words = [], lines = [], files: seen = {} } = {}) {
  const found = [], okWords = new Set(words.map(w => w.toLowerCase())), okLines = new Set(lines);
  const left = map => new Map([...map].filter(([w]) => !okWords.has(w.toLowerCase())));
  const whole = [...left(owner.whole), ...never.map(w => [w, 'on your never list'])].map(([w, kind]) => [flat(w).replace(/^-|-$/g, ''), kind]).filter(([w]) => w), names = left(owner.names), pairs = left(owner.pairs);
  // A word from a title is only telling when the code doesn't use it as an ordinary word. Tests don't count: that is where names leak.
  const lower = new Map([...names.keys()].map(n => [n, 0]));
  for (const { path, bytes } of files) if (!/test|fixture|mock/i.test(path) && !bytes.includes(0)) for (const w of new Set(textOf(bytes).replace(/^#\[cfg\(test\)\]\n(?:pub\S* )?mod [^\n]*\{\n[\s\S]*?(?:^\}|(?![\s\S]))/gm, '').match(/(?<![\p{L}\p{N}])\p{Ll}[\p{L}\p{N}]{2,}/gu))) if (lower.has(w)) lower.set(w, lower.get(w) + 1);
  for (const n of [...names.keys()]) if (lower.get(n) > 2) names.delete(n);

  const edge = c => !c || !/[\p{L}\p{N}]/u.test(c);
  const has = (line, w) => {
    for (let at = line.indexOf(w); at >= 0; at = line.indexOf(w, at + 1)) if (edge(line[at - 1]) && edge(line[at + w.length])) return true;
    return false;
  };
  for (const { path, bytes } of files) {
    // Nobody can read a picture or a data file line by line, so somebody has to look at each new or changed one.
    if ((media.test(path) || bytes.includes(0)) && seen[path] !== digest(bytes)) found.push({ path, line: 0, kind: 'a new or changed picture or data file', file: digest(bytes) });
    const lines = [path, ...textOf(bytes).split('\n')], all = lines.join('\n'), low = flat(`${all} ${plain(all)}`), readable = !bytes.includes(0);
    const near = whole.filter(([w]) => low.includes(w));
    lines.forEach((raw, line) => {
      const kinds = new Set();
      for (const part of new Set([raw, plain(raw)])) {
        // In the bytes of a picture, up to four letters in the right order are only chance, but not in its name.
        for (const [w, kind] of near) if ((readable || !line || w.replaceAll('-', '').length > 4) && has(flat(part), w)) kinds.add(kind);
        for (const [kind, shape, counts = () => true] of shapes) if (!licence.test(path) && [...part.matchAll(shape)].some(counts)) kinds.add(kind);
        if (!readable || lockFile.test(path)) continue;
        for (const p of pairsOf(part)) if (pairs.has(p)) kinds.add(pairs.get(p));
        for (const n of part.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) if (names.has(n)) kinds.add(names.get(n));
      }
      const text = `${path}: ${raw.trim()}`;
      if (kinds.size && !okLines.has(text)) found.push({ path, line, kind: [...kinds].join(', '), text });
    });
  }
  return found;
}

export const describe = found => found.map(f => `  ${f.path}${f.line ? `:${f.line}` : ''}  ${f.kind}`).join('\n');

/** The list once every finding has been looked at. */
export function approve(found, { never = [], words = [], lines = [], files = {} } = {}) {
  return {
    never,
    words,
    lines: [...new Set([...lines, ...found.flatMap(f => f.text ?? [])])].sort(),
    files: Object.fromEntries(Object.entries({ ...files, ...Object.fromEntries(found.filter(f => f.file).map(f => [f.path, f.file])) }).sort()),
  };
}
