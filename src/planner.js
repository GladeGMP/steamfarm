import { MAX_ACTIVE_GAMES } from './config.js';

export function planGames(account, cards, previous, rotate) {
  const fixed = new Set(account.idleAppIds);
  const excluded = new Set(account.excludeAppIds);
  const eligible = cards.filter(game => game.drops > 0 && !fixed.has(game.appId) && !excluded.has(game.appId))
    .map(game => game.appId);
  const stillActive = previous.filter(id => eligible.includes(id));
  const waiting = eligible.filter(id => !stillActive.includes(id));
  const queue = rotate ? [...waiting, ...stillActive] : [...stillActive, ...waiting];
  const farm = account.farmCards ? queue.slice(0, Math.min(account.farmBatchSize, MAX_ACTIVE_GAMES - fixed.size)) : [];
  return { farm, active: [...fixed, ...farm] };
}
