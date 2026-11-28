// "Stride, Claude: <text>": the listener types <text> into Jan's Claude Code session as his
// own prompt (claude.applescript). Only the wake-word listener does this: there is no HTTP
// endpoint for it, so no web page, extension or model can put text into the terminal.
//
// The session: the `claude` process on a terminal (--claude-tty, e.g. ttys030). Its working
// folder names the VS Code window (--claude-window overrides it), and the VS Code terminal
// is found by its name (--claude-terminal, default "claude").

import { execFile } from 'node:child_process';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeWord } from './wake.mjs';

const SCRIPT = fileURLToPath(new URL('./claude.applescript', import.meta.url));

// What the recognizer makes of "Claude" (German and English).
const CLAUDE_WORDS = new Set(['claude', 'claud', 'klaud', 'klaude', 'claudes', 'klaus', 'claus', 'klaut', 'clod', 'clawed', 'cloud', 'clowd']);

// The prompt in a command such as "Claude: mach die Tests grün", or null when the command
// isn't for Claude. An empty prompt is "" (nothing to send).
export function claudeText(command) {
  const [first = '', ...rest] = String(command ?? '').trim().split(/\s+/);
  if (!CLAUDE_WORDS.has(normalizeWord(first))) return null;
  return rest.join(' ').replace(/^[\s,.:;!?-]+/, '').trim();
}

// stdout, also of a command that exits with warnings (lsof does on network volumes).
const run = (file, args) => new Promise((resolve, reject) => {
  execFile(file, args, { timeout: 15000 }, (error, stdout) => (error && !stdout ? reject(error) : resolve(stdout)));
});

// The working folder's name of the claude process on the terminal tty.
export async function sessionFolder(tty, exec = run) {
  const name = String(tty).replace(/^\/dev\//, '');
  if (!/^ttys\d+$/.test(name)) throw new Error(`"${tty}" is not a terminal like ttys030`);
  const ps = await exec('ps', ['-t', name, '-o', 'pid=,comm=']).catch(() => '');
  const pids = ps.split('\n').map((line) => line.trim().split(/\s+/)).filter(([, comm]) => comm && basename(comm) === 'claude').map(([pid]) => pid);
  if (pids.length !== 1) throw new Error(pids.length ? `${pids.length} claude processes on ${name}` : `no claude running on ${name}`);
  const lsof = await exec('lsof', ['-a', '-p', pids[0], '-d', 'cwd', '-Fn']).catch(() => '');
  const cwd = lsof.split('\n').find((line) => line.startsWith('n'))?.slice(1);
  if (!cwd) throw new Error(`cannot find the folder of claude on ${name}`);
  return basename(cwd);
}

// Sends the prompt. options: {tty, window, terminal = 'claude', dry}. Resolves when typed.
export async function sendToClaude(prompt, { tty, window, terminal = 'claude', dry = false } = {}, exec = run) {
  if (!prompt) throw new Error('no text for Claude');
  if (!window && !tty) throw new Error('no Claude session set (--claude-tty or --claude-window)');
  const folder = window || await sessionFolder(tty, exec);
  const answer = String(await exec('osascript', [SCRIPT, prompt, folder, terminal, ...(dry ? ['dry'] : [])])).trim();
  if (answer !== 'ok') throw new Error(answer.replace(/^error: /, '') || 'no answer from VS Code');
  return { folder, terminal, dry };
}
