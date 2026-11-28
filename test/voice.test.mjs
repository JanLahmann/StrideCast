import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claudeText, sendToClaude } from '../listener/claude.mjs';
import { speech, wakeCommand, wakeWords } from '../listener/wake.mjs';
import { mail, mailSpeech, matchFolder } from '../server/mail.mjs';
import { SYSTEM, ask } from '../server/assistant.mjs';
import { tools } from '../mcp/control.mjs';

test('wake word: the rest of the utterance is the command', () => {
  assert.deepEqual(wakeCommand('Stride nächste Mail'), { wake: true, command: 'nächste Mail' });
  assert.deepEqual(wakeCommand('Hey Stride, lösch die Mail'), { wake: true, command: 'lösch die Mail' });
  assert.deepEqual(wakeCommand('stride'), { wake: true, command: '' });
});

test('wake word: near misses of the recognizer count', () => {
  for (const heard of ['Streit Pause', 'Strайд Pause', 'Straight Pause', 'Strude Pause', 'Stryde Pause']) {
    assert.deepEqual(wakeCommand(heard), { wake: true, command: 'Pause' }, heard);
  }
});

test('wake word: other speech is ignored', () => {
  for (const heard of ['Pause', 'Ich habe Streitigkeiten', 'Der Strand ist schön', 'Hey', '', 'Nach dem Stride Pause']) {
    assert.equal(wakeCommand(heard).wake, false, heard);
  }
});

test('wake word: configurable', () => {
  const words = wakeWords('Elyx', []);
  assert.deepEqual(wakeCommand('Elyx Musik auf die AirPods', words), { wake: true, command: 'Musik auf die AirPods' });
  assert.equal(wakeCommand('Stride Pause', words).wake, false);
});

test('speech: commands are confirmed, sentences spoken as they are', () => {
  assert.equal(speech({ ok: true, reply: '✓ media: pause' }), 'Okay.');
  assert.equal(speech({ ok: true, reply: 'Du trittst 142 W.' }), 'Du trittst 142 W.');
  assert.equal(speech({ ok: true, reply: '✓ mail: trash', say: 'Gelöscht. Jetzt: o2, Online-Rechnung.' }), 'Gelöscht. Jetzt: o2, Online-Rechnung.');
  assert.equal(speech({ ok: false, reply: '✗ tv: start: the extension is not connected', error: 'the extension is not connected' }), 'Das hat nicht geklappt. the extension is not connected');
  assert.equal(speech({ ok: false, reply: 'Der StrideCast-Server läuft nicht.' }), 'Das hat nicht geklappt. Der StrideCast-Server läuft nicht.');
  assert.equal(speech({ ok: true, reply: '?', actions: [] }), 'Das habe ich nicht verstanden.');
});

test('mail folders: exact name, else the only one ignoring case', () => {
  const names = ['INBOX', 'Old', 'Archiv', 'archiv-2025', 'Rechnungen', 'rechnungen'];
  assert.equal(matchFolder(names, 'Old'), 'Old');
  assert.equal(matchFolder(names, 'old'), 'Old');
  assert.equal(matchFolder(names, ' archiv '), 'Archiv');
  assert.equal(matchFolder(names, 'Rechnungen'), 'Rechnungen');
  assert.throws(() => matchFolder(names, 'RECHNUNGEN'), /2 folders are named/);
  assert.throws(() => matchFolder(names, 'Spam'), /no folder "Spam"/);
  assert.throws(() => matchFolder(['Old', 'Old'], 'Old'), /2 folders are named/);
  assert.throws(() => matchFolder(names, ''), /no folder named/);
});

