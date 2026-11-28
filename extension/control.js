// Remote control: takes commands from the Mac's dev server (server/control.mjs, fed by the
// MCP server in mcp/control.mjs) and carries them out in Chrome: bring a tab to the front,
// play or pause the video, search YouTube, open playlists and channels, scroll, start or
// stop /tv.
//
// Answers carry no page content: no tab titles or addresses of Teams, Outlook or WhatsApp,
// only what the command did (and titles of public YouTube videos; not those of Jan's own
// playlists). Loaded by background.js with importScripts, after lib/titles.js (matchTitles).

const CONTROL_NEXT = 'http://127.0.0.1:3700/__control/next';
const CONTROL_RESULT = 'http://127.0.0.1:3700/__control/result';
const CONTROL_HEADERS = { 'X-StrideCast-Control': '1' };

// Tabs by name: the address patterns that count as that tab, and what to open if none is.
const TABS = {
  youtube: { match: ['https://www.youtube.com/*'], open: 'https://www.youtube.com/' },
  music: { match: ['https://music.youtube.com/*'], open: 'https://music.youtube.com/' },
  tv: { match: ['http://127.0.0.1:3700/tv*'], open: 'http://127.0.0.1:3700/tv' },
  whatsapp: { match: ['https://web.whatsapp.com/*'], open: 'https://web.whatsapp.com/' },
  teams: { match: ['https://teams.microsoft.com/*', 'https://teams.cloud.microsoft/*'], open: 'https://teams.cloud.microsoft/' },
  outlook: {
    match: ['https://outlook.office.com/*', 'https://outlook.office365.com/*', 'https://outlook.cloud.microsoft/*', 'https://outlook.live.com/*'],
    open: 'https://outlook.office.com/mail/',
  },
  printer: { match: ['http://prusa-core-one.fritz.box/*', 'http://192.168.178.117/*'], open: 'http://prusa-core-one.fritz.box/' },
  prusa: { match: ['https://connect.prusa3d.com/*'], open: 'https://connect.prusa3d.com/' },
};

async function findTab(name) {
  const spec = TABS[name];
  if (!spec) throw new Error(`unknown tab "${name}"; known: ${Object.keys(TABS).join(', ')}`);
  const tabs = await chrome.tabs.query({ url: spec.match });
  // The one used last, if there are several.
  return tabs.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0] ?? null;
}

// focus: false finds the tab without bringing it to the front.
async function showTab(name, { open = true, focus = true } = {}) {
  let tab = await findTab(name);
  let opened = false;
  if (!tab) {
    if (!open) throw new Error(`no ${name} tab is open`);
    tab = await chrome.tabs.create({ url: TABS[name].open, active: true });
    opened = true;
  }
  if (!focus) return { tab, opened };
  await chrome.tabs.update(tab.id, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
  return { tab, opened };
}

// The tab a media command goes to: the named one (brought to the front unless focus is
// false), else the active tab of the focused window.
async function targetTab(name, { focus = true } = {}) {
  if (name) return (await showTab(name, { open: false, focus })).tab;
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab) throw new Error('no active tab');
  return tab;
}

async function run(tab, func, args = []) {
  const [result] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func, args });
  return result?.result;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Loads url in the tab and waits until the old page is gone (the tab starts loading), so the
// page functions don't act on it when the tab already shows that address.
async function navigate(tab, url) {
  const started = new Promise((resolve) => {
    const timer = setTimeout(done, 3000);
    function done() {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    }
    function listener(id, change) {
      if (id === tab.id && change.status === 'loading') done();
    }
    chrome.tabs.onUpdated.addListener(listener);
  });
  await chrome.tabs.update(tab.id, { url });
  await started;
}

// Runs func in the tab until it stops answering {wait: what} (the page is still loading),
// for up to timeoutMs. While the tab navigates, executeScript fails; that counts as waiting.
async function runUntil(tab, func, args = [], timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let result;
    try {
      result = await run(tab, func, args);
    } catch {
      result = { wait: 'the page to load' };
    }
    if (!result?.wait) {
      if (result?.error) throw new Error(result.error);
      return result;
    }
    if (Date.now() > deadline) throw new Error(`gave up waiting for ${result.wait}`);
    await sleep(400);
  }
}

