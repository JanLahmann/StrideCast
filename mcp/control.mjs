#!/usr/bin/env node
// StrideCast remote control as an MCP server (stdio), for Claude Code and for a local model in
// LM Studio. Each tool goes to the dev server (server/control.mjs, `npm run dev` or
// `npm run dev:pi` must run), which hands it to the Chrome extension.
//
// Control only: the answers say what happened, never what a page shows (no mail, chat or
// tab titles). Reading content is a separate server, for a local model only.
//
// No dependencies: MCP over stdio is JSON-RPC 2.0, one message per line.

import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const BASE = process.env.STRIDECAST_DEV ?? 'http://127.0.0.1:3700';
const TABS = ['youtube', 'music', 'tv', 'whatsapp', 'teams', 'outlook', 'printer', 'prusa'];

// Tools that run on the Mac (here or in the dev server), not in the extension.
export const SERVER_TOOLS = new Set(['live', 'tv_plug', 'distance_skip', 'mail']);

export const tools = [
  {
    name: 'show_tab',
    description: 'Bring a Chrome tab to the front (opens it if none is open). youtube, music (YouTube Music), tv (Fire TV through the capture card with live values), whatsapp, teams, outlook, printer (PrusaLink on the Core One), prusa (Prusa Connect).',
    inputSchema: { type: 'object', properties: { tab: { type: 'string', enum: TABS } }, required: ['tab'] },
  },
  {
    name: 'list_tabs',
    description: 'Which of the known tabs are open in Chrome: open (name → number of tabs) and closed (names only).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'media',
    description: 'Control the video in the front tab, or in the named tab: play, pause, toggle, forward/back (value = seconds, default 10), restart, volume (value = 0-100), mute, unmute, next (next YouTube video), status (position and duration only), fullscreen (toggles the Chrome window full screen).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['play', 'pause', 'toggle', 'forward', 'back', 'restart', 'volume', 'mute', 'unmute', 'next', 'status', 'fullscreen'] },
        value: { type: 'number' },
        tab: { type: 'string', enum: TABS },
      },
      required: ['action'],
    },
  },
  {
    name: 'youtube_search',
    description: 'Search YouTube in the YouTube tab and show the results.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
  {
    name: 'youtube_open',
    description: 'Open a video on the YouTube page (search results, home or a playlist): the n-th in the list, counting from 1, or the one at a position on the screen as Jan sees it: row and column of the videos in view, counting from 1, -1 for the last, or "middle".',
    inputSchema: {
      type: 'object',
      properties: {
        n: { type: 'integer', minimum: 1 },
        row: { oneOf: [{ type: 'integer' }, { type: 'string', enum: ['middle'] }] },
        column: { oneOf: [{ type: 'integer' }, { type: 'string', enum: ['middle'] }] },
      },
    },
  },
  {
    name: 'youtube_playlist',
    description: 'Open a YouTube playlist of Jan\'s and start a video: watch_later or liked; n = the n-th entry, counting from 1 (default 1); shuffle = play in random order (without n: a random start). The answer names no titles.',
    inputSchema: {
      type: 'object',
      properties: {
        list: { type: 'string', enum: ['watch_later', 'liked'] },
        n: { type: 'integer', minimum: 1 },
        shuffle: { type: 'boolean' },
      },
      required: ['list'],
    },
  },
  {
    name: 'playlist_remove',
    description: 'Remove one video from the playlist in the YouTube tab (the playlist page or the playlist next to the video): the playing video, or the one whose title contains the words in title. after_end = remove the playing video only once it has ended, after the next one started (best effort: nothing happens if Jan skips it or leaves the page first). Removes only when called; answers only how many were removed.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        after_end: { type: 'boolean' },
      },
    },
  },
  {
    name: 'youtube_channel',
    description: 'Open the channel of the video playing in the YouTube tab, on its videos tab; with title or n, also open a video there: the newest whose title contains the words or numbers in title (e.g. "Partymix 74"), or the n-th from the newest. Loads more videos until it finds one.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        n: { type: 'integer', minimum: 1 },
      },
    },
  },
  {
    name: 'scroll',
    description: 'Scroll the front tab (or the named tab) down or up by a number of screen pages (default 1).',
    inputSchema: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['down', 'up'] },
        pages: { type: 'number', minimum: 0 },
        tab: { type: 'string', enum: TABS },
      },
      required: ['direction'],
    },
  },
  {
    name: 'tv_plug',
    description: 'Switch the TV\'s power plug on or off, or ask whether it is on (status). Answers {on}. Switches nothing else.',
    inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['on', 'off', 'status'] } }, required: ['action'] },
  },
  {
    name: 'distance_skip',
    description: 'Next YouTube video at every full step of cross-trainer distance: on (step in km, default 0.5; from = no skip before this distance in km, default 0), off, or status (on, step, from, nextAt in km, skips so far).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['on', 'off', 'status'] },
        step: { type: 'number', minimum: 0.01 },
        from: { type: 'number', minimum: 0 },
      },
      required: ['action'],
    },
  },
  {
    name: 'mail',
    description: 'Apple Mail on the Mac, the selected mail in the message list: down (next mail), up (previous mail), trash (move it to the Trash; the next mail is selected), move (to the folder named in folder, of the same account), status. Answers only what happened, never a sender or subject.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['up', 'down', 'trash', 'move', 'status'] },
        folder: { type: 'string' },
      },
      required: ['action'],
    },
  },
  {
    name: 'audio_output',
    description: 'The sound output for YouTube and YouTube Music in all their open tabs: a part of the device name, e.g. "AirPods", "SyncMaster" (the TV over HDMI), "Jabra", or "default" for the Mac\'s default output. Remembered for later tabs.',
    inputSchema: { type: 'object', properties: { device: { type: 'string' } }, required: ['device'] },
  },
  {
    name: 'tv',
    description: 'StrideCast TV page (Fire TV through the capture card): start, stop, camera (cycles off → printer → rig), values (show or hide the live values).',
    inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['start', 'stop', 'camera', 'values'] } }, required: ['action'] },
  },
  {
    name: 'overlay',
    description: 'The StrideCast overlay in the front tab: bar, panel (with a 10-minute chart) or hidden.',
    inputSchema: { type: 'object', properties: { mode: { type: 'string', enum: ['bar', 'panel', 'hidden'] } }, required: ['mode'] },
  },
  {
    name: 'live',
    description: 'The current cross-trainer values: power (W), rpm, speed (km/h), heart rate (bpm), distance (km), energy (kJ), elapsed time (s).',
    inputSchema: { type: 'object', properties: {} },
  },
];