test('mail reply: what happened and which mail is selected now', () => {
  assert.equal(mailSpeech('trash', undefined, ['1', 'o2', 'Online-Rechnung']), 'Gelöscht. Jetzt: o2, Online-Rechnung.');
  assert.equal(mailSpeech('move', 'Old', ['1', 'Jabra', 'Your order.']), 'Nach Old verschoben. Jetzt: Jabra, Your order.');
  assert.equal(mailSpeech('down', undefined, ['1', 'Anna', '']), 'Jetzt: Anna.');
  assert.equal(mailSpeech('up', undefined, ['1', '', '']), 'Jetzt: eine Mail ohne Betreff.');
  assert.equal(mailSpeech('status', undefined, ['0']), 'Keine Mail ausgewählt.');
});

// A fake osascript: records the calls, answers from a table.
function fakeMail(answers) {
  const calls = [];
  return { calls, run: async (args) => { calls.push(args); return answers[args[0]]; } };
}

test('mail: the control answer has no sender or subject; the sentence has', async () => {
  const { calls, run } = fakeMail({ trash: 'ok\n1\no2\nOnline-Rechnung' });
  const answer = await mail({ action: 'trash' }, run);
  assert.deepEqual(calls, [['trash']]);
  assert.deepEqual(answer.result, { mail: 'trash', selected: 1 });
  assert.doesNotMatch(JSON.stringify(answer.result), /o2|Rechnung/);
  assert.equal(answer.say, 'Gelöscht. Jetzt: o2, Online-Rechnung.');
});

test('mail: move finds the folder first, then moves to its exact name', async () => {
  const { calls, run } = fakeMail({ folders: 'ok\nINBOX\nOld\nSent', move: 'ok\n1\nAnna\nHallo' });
  const answer = await mail({ action: 'move', folder: 'old' }, run);
  assert.deepEqual(calls, [['folders'], ['move', 'Old']]);
  assert.deepEqual(answer.result, { mail: 'move', folder: 'Old', selected: 1 });
});

test('mail: errors of the script and unknown folders stop before anything moves', async () => {
  const none = fakeMail({ folders: 'error: no mail is selected' });
  await assert.rejects(mail({ action: 'move', folder: 'Old' }, none.run), /no mail is selected/);
  const missing = fakeMail({ folders: 'ok\nINBOX' });
  await assert.rejects(mail({ action: 'move', folder: 'Old' }, missing.run), /no folder "Old"/);
  assert.deepEqual(missing.calls, [['folders']]);
  await assert.rejects(mail({ action: 'delete' }, missing.run), /unknown mail action/);
});