// Runs in the page: acts on the biggest video (the main player, not previews).
function pageMedia(action, value) {
  const videos = [...document.querySelectorAll('video')].filter((v) => v.offsetWidth && v.offsetHeight);
  const video = videos.sort((a, b) => b.offsetWidth * b.offsetHeight - a.offsetWidth * a.offsetHeight)[0];
  if (!video) return { error: 'no video on this page' };
  const ytClick = (selector) => {
    const button = document.querySelector(selector);
    if (!button) return false;
    button.click();
    return true;
  };
  switch (action) {
    case 'play': video.play(); break;
    case 'pause': video.pause(); break;
    case 'toggle': if (video.paused) video.play(); else video.pause(); break;
    case 'forward': video.currentTime += value || 10; break;
    case 'back': video.currentTime = Math.max(0, video.currentTime - (value || 10)); break;
    case 'restart': video.currentTime = 0; break;
    case 'volume': video.volume = Math.max(0, Math.min(1, (value ?? 50) / 100)); video.muted = false; break;
    case 'mute': video.muted = true; break;
    case 'unmute': video.muted = false; break;
    case 'status': break; // only report position and duration
    case 'next': if (!ytClick('.ytp-next-button')) return { error: 'no next button on this page' }; break;
    default: return { error: `unknown action "${action}"` };
  }
  return {
    paused: video.paused,
    muted: video.muted,
    volume: Math.round(video.volume * 100),
    position: Math.round(video.currentTime),
    duration: Number.isFinite(video.duration) ? Math.round(video.duration) : null,
  };
}

// Runs in the YouTube page: opens the n-th video of the list on screen (search results, home).
function pageYoutubeOpen(n, row, column, titleSelector) {
  // One link per video card (thumbnail and title both link to it); YouTube changes its
  // markup often, so take any visible /watch link and group by card.
  const CARD = 'ytd-rich-item-renderer, ytd-video-renderer, ytd-compact-video-renderer, yt-lockup-view-model, ytd-playlist-video-renderer, ytd-playlist-panel-video-renderer';
  const seen = new Set();
  const links = [...document.querySelectorAll('a[href*="/watch?v="]')].filter((a) => {
    const card = a.closest(CARD);
    if (!a.offsetWidth || !card || seen.has(card)) return false;
    seen.add(card);
    return true;
  });
  let link;
  if (row != null || column != null) {
    // By position on the screen, as Jan sees it: rows and columns of the videos in view.
    const cards = links.map((a) => ({ a, r: a.closest(CARD).getBoundingClientRect() }))
      .filter(({ r }) => r.width && r.top < innerHeight - 60 && r.bottom > 60);
    const rows = [];
    for (const card of cards.sort((x, y) => x.r.top - y.r.top || x.r.left - y.r.left)) {
      const same = rows.find((cells) => Math.abs(cells[0].r.top - card.r.top) < 40);
      if (same) same.push(card); else rows.push([card]);
    }
    // 1-based, negative from the end (-1 = last), or "middle".
    const pick = (list, i) => (i === 'middle' ? list[Math.floor((list.length - 1) / 2)] : list.at(i == null ? 0 : i > 0 ? i - 1 : i));
    const cells = pick(rows, row);
    link = cells && pick(cells.sort((x, y) => x.r.left - y.r.left), column)?.a;
    if (!link) return { error: `no video at row ${row ?? 1}, column ${column ?? 1} (${rows.length} rows in view, ${rows.map((c) => c.length).join("/")} columns; ${links.length} videos, window ${innerHeight}px, ${location.pathname})` };
  } else {
    link = links[(n || 1) - 1];
    if (!link) return { error: `no video number ${n} on the page (found ${links.length})` };
  }
  const card = link.closest(CARD);
  const opened = n || `row ${row ?? 1}, column ${column ?? 1}`;
  // Titles of public videos only: an entry of Jan's own Watch Later or Liked list stays unnamed.
  const own = /[?&]list=(WL|LL)(&|$)/.test(link.href);
  const title = own ? undefined : (card.querySelector(titleSelector)?.textContent || link.getAttribute('title') || '').trim();
  link.click();
  return { opened, title };
}

