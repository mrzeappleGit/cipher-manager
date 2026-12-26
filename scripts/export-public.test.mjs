import test from 'node:test';
import assert from 'node:assert/strict';
import { publicPath, exportPublic } from './export-public.mjs';
import { approve, findPrivate, ownerWords } from './check-private.mjs';
import { existsSync, mkdtempSync, mkdirSync, utimesSync, writeFileSync, readFileSync } from 'node:fs';
import { homedir, hostname, networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';

test('public source keeps code and release docs, excludes private data and old refs', () => {
  for (const file of ['manifest.json','worker.js','filter.js','filter.test.mjs','options.html','options.js'])
    assert.equal(publicPath('browser/continuity/' + file), true);
  for (const file of ['browser/manifest.json','browser/continuity/notes.md','browser/continuity/data/history.json'])
    assert.equal(publicPath(file), false);
  for (const p of ['src/App.tsx','src-tauri/src/main.rs','src-tauri/vendor/cipher-monitor/src-tauri/tests/fixtures/codex.jsonl.fixture','LICENSE','DESIGN.md','scripts/export-public.mjs','docs/releasing.md','.github/workflows/release.yml']) assert.equal(publicPath(p), true, p);
  for (const p of ['.git/config','.claude/launch.json','.agents/skills/deploy/SKILL.md','docs/superpowers/plans/private.md','snapshot-data.json','.env','src/.env','src-tauri/target/release/app.exe','mobile/android/local.properties','notes.txt','private.pem','src/../notes.txt','public-export.json','src-tauri/vendor/cipher-monitor/assets/avatar/idle.png']) assert.equal(publicPath(p), false, p);
});

test('export creates a fresh directory and refuses overwrite or outside destinations', () => {
  const root = mkdtempSync(join(tmpdir(), 'cipher-export-'));
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src/App.tsx'), 'export default 1;');
  writeFileSync(join(root, '.env'), 'PRIVATE=test');
  const dest = join(root, '.release-private/public-source-test');
  exportPublic(root, dest, ['src/App.tsx','.env']);
  assert.equal(readFileSync(join(dest, 'src/App.tsx'), 'utf8'), 'export default 1;');
  assert.throws(() => exportPublic(root, dest, []), /exists/);
  assert.throws(() => exportPublic(root, join(root, '../outside'), []), /destination/);
});

// Samples are put together here, so the check doesn't stop on its own test.
const planted = [
  ['a home address', '// nas: 10.' + '77.3.9'],
  ['an address on the internet', '// server 81.' + '2.69.142'],
  ['an email address', '// ask someone@' + 'somewhere.net'],
  ['a user folder', "read('C:" + "\\\\Users\\\\somebody\\\\x')"],
  ['a calendar feed', 'https://cal.somewhere.net/' + '0123456789abcdef0123/basic.ics'],
  ['a calendar feed of Google', 'https://cal.somewhere.net/private-' + '0123456789abcdef0123/basic.ics'],
  ['a pairing link', 'https://relay.somewhere.net/?to' + 'ken=0123456789abcdef0123'],
  ['a meeting link', 'https://meet.somewhere.net/j/1?pw' + 'd=0123456789abcdef0123'],
  ['a link with an access token', 'https://api.somewhere.net/?access_to' + 'ken=0123456789abcdef0123'],
  ['a link with a key written with a dash', 'https://api.somewhere.net/?api-k' + 'ey=0123456789abcdef0123'],
  ['a long link with a key', `https://files.somewhere.net/?a=${'b'.repeat(400)}&si` + 'g=0123456789abcdef0123'],
  ['an address in a link', 'https://cal.somewhere.net/embed?src=someone%' + '40somewhere.net'],
  ['a key of a service', `key = "1/12000000000${'00001:'}${'0123456789abcdef'.repeat(2)}"`],
  ['a picture written out as text', `src="data:image/png;base64,${'A'.repeat(1000)}"`],
  ['a file written out for a link', 'A-_b'.repeat(250)],
  ['a server login', 'ssh admin' + '@nas'],
  ['a note that this is real', '// copied from a re' + 'al inbox'],
  ['another repository', 'https://github.com/' + 'mrzeappleGit/somethingElse'],
  ['an order number', '"Your order #1234' + '567 is on its way"'],
  ['a server from the settings', 'ping relay.quietharbor.net'],
  ['a server from a login in the settings', 'ping nas.quietharbor.net'],
  ['a key from the app folder', 'const p = "correct-horse-9"'],
  ['a folder from the settings', 'cd G:/Quiet Harbor/Notes'],
  ['a name inside a setting', '// marigold office'],
  ['a folder on a server', 'scp a.html nas:/srv/quietharbor/a.html'],
  ['a folder that ends in a slash', "open('D:/Quiet Clips/a.mp4')"],
  ['an id of digits', '/tasks?workspace=1200000' + '000000077'],
  ['the user folder in Claude\'s history', `projects/${homedir().replace(/[^\p{L}\p{N}]/gu, '-')}-x`],
  ['the same folder in Claude\'s history', 'projects/G--Quiet-Harbor-Notes'],
  ['a folder with other signs there', 'projects/E--Quiet-Harbor--old--Reels'],
  ['the owner', '// by Wilma'],
  ['a person in a meeting', '// ask Zebulon first'],
  ['a person in a file name', "open('people/zebulon.md')"],
  ['a person after a line break', "'Hi\\nZebulon'"],
  ['a person without the accent', '// ask Zoltan first'],
  ['a meeting that only a to-do remembers', '// the winter regatta'],
  ['a line of an invitation', '// bring the blue folder along'],
  ['a phone number in it', '// call 1 555 010 4477'],
  ['a link in it', 'https://files.somewhere.net/s/77'],
  ['a link of a meeting', 'https://meet.somewhere.net/j/77'],
  ['a place', '// near Larkspur House'],
  ['two words from a task', '// the lantern refit'],
  ['two words from a task in a link', '/search?q=the%20lantern%20refit'],
  ['a project with one word', '// for Garden'],
  ['a person with a task', '// ask Isolde'],
  ['a tag', '// #moonquay'],
  ['a section', '// in Winterfold'],
  ['a link of a task', 'https://tasks.somewhere.net/0/77'],
  ['a link in a to-do', 'https://files.somewhere.net/s/only-a-link'],
  ['a field', '// Fernhollow'],
  ['an automation', '// water the ferns'],
  ['a line of its prompt', '// count the empty jars first'],
  ['a mission', '// the velvet curtain'],
  ['its goal', '// for Saltmarsh'],
  ['its objective', '// the hall has to look new again'],
  ['a step of it', '// call Ottoline'],
  ['its review note', '// peregrine wants more light'],
  ['its folder', "cd 'E:/Curtain Works'"],
  ['a project brief', '// never ring before ten'],
  ['a bookmark', '// the tide table'],
  ['its group', '// the boathouse lease'],
  ['its target', 'https://tides.somewhere.net'],
  ['a private repository', '// see hidden-orchard'],
  ['the same in one word', '// see HiddenOrchard'],
  ['one with a capital inside', '// see quiet_meadow'],
  ['one with two signs, in one word', '// see silentbrook'],
  ['a short key with signs', "const p = 'Wren24!!'"],
  ['a short name with @', '// ask Kai'],
  ['a person with an initial', '// for J. Wu'],
  ['a name with a Turkish capital', '// ask İrem'],
  ['a word on the never list', '// about Thistledown'],
];
// What only this PC can add.
if (hostname().length > 4) planted.push(['the name of this PC', hostname()]);
const network = Object.values(networkInterfaces()).flat().find(a => !a.internal && a.family === 'IPv6' && /[1-9a-f]/.test(a.mac));
if (network) planted.push(['an address of this PC', network.address], ['its hardware address', network.mac]);

function owner(repos = () => ['hidden-orchard', 'quietMeadow', 'silent--brook'], deck = {}, settings = {}, saved = new Date()) {
  const dir = mkdtempSync(join(tmpdir(), 'cipher-owner-'));
  // The app saves its settings as a JSON string.
  writeFileSync(join(dir, 'settings.json'), JSON.stringify(JSON.stringify({ relayUrl: 'https://relay.quietharbor.net', provider: 'codex', deckName: 'Wilma Thornbury', vaultDir: 'G:\\Quiet Harbor\\Notes', clipsDir: 'D:\\Quiet Clips\\', sizzleDir: 'E:\\Quiet.Harbor (old)\\Reels', sshHost: 'admin' + '@nas.quietharbor.net', names: { 'Marigold Office': true }, snapshotRemotePath: '/srv/quietharbor/a.html', asanaWorkspace: '1200000' + '000000077', ...settings })));
  writeFileSync(join(dir, 'deck-cache.json'), JSON.stringify({
    events: [{ title: 'Zebulon / Budget', location: 'Larkspur House', url: 'https://meet.somewhere.net/j/77', description: 'Hi\n@Kai\nİrem\nBring the blue folder along\n+1 (555) 010-4477\nor see <https://files.somewhere.net/s/77>.' }, { title: 'Lunch with Zoltán' }],
    tasks: [{ name: 'Plan the Lantern Refit', proj: 'Garden', section: 'Winterfold', assignee: 'Isolde', tags: ['Moonquay', 'J. Wu'], fields: [{ value: 'Fernhollow' }], url: 'https://tasks.somewhere.net/0/77' }],
    ...deck,
  }));
  utimesSync(join(dir, 'deck-cache.json'), saved, saved);
  writeFileSync(join(dir, 'automations.json'), JSON.stringify([{ name: 'Water the ferns', prompt: 'Be brief.\nCount the empty jars first' }]));
  writeFileSync(join(dir, 'deck-todos.json'), JSON.stringify([{ text: 'https://files.somewhere.net/s/only-a-link', meeting: { title: 'The winter regatta' } }]));
  writeFileSync(join(dir, 'missions.json'), JSON.stringify({ briefs: [{ text: 'Be kind.\nNever ring before ten' }], missions: [{ title: 'Mend the velvet curtain', cwd: 'E:\\Curtain Works', reviewNote: 'Peregrine wants more light', objective: 'Quickly.\nThe hall has to look new again', goal: { title: 'Saltmarsh' }, plan: [{ text: 'Call Ottoline' }] }] }));
  writeFileSync(join(dir, 'bookmarks.json'), JSON.stringify({ items: [{ name: 'Tide table', group: 'Boathouse lease', target: 'https://tides.somewhere.net' }] }));
  writeFileSync(join(dir, 'sample-token.txt'), 'correct-horse-9\nunbreakable!\nWren24!!\n-----BEGIN KEY-----\n');
  return ownerWords(dir, repos);
}
const file = (path, text) => ({ path, bytes: Buffer.from(text) });

test('every kind of private detail is found, whatever file it is in', () => {
  const words = owner();
  for (const [what, line] of planted) assert.deepEqual(findPrivate([file('src/a.ts', `// fine\n${line}\n`)], words, { never: ['Thistledown', ''] }).map(f => f.line), [2], what);
  assert.equal(findPrivate([file('src/hidden-orchard.ts', '')], words).length, 1, 'file name');
  assert.deepEqual(findPrivate([file('src/a.ts', '// ask me@example.com, see 127.0.0.1 and the shed in order 12\nssh me@nas.example.com\n// hidden-orchards')], words), []);
});

test('ordinary words pass, and looking at something once is enough until it changes', () => {
  const words = owner(), picture = file('public/a.png', 'one');
  assert.equal(findPrivate([file('src/a.ts', '// The Budget')], words).length, 1);
  assert.deepEqual(findPrivate([file('src/a.ts', '// The Budget'), ...['b', 'c', 'd'].map(n => file(`src/${n}.ts`, 'const budget = 1;'))], words), []);
  // So is a heading in an invitation, or any other single word with signs around it. A key or a name with @ never is.
  const signs = owner(() => ['.github'], { events: [{ title: 'Budget', description: 'Agenda:\nNotes' }], tasks: [{ name: '🟢 OK' }, { name: 'A / B' }] }, { args: '--search', channel: '@wrenfield' });
  assert.equal(findPrivate([file('src/a.ts', '// agenda\n// notes\n// search\n// github')], signs).length, 4);
  assert.deepEqual(findPrivate(['a', 'b', 'c'].map(n => file(`src/${n}.ts`, '// agenda, notes, search, github, ok, begin, key, a/b')), signs), []);
  assert.equal(findPrivate(['a', 'b', 'c'].map(n => file(`src/${n}.ts`, '// unbreakable\n// wrenfield')), signs).length, 6);
  // In tests a name is still a name, however often it is there.
  assert.equal(findPrivate(['a', 'b', 'c', 'd'].map(n => file(`src/${n}.test.ts`, 'const budget = 1;')), words).length, 4);
  // Rust keeps its tests in the source file, and not always at the end.
  assert.equal(findPrivate(['a', 'b', 'c', 'd'].map(n => file(`src/${n}.rs`, '#[cfg(test)]\nmod tests {\n// budget')), words).length, 4);
  assert.deepEqual(findPrivate(['a', 'b', 'c'].map(n => file(`src/${n}.rs`, '#[cfg(test)]\nmod tests {\n}\nlet budget = 1;')), words), []);
  assert.deepEqual(findPrivate([file('src/a.ts', 'provider: "codex"')], words, { words: ['Codex'] }), []);
  const files = [picture, file('src/a.ts', '// see hidden-orchard')], list = approve(findPrivate(files, words), { never: ['x'], words: ['codex'] });
  assert.deepEqual([list.never, list.words], [['x'], ['codex']]);
  assert.deepEqual(findPrivate(files, words, list), []);
  assert.equal(findPrivate([file('src/a.bin', 'a\0b')], words).length, 1);
  assert.deepEqual(findPrivate([file('public/max.bin', '\0\nmax\nby Wilma')], words, { never: ['Max', 'Wilma'] }).map(f => f.line), [0, 0, 3]);
  assert.equal(findPrivate([file('src/a.bin', 'a\0b by someone@' + 'somewhere.net')], words).length, 2);
  assert.equal(findPrivate([file('public/a.png', 'two'), file('src/a.ts', '// see hidden-orchard!')], words, list).length, 2);
});

test('nothing is compared on a PC without app data, and an empty answer from GitHub is no answer', () => {
  assert.throws(() => owner(() => []), /GitHub/);
  assert.deepEqual([[], ['Showing the calendar as it was'], ['Asana fetch failed: 401']].map(notes => owner(undefined, { notes }).failed), [false, false, true]);
  assert.deepEqual([new Date(), new Date(Date.now() - 2 * 864e5)].map(saved => owner(undefined, undefined, undefined, saved).old), [false, true]);
  // Where only one of the two is set up, the app saves its own samples for the other.
  assert.deepEqual([{ eventsLive: false }, { eventsLive: false, eventsAt: 1 }, { tasksLive: false }].map(deck => owner(undefined, deck).titles), [1, 3, 2]);
  assert.equal(ownerWords(mkdtempSync(join(tmpdir(), 'cipher-empty-')), () => assert.fail('not needed')), null);
});

test('a finding stops the export before anything is written, and links go to the public repository', () => {
  const root = mkdtempSync(join(tmpdir(), 'cipher-export-'));
  writeFileSync(join(root, 'README.md'), 'https://github.com/' + 'mrzeappleGit/cipher-manager/releases');
  const dest = join(root, '.release-private/public-source-test');
  assert.throws(() => exportPublic(root, dest, ['README.md'], () => { throw new Error('found something'); }), /found something/);
  assert.equal(existsSync(dest), false);
  exportPublic(root, dest, ['README.md'], files => assert.equal(files.length, 1));
  assert.equal(readFileSync(join(dest, 'README.md'), 'utf8'), 'https://github.com/mrzeappleGit/cipher-manager/releases');
});