// Runs one tool through the dev server at base: {ok, result} or {ok: false, error}.
export async function callTool(name, args, fetchImpl = fetch, base = BASE) {
  if (name === 'live') {
    const res = await fetchImpl(`${base}/api/now`, { signal: AbortSignal.timeout(3000) });
    return { ok: true, result: await res.json() };
  }
  if (!tools.some((t) => t.name === name)) return { ok: false, error: `unknown tool "${name}"` };
  const res = await fetchImpl(`${base}/api/control`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-StrideCast-Control': '1' },
    body: JSON.stringify({ command: name, args }),
    signal: AbortSignal.timeout(90000), // longer than the relay waits for the slowest command (server/control.mjs)
  });
  return res.json();
}

// Answers one JSON-RPC message; null for notifications.
export async function handle(message, fetchImpl = fetch) {
  const { id, method, params } = message;
  const reply = (result) => ({ jsonrpc: '2.0', id, result });
  switch (method) {
    case 'initialize':
      return reply({
        protocolVersion: params?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'stridecast-control', version: '0.1.0' },
      });
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools });
    case 'tools/call': {
      let answer;
      try {
        answer = await callTool(params?.name, params?.arguments ?? {}, fetchImpl);
      } catch (error) {
        answer = { ok: false, error: `StrideCast dev server not reachable at ${BASE} (npm run dev:pi): ${error.message}` };
      }
      const text = answer.ok ? JSON.stringify(answer.result) : `Error: ${answer.error}`;
      return reply({ content: [{ type: 'text', text }], isError: !answer.ok });
    }
    default:
      if (id === undefined) return null; // a notification, e.g. notifications/initialized
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } };
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const lines = createInterface({ input: process.stdin });
  lines.on('line', async (line) => {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } })}\n`);
      return;
    }
    const answer = await handle(message);
    if (answer) process.stdout.write(`${JSON.stringify(answer)}\n`);
  });
}