// Jan's playlists on YouTube, by the name the tools use.
const PLAYLISTS = { watch_later: 'WL', liked: 'LL' };
// Playlist rows: next to the video on a watch page, and on a playlist page (Watch Later has
// the older rows, Liked videos the newer lockups).
const PLAYLIST_ROWS = [
  'ytd-playlist-panel-renderer#playlist ytd-playlist-panel-video-renderer',
  'ytd-playlist-video-renderer',
  'ytd-browse[page-subtype="playlist"] yt-lockup-view-model',
].join(', ');
const ROW_TITLE = '#video-title, .yt-lockup-metadata-view-model__title, h3';
// Shuffle buttons have no stable id; their label is "Shuffle" or, in German, "Playlist als
// Zufallsmix".
const SHUFFLE_LABEL = 'shuffle|zufall';
// Channel videos tab: one title link per video.
const CHANNEL_VIDEOS = 'a#video-title-link, yt-lockup-view-model a.yt-lockup-metadata-view-model__title';
const CHANNEL_SCROLLS = 15; // rounds of "load more" before giving up on a title
const CHANNEL_LOAD_MS = 3000; // how long to wait for more videos after scrolling down

// Runs in the YouTube page: on the playlist page of list, starts the n-th video (or, with
// shuffle and no n, the playlist's shuffle button).
function pagePlaylistStart(list, n, shuffle, shuffleLabel) {
  if (location.pathname !== '/playlist' || new URLSearchParams(location.search).get('list') !== list) return { wait: 'the playlist page' };
  if (shuffle && !n) {
    const label = new RegExp(shuffleLabel, 'i');
    const button = [...document.querySelectorAll('button')]
      .find((b) => b.offsetWidth && !b.closest('ytd-playlist-video-renderer, yt-lockup-view-model') && label.test(b.getAttribute('aria-label') ?? ''));
    if (button) {
      button.click();
      return { started: 'shuffle' };
    }
  }
  const ids = new Set();
  const links = [...document.querySelectorAll(`ytd-playlist-video-renderer a#video-title[href*="list=${list}"], yt-lockup-view-model a[href*="list=${list}"][href*="/watch"]`)]
    .filter((a) => {
      const id = new URL(a.href).searchParams.get('v');
      if (!a.offsetWidth || !id || ids.has(id)) return false; // the thumbnail and the title link to the same video
      ids.add(id);
      return true;
    });
  const index = (n || 1) - 1;
  if (!links[index]) {
    links.at(-1)?.scrollIntoView(); // loads more rows
    return { wait: `video number ${index + 1} of the playlist (${links.length} loaded)` };
  }
  links[index].click();
  return { started: index + 1 };
}

// Runs in the YouTube page: turns on shuffle in the playlist next to the video.
function pagePanelShuffle(list, shuffleLabel) {
  if (location.pathname !== '/watch' || new URLSearchParams(location.search).get('list') !== list) return { wait: 'the video page' };
  const label = new RegExp(shuffleLabel, 'i');
  const button = [...document.querySelectorAll('ytd-playlist-panel-renderer#playlist button')]
    .find((b) => b.offsetWidth && label.test(b.getAttribute('aria-label') ?? ''));
  if (!button) return { wait: 'the shuffle button' };
  if (button.getAttribute('aria-pressed') !== 'true') button.click();
  return { shuffle: true };
}

// Runs in the YouTube page: the video id and title of every playlist row. The titles stay in
// the extension, for matching; they never go into an answer.
function pagePlaylistRows(rowSelector, titleSelector) {
  return [...document.querySelectorAll(rowSelector)].filter((row) => row.offsetWidth).map((row) => {
    const link = row.querySelector('a[href*="/watch"]');
    return {
      id: link && new URL(link.href).searchParams.get('v'),
      title: (row.querySelector(titleSelector)?.textContent ?? '').trim(),
    };
  }).filter((row) => row.id);
}

