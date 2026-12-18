import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHANGE_SAVED, CHECK_NOTE, EDIT_TOOLS, isDocPath, noteFor } from '../claude-code/post-edit-hook.mjs';
import { CHECK_NOTE as LIB_CHECK_NOTE, isDocPath as libIsDocPath, savedChangeNotes, verdict } from '../kahneman-loop.ts';

const HOOK = fileURLToPath(new URL('../claude-code/post-edit-hook.mjs', import.meta.url));
const tmp = () => mkdtempSync(join(tmpdir(), 'kahneman-loop-post-'));
const run = (input, dir = tmp()) => {
  const r = spawnSync('node', [HOOK], { input: typeof input === 'string' ? input : JSON.stringify(input), env: { ...process.env, TMPDIR: dir } });
  return { status: r.status, out: r.stdout.toString(), err: r.stderr.toString() };
};
const call = (tool_name, tool_input, ids = {}) => ({ hook_event_name: 'PostToolUse', session_id: 's1', prompt_id: 'p1', tool_name, tool_input, tool_response: {}, ...ids });
const text = r => JSON.parse(r.out).hookSpecificOutput.additionalContext;

test('the hook text is the library text, so the copies cannot drift', () => {
  assert.equal(CHANGE_SAVED, verdict.changeSaved());
  assert.equal(CHECK_NOTE, LIB_CHECK_NOTE);
  assert.equal(`${CHANGE_SAVED}\n${CHECK_NOTE}`, savedChangeNotes({ checkNote: true }).join('\n'));
  const paths = ['a.md', 'A.MD', 'x/b.mdx', 'c.markdown', 'd.rst', 'e.txt', 'notes.TXT', 'a.ts', 'a.py', 'a.ipynb', 'md', 'a.md.ts', 'readme', 'a.json', 'a.log', 'a.mdc'];
  for (const p of paths) assert.equal(isDocPath(p), libIsDocPath(p), p);
  assert.equal(readFileSync(new URL('../kahneman-loop.ts', import.meta.url), 'utf8').includes(String(/\.(md|mdx|markdown|rst|txt)$/i)), true, 'the library rule changed: update the hook');
});

test('a code edit gets the saved-change note and the check note, as hook output Claude Code reads', () => {
  const r = run(call('Edit', { file_path: '/repo/src/a.ts', old_string: 'x', new_string: 'y' }));
  assert.equal(r.status, 0);
  const o = JSON.parse(r.out);
  assert.deepEqual(Object.keys(o), ['hookSpecificOutput']);
  assert.equal(o.hookSpecificOutput.hookEventName, 'PostToolUse');
  assert.equal(o.hookSpecificOutput.additionalContext, savedChangeNotes({ checkNote: true }).join('\n'));
});

test('each of the four tools is read at its path field', () => {
  assert.deepEqual(EDIT_TOOLS, ['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
  const cases = [
    ['Edit', { file_path: '/repo/a.ts' }, true],
    ['MultiEdit', { file_path: '/repo/a.ts', edits: [] }, true],
    ['Write', { file_path: '/repo/a.ts', content: 'x' }, true],
    ['NotebookEdit', { notebook_path: '/repo/a.ipynb', new_source: 'x' }, true],
    ['NotebookEdit', { file_path: '/repo/a.ipynb' }, true],
    ['Edit', { file_path: '/repo/README.md' }, false],
    ['MultiEdit', { file_path: '/repo/notes.txt' }, false],
    ['Write', { file_path: '/repo/doc.RST' }, false],
    ['NotebookEdit', { notebook_path: '/repo/n.md' }, false],
    ['Bash', { command: 'sed -i s/a/b/ a.ts', file_path: '/repo/a.ts' }, false],
    ['Edit', {}, false],
  ];
  for (const [tool, input, gets] of cases) {
    const r = run(call(tool, input));
    assert.equal(r.status, 0, tool);
    assert.equal(r.out !== '', gets, `${tool} ${JSON.stringify(input)}`);
  }
});

test('a doc edit gets nothing, and does not use up the turn\'s check note', () => {
  const dir = tmp();
  assert.equal(run(call('Edit', { file_path: '/repo/NOTES.md' }), dir).out, '');
  assert.equal(text(run(call('Edit', { file_path: '/repo/a.ts' }), dir)), `${CHANGE_SAVED}\n${CHECK_NOTE}`);
});

test('the check note comes once per prompt; the saved-change note comes with every code edit', () => {
  const dir = tmp();
  const edit = (ids, f = '/repo/a.ts') => text(run(call('Edit', { file_path: f }, ids), dir));
  assert.equal(edit({}), `${CHANGE_SAVED}\n${CHECK_NOTE}`);
  assert.equal(edit({}, '/repo/b.ts'), CHANGE_SAVED);
  assert.equal(edit({}), CHANGE_SAVED);
  assert.equal(edit({ prompt_id: 'p2' }), `${CHANGE_SAVED}\n${CHECK_NOTE}`, 'a new prompt asks again');
  assert.equal(edit({ prompt_id: 'p2' }), CHANGE_SAVED);
  assert.equal(edit({ session_id: 's2' }), `${CHANGE_SAVED}\n${CHECK_NOTE}`, 'another session is its own');
});

test('with no prompt_id the check note is once per session', () => {
  const dir = tmp();
  const edit = () => noteFor({ session_id: 'solo', tool_name: 'Write', tool_input: { file_path: '/repo/a.py' } }, dir);
  assert.equal(edit(), `${CHANGE_SAVED}\n${CHECK_NOTE}`);
  assert.equal(edit(), CHANGE_SAVED);
});

test('malformed or empty stdin exits 0 and says nothing', () => {
  for (const bad of ['', 'not json', '{', '[]', 'null', '"x"', '{"tool_name":"Edit"}', '{"tool_name":"Edit","tool_input":"x"}', '{"tool_name":"Write","tool_input":{"file_path":5}}']) {
    const r = run(bad);
    assert.equal(r.status, 0, JSON.stringify(bad));
    assert.equal(r.out, '', JSON.stringify(bad));
    assert.equal(r.err, '', JSON.stringify(bad));
  }
});

test('it runs the same through a symlinked plugin root', () => {
  const dir = tmp();
  symlinkSync(fileURLToPath(new URL('../claude-code', import.meta.url)), join(dir, 'link'));
  const r = spawnSync('node', [join(dir, 'link', 'post-edit-hook.mjs')], { input: JSON.stringify(call('Edit', { file_path: '/repo/a.ts' })), env: { ...process.env, TMPDIR: tmp() } });
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.stdout.toString()).hookSpecificOutput.additionalContext, `${CHANGE_SAVED}\n${CHECK_NOTE}`);
});

test('with no session id the saved-change note comes and the check note never does, and no marker is kept', () => {
  const dir = tmp();
  for (const ids of [{ session_id: undefined, prompt_id: undefined }, { session_id: undefined }, { session_id: '' }]) {
    assert.equal(noteFor({ tool_name: 'Edit', tool_input: { file_path: '/repo/a.ts' }, ...ids }, dir), CHANGE_SAVED);
    assert.equal(noteFor({ tool_name: 'Edit', tool_input: { file_path: '/repo/a.ts' }, ...ids }, dir), CHANGE_SAVED);
  }
  assert.deepEqual(readdirSync(dir), []);
});