const call = (name, args = {}) => ({ id: `call-${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const model = (...answers) => ({ requests: [], chatImpl(body) { this.requests.push(body); return answers.shift(); } });

test('assistant: the mail sentence goes into say only, without a second round', async () => {
  const fake = model({ role: 'assistant', tool_calls: [call('mail', { action: 'status' })] });
  const answer = await ask('Welche Mail ist das?', {
    chatImpl: (body) => fake.chatImpl(body),
    runTool: async () => ({ ok: true, result: { mail: 'status', selected: 1 }, say: 'Jetzt: o2, Online-Rechnung.' }),
  });
  assert.equal(fake.requests.length, 1);
  assert.equal(answer.reply, '✓ mail: status');
  assert.equal(answer.say, 'Jetzt: o2, Online-Rechnung.');
});

test('assistant: spoken phrases map to the mail and audio tools', async () => {
  // What the model is told, and the tools it can pick.
  for (const phrase of ['lösch die Mail', 'nach Old', 'nächste', 'eins hoch', 'Musik auf die AirPods', 'Ton auf den Fernseher']) {
    assert.ok(SYSTEM.includes(phrase), `the prompt names "${phrase}"`);
  }
  assert.ok(tools.some((t) => t.name === 'mail') && tools.some((t) => t.name === 'audio_output'));

  const fake = model({ role: 'assistant', tool_calls: [call('mail', { action: 'move', folder: 'Old' }), call('audio_output', { device: 'AirPods' })] });
  const ran = [];
  const answer = await ask('nach Old und Musik auf die AirPods', {
    chatImpl: (body) => fake.chatImpl(body),
    runTool: async (name, args) => {
      ran.push([name, args]);
      return name === 'mail'
        ? { ok: true, result: { mail: 'move', folder: 'Old', selected: 1 }, say: 'Nach Old verschoben. Jetzt: Anna, Hallo.' }
        : { ok: true, result: { output: 'AirPods Pro', tabs: 1 } };
    },
  });
  assert.deepEqual(ran, [['mail', { action: 'move', folder: 'Old' }], ['audio_output', { device: 'AirPods' }]]);
  assert.equal(answer.reply, '✓ mail: move, Old · ✓ audio_output: AirPods');
  assert.equal(speech(answer), 'Nach Old verschoben. Jetzt: Anna, Hallo.');
});

test('claude: "Claude: …" and near misses carry a prompt; other commands none', () => {
  assert.equal(claudeText('Claude: mach die Tests grün'), 'mach die Tests grün');
  assert.equal(claudeText('Klaus, schau dir PR 30 an'), 'schau dir PR 30 an');
  assert.equal(claudeText('claud fix the build'), 'fix the build');
  assert.equal(claudeText('Claude'), '');
  assert.equal(claudeText('lösch die Mail'), null);
  assert.equal(claudeText('Musik auf die AirPods'), null);
});

// A fake for ps, lsof and osascript.
function fakeExec(answers) {
  const calls = [];
  return { calls, exec: async (file, args) => { calls.push([file, args]); return answers[file]; } };
}

test('claude: the session is the claude process on the terminal, its folder the window', async () => {
  const { calls, exec } = fakeExec({ ps: '  501 /bin/zsh\n  612 claude\n  700 /opt/homebrew/bin/uv\n', lsof: 'p612\nfcwd\nn/Users/majl/GitHub/StrideCast\n', osascript: 'ok\n' });
  assert.deepEqual(await sendToClaude('mach weiter', { tty: '/dev/ttys030' }, exec), { folder: 'StrideCast', terminal: 'claude', dry: false });
  assert.deepEqual(calls[0], ['ps', ['-t', 'ttys030', '-o', 'pid=,comm=']]);
  assert.deepEqual(calls[1][1].slice(0, 3), ['-a', '-p', '612']);
  assert.deepEqual(calls[2][1].slice(1), ['mach weiter', 'StrideCast', 'claude']);
});

test('claude: dry run, explicit window, and the errors', async () => {
  const dry = fakeExec({ osascript: 'ok' });
  await sendToClaude('x', { window: 'StrideCast', dry: true }, dry.exec);
  assert.deepEqual(dry.calls[0][1].slice(1), ['x', 'StrideCast', 'claude', 'dry']);
  await assert.rejects(sendToClaude('', { window: 'StrideCast' }, dry.exec), /no text/);
  await assert.rejects(sendToClaude('x', {}, dry.exec), /no Claude session set/);
  await assert.rejects(sendToClaude('x', { tty: 'ttys030 x' }, dry.exec), /not a terminal/);
  await assert.rejects(sendToClaude('x', { tty: 'ttys030' }, fakeExec({ ps: '501 /bin/zsh\n' }).exec), /no claude running/);
  await assert.rejects(sendToClaude('x', { window: 'W' }, fakeExec({ osascript: 'error: 0 VS Code windows for W' }).exec), /0 VS Code windows/);
});

test('claude: only the listener can type into the terminal (no server or extension route)', async () => {
  const { readFile, readdir } = await import('node:fs/promises');
  for (const dir of ['server', 'extension', 'mcp']) {
    for (const file of await readdir(new URL(`../${dir}/`, import.meta.url), { recursive: true })) {
      if (!/\.m?js$/.test(file)) continue;
      const source = await readFile(new URL(`../${dir}/${file}`, import.meta.url), 'utf8');
      assert.doesNotMatch(source, /claude\.(mjs|applescript)|sendToClaude/, `${dir}/${file}`);
    }
  }
});
