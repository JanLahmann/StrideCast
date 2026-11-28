// Apple Mail by voice: the next or previous mail, move the selected one to the Trash or to a
// folder, and what is selected now (mail.applescript, through osascript on this Mac).
//
// Privacy: the control answer (the MCP tool, Claude's side) says only what happened, never
// a sender or subject. Those go only into the sentence for the local voice path
// (server/assistant.mjs → the listener or the extension on this Mac), e.g.
// "Gelöscht. Jetzt: o2, Online-Rechnung."

import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tools } from '../mcp/control.mjs';

const SCRIPT = fileURLToPath(new URL('./mail.applescript', import.meta.url));
const MAIL_ACTIONS = tools.find((t) => t.name === 'mail').inputSchema.properties.action.enum;

function osascript(args) {
  return new Promise((resolve, reject) => {
    execFile('osascript', [SCRIPT, ...args], { timeout: 15000 }, (error, stdout) => {
      if (error) reject(new Error(`Mail did not answer (${error.killed ? 'timeout' : 'osascript failed'}; allowed under Privacy & Security > Automation and Accessibility?)`));
      else resolve(stdout.replace(/\n$/, ''));
    });
  });
}

// The script's answer: its lines after "ok", or an error.
function lines(text) {
  const [first, ...rest] = text.split('\n');
  if (first !== 'ok') throw new Error(first.replace(/^error: /, '') || 'no answer from Mail');
  return rest;
}

// The folder Jan named, among the mailbox names of the account: the exact name, else the
// only one that matches ignoring case. Stricter than matchTitles (extension/lib/titles.js) on
// purpose: a mail moved to the wrong folder is hard to find again.
export function matchFolder(names, wanted) {
  const name = String(wanted ?? '').trim();
  if (!name) throw new Error('no folder named');
  const exact = names.filter((n) => n === name);
  const found = exact.length ? exact : names.filter((n) => n.toLowerCase() === name.toLowerCase());
  if (found.length === 1) return found[0];
  throw new Error(found.length ? `${found.length} folders are named "${name}"` : `no folder "${name}" in this mail's account`);
}

// The sentence for the voice reply, from what the script answered after the action.
export function mailSpeech(action, folder, [count = '0', sender = '', subject = ''] = []) {
  const did = { trash: 'Gelöscht.', move: `Nach ${folder} verschoben.` }[action];
  const what = [sender, subject].map((s) => s.trim()).filter(Boolean).join(', ').replace(/[.!?]+$/, '');
  const now = Number(count) > 0 ? `Jetzt: ${what || 'eine Mail ohne Betreff'}.` : 'Keine Mail ausgewählt.';
  return did ? `${did} ${now}` : now;
}

// One command at a time: they press keys in Mail.
let queue = Promise.resolve();

// args: {action, folder}. Resolves with {result} for the control answer (no content) and
// {say} for the local voice reply.
export function mail({ action, folder } = {}, run = osascript) {
  if (!MAIL_ACTIONS.includes(action)) return Promise.reject(new Error(`unknown mail action "${action}"; known: ${MAIL_ACTIONS.join(', ')}`));
  const job = queue.then(async () => {
    let target;
    if (action === 'move') target = matchFolder(lines(await run(['folders'])), folder);
    const now = lines(await run(target ? ['move', target] : [action]));
    return {
      result: { mail: action, ...(target && { folder: target }), selected: Number(now[0] ?? 0) },
      say: mailSpeech(action, target, now),
    };
  });
  queue = job.catch(() => {});
  return job;
}