// Runs in the YouTube page: removes the playlist row of video id through its menu, now or
// (afterEnd) once that video has ended and the next one has started.
async function pageRemove(id, afterEnd, rowSelector) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const playing = () => new URLSearchParams(location.search).get('v');
  // YouTube keeps pages it left in the document, hidden: the visible row first.
  const findRow = () => {
    const rows = [...document.querySelectorAll(rowSelector)]
      .filter((row) => [...row.querySelectorAll('a[href*="/watch"]')].some((a) => new URL(a.href).searchParams.get('v') === id));
    return rows.find((row) => row.offsetWidth);
  };
  // The remove entry: "Aus Playlist entfernen", "Aus „Später ansehen" entfernen", "Remove from …".
  const REMOVE = /^(aus .+ entfernen|remove from .+)$/i;

  async function removeRow() {
    const row = findRow();
    if (!row) return { error: 'that video is not in the playlist on this page' };
    const menu = row.querySelector('ytd-menu-renderer button, .yt-lockup-metadata-view-model__menu-button button, button[aria-label="Aktionsmenü"], button[aria-label="Action menu"]');
    if (!menu) return { error: 'the playlist row has no menu' };
    menu.click();
    for (let i = 0; i < 20; i++) {
      await sleep(100);
      const item = [...document.querySelectorAll('ytd-menu-service-item-renderer, tp-yt-paper-item, yt-list-item-view-model')]
        .find((el) => el.offsetWidth && REMOVE.test(el.textContent.trim().replace(/\s+/g, ' ')));
      if (item) {
        item.click();
        return { removed: 1 };
      }
    }
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); // close the menu
    return { error: 'the row menu has no remove entry (not a playlist of Jan\'s?)' };
  }

  if (!afterEnd) return removeRow();
  if (playing() !== id || !findRow()) return { error: 'the playing video is not in a playlist on this page' };
  const videos = [...document.querySelectorAll('video')].filter((v) => v.offsetWidth && v.offsetHeight);
  const video = videos.sort((a, b) => b.offsetWidth * b.offsetHeight - a.offsetWidth * a.offsetHeight)[0];
  if (!video) return { error: 'no video on this page' };
  if (window.strideCastRemoveAfterEnd === id) return { removeAfterEnd: true }; // already waiting
  window.strideCastRemoveAfterEnd = id;
  // YouTube keeps the same video element for the next video: once only, and only if this
  // video is the one that ended (Jan may have skipped ahead).
  video.addEventListener('ended', async () => {
    window.strideCastRemoveAfterEnd = null;
    if (playing() !== id) return;
    // The playlist goes on by itself; press next only if it doesn't.
    for (let i = 0; i < 25 && playing() === id; i++) await sleep(200);
    if (playing() === id) {
      document.querySelector('.ytp-next-button')?.click();
      await sleep(1500);
    }
    await removeRow();
  }, { once: true });
  return { removeAfterEnd: true };
}

// Runs in the YouTube page: the titles of the videos on the channel's videos tab at path,
// once there are more than shown (the number seen before the last "load more").
function pageChannelTitles(path, linkSelector, shown) {
  if (decodeURIComponent(location.pathname) !== decodeURIComponent(path)) return { wait: 'the channel page' };
  const titles = [...document.querySelectorAll(linkSelector)].filter((a) => a.offsetWidth).map((a) => (a.getAttribute('title') || a.textContent || '').trim());
  if (titles.length <= shown) return { wait: 'more of the channel\'s videos' };
  return { titles };
}

// Runs in the YouTube page: opens the video at index on the channel's videos tab.
function pageChannelOpen(index, linkSelector) {
  const link = [...document.querySelectorAll(linkSelector)].filter((a) => a.offsetWidth)[index];
  if (!link) return { error: 'the video is gone from the page' };
  link.click();
  return { title: (link.getAttribute('title') || link.textContent || '').trim() };
}

// Runs in the page: scrolls by pages screens (negative: up), the page or, where the page
// itself doesn't scroll (mail, chats), the scrolling box in the middle of the screen.
function pageScroll(pages) {
  const OVERLAP = 0.1; // keep a tenth of the last screen in view, like Page Down
  const scrolls = (el) => el.scrollHeight > el.clientHeight && /auto|scroll|overlay/.test(getComputedStyle(el).overflowY);
  let box = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
  while (box && !scrolls(box)) box = box.parentElement;
  box ??= document.scrollingElement ?? document.documentElement;
  const before = box.scrollTop;
  box.scrollBy({ top: pages * box.clientHeight * (1 - OVERLAP), behavior: 'instant' });
  return {
    moved: box.scrollTop !== before,
    atTop: box.scrollTop <= 0,
    atBottom: box.scrollTop + box.clientHeight >= box.scrollHeight - 1,
  };
}

