#!/usr/bin/env node
// Hands-free voice mode on the Mac: listens all the time (listener/listen.swift, Apple's
// on-device speech recognition), and when an utterance starts with the wake word ("Stride …")
// it sends the rest to the dev server's voice commands (POST /api/ask, server/assistant.mjs)
// and speaks the answer with `say`. While it speaks, it doesn't listen.
//
//   npm run listen -- [--mic AirPods|"Jabra"|default] [--wake Stride] [--locale de-DE] [--voice Anna]
//   npm run listen -- --claude-tty ttys030 [--claude-terminal claude] [--claude-dry-run]
//   npm run listen -- --list-mics
//   npm run listen:stop
//
// The microphone is the AirPods by default (the first input whose name contains "AirPods");
// --mic default takes the system default input. When the microphone goes away (Bluetooth,
// the case), the listener waits and picks it up again when it is back.
//
// Starts only when Jan starts it (never at login). Ctrl+C or listen:stop ends it.

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { askDev } from '../server/assistant.mjs';
import { claudeText, sendToClaude } from './claude.mjs';
import { WAKE_ALIASES, speech, wakeCommand, wakeWords } from './wake.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const SOURCE = join(here, 'listen.swift');
const PLIST = join(here, 'Info.plist');
const BINARY = join(here, '.build', 'stridecast-listen');
const PID_FILE = join(tmpdir(), 'stridecast-listen.pid');
const FOLLOW_UP_MS = 6000; // after a bare "Stride", the next utterance is the command
const ECHO_GAP_MS = 400; // after speaking, before listening again

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    mic: { type: 'string', default: process.env.STRIDECAST_MIC ?? 'AirPods' },
    wake: { type: 'string', default: process.env.STRIDECAST_WAKE ?? 'Stride' },
    locale: { type: 'string', default: process.env.STRIDECAST_LOCALE ?? 'de-DE' },
    voice: { type: 'string', default: process.env.STRIDECAST_VOICE_NAME ?? 'Anna' },
    'list-mics': { type: 'boolean' },
    // The Claude Code session for "Stride, Claude: …" (claude.mjs).
    'claude-tty': { type: 'string', default: process.env.STRIDECAST_CLAUDE_TTY },
    'claude-window': { type: 'string', default: process.env.STRIDECAST_CLAUDE_WINDOW },
    'claude-terminal': { type: 'string', default: process.env.STRIDECAST_CLAUDE_TERMINAL ?? 'claude' },
    'claude-dry-run': { type: 'boolean' },
  },
});

// The pid of a running listener, or 0: the pid file's process, if it still is this script
// (not another process that got the same pid after a crash).
function runningPid() {
  try {
    const pid = Number(readFileSync(PID_FILE, 'utf8'));
    const command = spawnSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' }).stdout;
    return pid && command.includes('listener/listen.mjs') ? pid : 0;
  } catch {
    return 0;
  }
}

function stopRunning() {
  const pid = runningPid();
  if (pid) {
    process.kill(pid, 'SIGTERM');
    console.log('listener stopped');
  } else console.log('the listener is not running');
  rmSync(PID_FILE, { force: true });
}

// Compiles the Swift tool when it is missing or older than its source.
// The identity to sign with: STRIDECAST_SIGN_IDENTITY, else the first "Apple Development"
// certificate in the keychain, else ad hoc ("-"). macOS keeps the microphone and speech
// permissions for a certificate-signed tool across rebuilds; an ad-hoc one asks again after
// each rebuild.
function signingIdentity() {
  if (process.env.STRIDECAST_SIGN_IDENTITY) return process.env.STRIDECAST_SIGN_IDENTITY;
  const list = spawnSync('security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' }).stdout ?? '';
  return list.match(/"(Apple Development: [^"]+)"/)?.[1] ?? '-';
}

// Compiles and signs the Swift tool when its sources changed since the last build (by
// content, not time: a checkout or pull alone doesn't rebuild it).
function build() {
  const stamp = join(here, '.build', 'sources.sha256');
  const hash = createHash('sha256').update(readFileSync(SOURCE)).update(readFileSync(PLIST)).digest('hex');
  let built = '';
  try { built = readFileSync(stamp, 'utf8'); } catch {}
  if (built === hash && existsSync(BINARY)) return;
  console.log('building the listener (swiftc)…');
  const result = spawnSync('swiftc', ['-O', '-swift-version', '5', '-o', BINARY, SOURCE,
    '-Xlinker', '-sectcreate', '-Xlinker', '__TEXT', '-Xlinker', '__info_plist', '-Xlinker', PLIST], { stdio: 'inherit' });
  if (result.status !== 0) {
    console.error('swiftc failed (are the Xcode command line tools installed? xcode-select --install)');
    process.exit(1);
  }
  const identity = signingIdentity();
  const signed = spawnSync('codesign', ['--force', '-s', identity, '-i', 'org.stridecast.listen', BINARY], { stdio: 'inherit' });
  if (signed.status !== 0) {
    console.error('codesign failed');
    process.exit(1);
  }
  if (identity === '-') console.log('note: signed ad hoc; macOS asks for the microphone and speech recognition again after each rebuild');
  writeFileSync(stamp, hash);
}

