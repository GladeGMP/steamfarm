import { parse } from 'parse5';
import { setTimeout as delay } from 'node:timers/promises';

// HTML selectors verified against upstream CardsFarmer.cs on 2026-12-28.
// Source: https://github.com/JustArchiNET/ArchiSteamFarm/blob/main/ArchiSteamFarm/Steam/Cards/CardsFarmer.cs
// Steam HTML is unversioned. Unknown layouts fail the scan, never mean zero drops.
export const BADGE_LAYOUT = Object.freeze({
  rowClass: 'badge_row', dialogClass: 'card_drop_info_dialog',
  progressClass: 'progress_info_bold', pageClass: 'pagelink', maxPages: 500,
  maxBytes: 8 * 1024 * 1024
});

export class SessionExpired extends Error {}

function attr(node, name) {
  return node.attrs?.find(attribute => attribute.name === name)?.value;
}

function hasClass(node, name) {
  return (attr(node, 'class') ?? '').split(/\s+/).includes(name);
}

function descendants(root) {
  const result = [];
  const pending = [root];
  while (pending.length) {
    const node = pending.pop();
    result.push(node);
    if (result.length > 200000) throw new Error('Badge page has too many HTML nodes.');
    const children = node.childNodes ?? [];
    for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]);
  }
  return result;
}

function text(node) {
  return node ? descendants(node).filter(child => child.nodeName === '#text').map(child => child.value).join('').trim() : '';
}

export function parseBadges(html) {
  const nodes = descendants(parse(html));
  if (nodes.some(node => (node.tagName === 'input' && attr(node, 'name') === 'password') || attr(node, 'id') === 'login_form')) {
    throw new SessionExpired('Steam Community login expired.');
  }
  const rows = nodes.filter(node => hasClass(node, BADGE_LAYOUT.rowClass));
  if (!rows.length) throw new Error('Badge layout not recognized (or account has no badges). Automatic farming unavailable.');
  let pages = 1;
  for (const node of nodes.filter(node => node.tagName === 'a' && hasClass(node, BADGE_LAYOUT.pageClass))) {
    const href = attr(node, 'href');
    const raw = href ? new URL(href, 'https://steamcommunity.com').searchParams.get('p') : null;
    const number = Number(raw ?? text(node));
    if (!Number.isInteger(number) || number < 1 || number > BADGE_LAYOUT.maxPages) throw new Error('Invalid badge pagination.');
    pages = Math.max(pages, number);
  }
  const games = new Map();
  for (const node of rows) {
    const children = descendants(node);
    const dialog = children.find(child => hasClass(child, BADGE_LAYOUT.dialogClass) && attr(child, 'id'));
    const link = children.filter(child => child.tagName === 'a').map(child => attr(child, 'href')).find(href => href?.includes('/gamecards/'));
    if (!dialog && !link) continue; // Steam level/event badges have no games.
    const match = attr(dialog ?? {}, 'id')?.match(/^card_drop_info_dialog_(\d+)(?:_|$)/)
      ?? link?.match(/\/gamecards\/(\d+)(?:[/?#]|$)/);
    const appId = Number(match?.[1]);
    if (!Number.isInteger(appId) || appId < 1 || appId > 0xffffffff) throw new Error('Invalid badge AppID.');
    const progress = text(children.find(child => hasClass(child, BADGE_LAYOUT.progressClass)));
    const remaining = progress.match(/^(\d+) card drops? remaining\b/i);
    let drops;
    if (remaining) drops = Number(remaining[1]);
    else if (/^No card drops remaining\b/i.test(progress)) drops = 0;
    else throw new Error(`Unknown card-drop text for AppID ${appId}.`);
    if (!Number.isSafeInteger(drops) || drops > 10000) throw new Error(`Invalid drop count for AppID ${appId}.`);
    if (drops > 0) games.set(appId, { appId, drops });
  }
  return { pages, games: [...games.values()] };
}

async function boundedText(response) {
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > BADGE_LAYOUT.maxBytes) throw new Error('Badge page exceeded the size limit.');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function fetchBadges(steamId, cookies, signal, request = fetch) {
  if (!/^\d{17}$/.test(steamId)) throw new Error('Invalid SteamID for badge request.');
  const games = new Map();
  let pages = 1;
  for (let page = 1; page <= pages; page++) {
    if (page > 1) await delay(1200, undefined, { signal });
    const response = await request(`https://steamcommunity.com/profiles/${steamId}/badges/?l=english&p=${page}`, {
      headers: { Cookie: cookies.join('; '), 'Accept-Language': 'en-US,en;q=0.9' },
      redirect: 'manual', signal: AbortSignal.any([signal, AbortSignal.timeout(30000)])
    });
    if (response.status === 401 || response.status === 403 || (response.status >= 300 && response.status < 400)) {
      await response.body?.cancel();
      throw new SessionExpired('Steam Community session requires renewal.');
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Steam Community returned HTTP ${response.status}.`);
    }
    const parsed = parseBadges(await boundedText(response));
    pages = Math.max(pages, parsed.pages);
    for (const game of parsed.games) games.set(game.appId, game);
  }
  return [...games.values()];
}