// Runs in /tv: presses one of its buttons.
function pageTv(action) {
  const ids = { start: 'go', stop: 'stop', camera: 'camera', values: 'hideBar' };
  const button = document.getElementById(ids[action]);
  if (!button) return { error: `unknown action "${action}"` };
  button.click();
  return { done: action, cameraShown: !document.getElementById('cam')?.hidden, running: document.getElementById('start')?.hidden ?? null };
}

// Runs in the page: the names of the sound outputs. Chrome shows them only on sites that may
// use the microphone (youtube.com and music.youtube.com, once allowed in the overlay panel).
async function pageOutputs() {
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter((d) => d.kind === 'audiooutput' && d.deviceId !== 'default' && d.label).map((d) => d.label);
}

const DEFAULT_OUTPUT = /^(default|standard|mac|system)$/i;

const commands = {
  async list_tabs() {
    const open = {};
    for (const name of Object.keys(TABS)) {
      const tabs = await chrome.tabs.query({ url: TABS[name].match });
      if (tabs.length) open[name] = tabs.length;
    }
    return { open, closed: Object.keys(TABS).filter((name) => !open[name]) };
  },
  async show_tab({ tab }) {
    const { opened } = await showTab(tab);
    return { shown: tab, opened };
  },
  // focus: false (not in the MCP tool) leaves the named tab in the background, for the
  // distance skip.
  async media({ action, value, tab, focus }) {
    if (action === 'fullscreen') {
      const target = await targetTab(tab);
      const win = await chrome.windows.get(target.windowId);
      const state = win.state === 'fullscreen' ? 'normal' : 'fullscreen';
      await chrome.windows.update(target.windowId, { state });
      return { window: state };
    }
    const result = await run(await targetTab(tab, { focus: focus !== false }), pageMedia, [action, value ?? null]);
    if (result?.error) throw new Error(result.error);
    return result;
  },
  async youtube_search({ query }) {
    if (!query) throw new Error('no search words');
    const { tab } = await showTab('youtube');
    await chrome.tabs.update(tab.id, { url: `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}` });
    return { searched: query };
  },
  async youtube_open({ n, row, column }) {
    const { tab } = await showTab('youtube', { open: false });
    const result = await run(tab, pageYoutubeOpen, [n ?? null, row ?? null, column ?? null, ROW_TITLE]);
    if (result?.error) throw new Error(result.error);
    return result;
  },
  async youtube_playlist({ list, n, shuffle = false }) {
    const id = PLAYLISTS[list];
    if (!id) throw new Error(`unknown playlist "${list}"; known: ${Object.keys(PLAYLISTS).join(', ')}`);
    const { tab } = await showTab('youtube');
    await navigate(tab, `https://www.youtube.com/playlist?list=${id}`);
    const { started } = await runUntil(tab, pagePlaylistStart, [id, n ?? null, shuffle, SHUFFLE_LABEL]);
    if (shuffle && started !== 'shuffle') await runUntil(tab, pagePanelShuffle, [id, SHUFFLE_LABEL]);
    return { list, started, shuffle };
  },
  async playlist_remove({ title, after_end: afterEnd }) {
    const { tab } = await showTab('youtube', { open: false });
    let id;
    if (title) {
      if (afterEnd) throw new Error('after_end works for the playing video only, not with a title');
      const rows = await run(tab, pagePlaylistRows, [PLAYLIST_ROWS, ROW_TITLE]);
      if (!rows.length) throw new Error('no playlist on the YouTube page');
      // A video can show twice (the playlist page YouTube keeps hidden): count videos, not rows.
      const found = [...new Set(matchTitles(rows.map((row) => row.title), title).map((i) => rows[i].id))];
      if (found.length !== 1) throw new Error(found.length ? `${found.length} videos match; say more of the title` : 'no video in the playlist matches');
      [id] = found;
    } else {
      id = await run(tab, () => new URLSearchParams(location.search).get('v'));
      if (!id) throw new Error('no video is playing in the YouTube tab');
    }
    const result = await run(tab, pageRemove, [id, Boolean(afterEnd), PLAYLIST_ROWS]);
    if (result?.error) throw new Error(result.error);
    return result;
  },
  async youtube_channel({ title, n }) {
    const { tab } = await showTab('youtube', { open: false });
    const owner = await run(tab, () => (location.pathname === '/watch'
      ? document.querySelector('ytd-watch-metadata #owner a[href^="/@"], ytd-watch-metadata #owner a[href^="/channel/"]')?.getAttribute('href') ?? null
      : null));
    if (!owner || !/^\/(@[^/?#]+|channel\/[\w-]+)$/.test(owner)) throw new Error('no channel found: is a video open in the YouTube tab?');
    const path = `${owner}/videos`;
    await navigate(tab, `https://www.youtube.com${path}`);
    let { titles } = await runUntil(tab, pageChannelTitles, [path, CHANNEL_VIDEOS, 0]);
    if (!title && !n) return { channel: 'videos' };
    for (let round = 0; ; round++) {
      const index = n ? (titles.length >= n ? n - 1 : -1) : (matchTitles(titles, title)[0] ?? -1);
      if (index >= 0) {
        const opened = await run(tab, pageChannelOpen, [index, CHANNEL_VIDEOS]);
        if (opened?.error) throw new Error(opened.error);
        return { opened: index + 1, title: opened.title };
      }
      const notFound = n ? `the channel shows only ${titles.length} videos` : `no video of the channel matches (${titles.length} searched)`;
      if (round >= CHANNEL_SCROLLS) throw new Error(notFound);
      await run(tab, () => window.scrollTo(0, document.documentElement.scrollHeight)); // loads more
      try {
        ({ titles } = await runUntil(tab, pageChannelTitles, [path, CHANNEL_VIDEOS, titles.length], CHANNEL_LOAD_MS));
      } catch {
        throw new Error(notFound); // nothing more loaded: the end of the channel
      }
    }
  },
  async scroll({ direction, pages, tab }) {
    if (direction !== 'down' && direction !== 'up') throw new Error(`unknown direction "${direction}"`);
    const count = pages ?? 1;
    const result = await run(await targetTab(tab), pageScroll, [direction === 'up' ? -count : count]);
    return { scrolled: direction, pages: count, ...result };
  },
  async tv({ action }) {
    const { tab, opened } = await showTab('tv');
    if (opened) await sleep(1500);
    const result = await run(tab, pageTv, [action]);
    if (result?.error) throw new Error(result.error);
    return result;
  },
  // Saves the output's name; the overlay (content.js) routes the videos of every tab to it.
  async audio_output({ device }) {
    const wanted = String(device ?? '').trim();
    if (!wanted) throw new Error('no device named');
    const tabs = await chrome.tabs.query({ url: [...TABS.youtube.match, ...TABS.music.match] });
    if (!tabs.length) throw new Error('no YouTube or YouTube Music tab is open');
    let output = '';
    if (!DEFAULT_OUTPUT.test(wanted)) {
      const labels = [...new Set((await Promise.all(tabs.map((tab) => run(tab, pageOutputs).catch(() => [])))).flat())];
      if (!labels.length) throw new Error('Chrome shows no output names yet: pick "Choose output…" once in the overlay panel on YouTube');
      const found = matchTitles(labels, wanted);
      if (!found.length) throw new Error(`no output matches "${wanted}"; known: ${labels.join(', ')}`);
      output = labels[found[0]];
    }
    await chrome.storage.local.set({ output });
    return { output: output || 'default', tabs: tabs.length };
  },
  async overlay({ mode }) {
    const tab = await targetTab();
    await chrome.tabs.sendMessage(tab.id, { type: 'mode', mode });
    return { overlay: mode };
  },
};

// Long-polls the dev server for commands while it runs; quiet and slow when it doesn't.
let polling = false;
async function pollControl() {
  if (polling) return;
  polling = true;
  try {
    for (;;) {
      const res = await fetch(CONTROL_NEXT, { headers: CONTROL_HEADERS, cache: 'no-store', signal: AbortSignal.timeout(30000) });
      if (res.status === 204) continue;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const { id, command, args } = await res.json();
      let answer;
      try {
        if (!commands[command]) throw new Error(`unknown command "${command}"`);
        answer = { ok: true, result: await commands[command](args ?? {}) };
      } catch (error) {
        answer = { ok: false, error: String(error?.message ?? error) };
      }
      await fetch(CONTROL_RESULT, {
        method: 'POST',
        headers: { ...CONTROL_HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, ...answer }),
      });
    }
  } catch {
    // dev server not running; the alarm and the overlays' polls start it again
  } finally {
    polling = false;
  }
}
