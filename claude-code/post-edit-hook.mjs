#!/usr/bin/env node
// The Kahneman Loop's note after a code edit in Claude Code: a PostToolUse hook.
//
// After Edit, MultiEdit, Write or NotebookEdit changes a code file, Claude gets
// the same two blocks `savedChangeNotes({ checkNote: true })` returns in
// kahneman-loop.ts: the saved-change note (`verdict.changeSaved()`), then the
// check note (`CHECK_NOTE`). It goes in as `hookSpecificOutput.additionalContext`,
// which Claude Code adds beside the tool result.
//
// Once per turn: the saved-change note comes after every code edit, because
// that is what the library gives every saved change. The check note asks for a
// check "after your last change", and a hook can't know which edit is the last,
// so it comes with the FIRST code edit of each user prompt (`prompt_id`) and not
// again until the next prompt. If Claude Code sends no `prompt_id`, it is once
// per session (`session_id`). A doc or notes file gets nothing and does not use
// up the turn's check note.
//
// The two texts and the doc rule are copies of the library's, because this file
// has to run on any Node without compiling TypeScript. test/post-edit-hook.test.mjs
// fails when a copy drifts from kahneman-loop.ts.
//
// Register in .claude/settings.json (or ~/.claude/settings.json):
//   { "hooks": { "PostToolUse": [ { "matcher": "Edit|MultiEdit|Write|NotebookEdit",
//       "hooks": [ { "type": "command", "command": "node /path/to/kahneman-loop/claude-code/post-edit-hook.mjs" } ] } ] } }
//
// It reads only the tool name, the file path and the two ids from stdin, keeps
// no file path or text, and never runs anything. Bad input exits 0 and says nothing.

import { createHash } from 'node:crypto';
import { closeSync, openSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const CHANGE_SAVED = 'Change saved. This result does not verify the changed behavior.';
export const CHECK_NOTE = 'Check it once after your last change, before you say it works.';
export const isDocPath = path => /\.(md|mdx|markdown|rst|txt)$/i.test(path);
export const EDIT_TOOLS = ['Edit', 'MultiEdit', 'Write', 'NotebookEdit'];

/** The path a tool call changed: `file_path` for Edit, MultiEdit and Write, `notebook_path` as NotebookEdit's fallback. */
export function editedPath(input) {
  const i = input && input.tool_input;
  if (!EDIT_TOOLS.includes(input && input.tool_name) || !i || typeof i !== 'object') return '';
  const p = i.file_path || i.notebook_path;
  return typeof p === 'string' ? p : '';
}

/** True the first time it is asked for this turn (or session), false after. The marker is an empty file in the temp dir. */
export function firstThisTurn(input, dir = tmpdir()) {
  if (typeof input.session_id !== 'string' || !input.session_id) return false; // no session id: no check note, rather than one every time
  const turn = typeof input.prompt_id === 'string' && input.prompt_id ? `p:${input.prompt_id}` : 's';
  const name = `kahneman-loop-check-note-${createHash('sha256').update(`${input.session_id}|${turn}`).digest('hex').slice(0, 24)}`;
  try { closeSync(openSync(join(dir, name), 'wx')); return true; } catch { return false; }
}

/** The text to add after this tool call, or '' when there is none. */
export function noteFor(input, dir) {
  const path = editedPath(input);
  if (!path || isDocPath(path)) return '';
  return firstThisTurn(input, dir) ? `${CHANGE_SAVED}\n${CHECK_NOTE}` : CHANGE_SAVED;
}

function main() {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', d => { raw += d; });
  process.stdin.on('end', () => {
    try {
      const text = noteFor(JSON.parse(raw));
      if (text) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: text } }));
    } catch { /* malformed input: no note, exit 0 */ }
    process.exit(0);
  });
}

// Node's module URL is the real path; argv[1] may go through a symlink (a plugin root can).
const isMain = () => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } };
if (process.argv[1] && isMain()) main();
