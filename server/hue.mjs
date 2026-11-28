// The TV's power plug, a smart plug paired with the Hue bridge, switched over the bridge's
// local REST API (v1). The config is Jan's local file ~/.config/hue/hue.json (bridge_ip,
// api_key, plugs {device: plug name}); only the plug named plugs["elyx-tv"] is ever
// switched, found by its exact name. The API key and the bridge address stay in this
// module: never in an answer, an error message or the log.

import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const HUE_CONFIG = join(homedir(), '.config', 'hue', 'hue.json');
export const TV_DEVICE = 'elyx-tv';
const TIMEOUT_MS = 5000;

export async function readHueConfig(file = HUE_CONFIG) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    throw new Error(`no Hue config at ${file}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    // Not the parser's message: it quotes the file, key included.
    throw new Error(`${file} is not valid JSON`);
  }
}

// action: on, off or status. Resolves with {on: true | false}.
export async function tvPlug(action, { fetchImpl = fetch, config } = {}) {
  if (!['on', 'off', 'status'].includes(action)) throw new Error(`unknown action "${action}"`);
  const { bridge_ip: bridge, api_key: key, plugs } = config ?? await readHueConfig();
  const name = plugs?.[TV_DEVICE];
  if (typeof name !== 'string' || !name) throw new Error(`no plug for "${TV_DEVICE}" in the Hue config (plugs)`);
  if (typeof bridge !== 'string' || !/^[A-Za-z0-9.-]+(:\d+)?$/.test(bridge)) throw new Error('bridge_ip in the Hue config is not a host name or address');
  if (typeof key !== 'string' || !/^[A-Za-z0-9-]+$/.test(key)) throw new Error('api_key in the Hue config is missing or malformed');

  const lights = `http://${bridge}/api/${key}/lights`;
  async function request(url, options = {}) {
    let res;
    try {
      res = await fetchImpl(url, { ...options, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new Error('the Hue bridge is not reachable');
    }
    if (!res.ok) throw new Error(`Hue bridge: HTTP ${res.status}`);
    const body = await res.json();
    // The bridge answers errors with HTTP 200 and [{error: {description}}].
    const error = [body].flat().find((entry) => entry?.error)?.error;
    if (error) throw new Error(`Hue bridge: ${String(error.description ?? 'error').replaceAll(key, '…')}`);
    return body;
  }

  const all = await request(lights);
  const ids = Object.keys(all).filter((id) => all[id]?.name === name);
  if (ids.length !== 1) throw new Error(ids.length ? `${ids.length} Hue devices are named "${name}"` : `no Hue device named "${name}"`);
  const [id] = ids;
  if (action === 'status') return { on: Boolean(all[id].state?.on) };
  const on = action === 'on';
  await request(`${lights}/${id}/state`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ on }),
  });
  return { on };
}