if (positionals[0] === 'stop') {
  stopRunning();
  process.exit(0);
}

mkdirSync(join(here, '.build'), { recursive: true });
build();
if (options['list-mics']) {
  spawnSync(BINARY, ['--list-mics'], { stdio: 'inherit' });
  process.exit(0);
}

// One listener only: two would both carry out every command (two mails in the Trash).
if (runningPid()) {
  console.error('the listener is already running (npm run listen:stop ends it)');
  process.exit(1);
}

const words = wakeWords(options.wake, [...WAKE_ALIASES, ...(process.env.STRIDECAST_WAKE_ALIASES ?? '').split(',')]);
const args = ['--locale', options.locale, ...(options.mic && options.mic !== 'default' ? ['--mic', options.mic] : [])];
const recognizer = spawn(BINARY, args, { stdio: ['pipe', 'pipe', 'inherit'] });
writeFileSync(PID_FILE, String(process.pid));

const claude = { tty: options['claude-tty'], window: options['claude-window'], terminal: options['claude-terminal'], dry: options['claude-dry-run'] };
let armedUntil = 0; // a bare wake word: the next utterance is the command
let busy = false;

function say(text) {
  recognizer.stdin.write('pause\n');
  return new Promise((resolve) => {
    spawn('say', ['-v', options.voice, text], { stdio: 'ignore' }).on('close', () => {
      setTimeout(() => {
        recognizer.stdin.write('resume\n');
        resolve();
      }, ECHO_GAP_MS);
    });
  });
}

async function ask(text) {
  try {
    return await askDev(text);
  } catch (error) {
    if (error.name === 'TimeoutError') return { ok: false, reply: 'Das dauert zu lange.' };
    if (error.cause?.code === 'ECONNREFUSED') return { ok: false, reply: 'Der StrideCast-Server läuft nicht.' };
    return { ok: false, reply: `Der StrideCast-Server: ${error.message}` };
  }
}

// "Claude: …": typed into Jan's Claude Code session as his own prompt (claude.mjs).
async function toClaude(prompt) {
  try {
    const { dry } = await sendToClaude(prompt, claude);
    return dry ? 'Probelauf: Claude gefunden, nichts geschickt.' : 'An Claude geschickt.';
  } catch (error) {
    return `Claude nicht erreicht. ${error.message}`;
  }
}

async function heard(text) {
  const found = wakeCommand(text, words);
  const armed = Date.now() < armedUntil;
  if (busy || !(found.wake || armed)) return;
  const command = found.wake ? found.command : text;
  armedUntil = 0;
  if (!command) {
    armedUntil = Date.now() + FOLLOW_UP_MS;
    spawn('afplay', ['/System/Library/Sounds/Tink.aiff'], { stdio: 'ignore' });
    return;
  }
  busy = true;
  console.log(`> ${command}`);
  const prompt = claudeText(command);
  let sentence;
  if (prompt === null) {
    const answer = await ask(command);
    sentence = speech(answer);
    // Not the sentence when it names a mail: this terminal may be a Claude session.
    console.log(`< ${answer.say ? answer.reply : sentence}`);
  } else {
    sentence = await toClaude(prompt);
    console.log(`< ${sentence}`);
  }
  await say(sentence);
  busy = false;
}

createInterface({ input: recognizer.stdout }).on('line', (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.ready) {
    console.log(`listening on "${message.ready}" for "${options.wake} …" (${options.locale}); Ctrl+C or npm run listen:stop ends it`);
  } else if (message.waiting) console.log(`waiting for the microphone: ${message.waiting}`);
  else if (message.error) console.error(`listener: ${message.error}`);
  else if (message.debug) console.error(`debug: ${message.debug}`); // STRIDECAST_LISTEN_DEBUG=1
  else if (message.text) heard(message.text);
});

// Ctrl+C or listen:stop: ends the recognizer, whose exit ends this.
const quit = () => recognizer.kill();
recognizer.on('exit', (code) => {
  rmSync(PID_FILE, { force: true });
  process.exit(code ?? 0);
});
process.on('SIGINT', quit);
process.on('SIGTERM', quit);
process.on('SIGHUP', quit); // the terminal window closed
