import { readFile } from 'node:fs/promises';

export const MAX_ACTIVE_GAMES = 32; // Application limit, not a promise of Steam accounting.

function integer(value, min, max, label) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${label} must be an integer from ${min} to ${max}.`);
  }
  return value;
}

function ids(value, label) {
  if (!Array.isArray(value) || value.length > 10000) throw new Error(`${label} must be an array of at most 10000 AppIDs.`);
  return [...new Set(value.map(id => integer(id, 1, 0xffffffff, label)))];
}

function boolean(value, fallback, label) {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') throw new Error(`${label} must be true or false.`);
  return value;
}

function keys(object, allowed, label) {
  if (!object || typeof object !== 'object' || Array.isArray(object)) throw new Error(`${label} must be an object.`);
  for (const key of Object.keys(object)) {
    if (!allowed.includes(key)) throw new Error(`${label} contains an unsupported field. Use accounts.example.json; never put passwords in config.`);
  }
}

export function validateConfig(input) {
  keys(input, ['pollMinutes', 'rotationMinutes', 'accounts'], 'Config');
  if (!Array.isArray(input.accounts) || input.accounts.length < 1 || input.accounts.length > 100) {
    throw new Error('Configure between 1 and 100 accounts.');
  }
  const names = new Set();
  const logins = new Set();
  const accounts = input.accounts.map((account, index) => {
    const label = `Account ${index + 1}`;
    keys(account, ['name', 'accountName', 'enabled', 'farmCards', 'idleAppIds', 'farmBatchSize', 'excludeAppIds', 'invisible', 'achievements'], label);
    for (const field of ['name', 'accountName']) {
      if (typeof account[field] !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(account[field])) {
        throw new Error(`${label}.${field} must contain 1-64 letters, digits, underscores or hyphens.`);
      }
    }
    const login = account.accountName.toLowerCase();
    if (names.has(account.name.toLowerCase()) || logins.has(login)) throw new Error('Account names and Steam logins must be unique.');
    names.add(account.name.toLowerCase());
    logins.add(login);
    const idleAppIds = ids(account.idleAppIds ?? [], `${label}.idleAppIds`);
    const farmCards = boolean(account.farmCards, true, `${label}.farmCards`);
    if (idleAppIds.length > MAX_ACTIVE_GAMES || (farmCards && idleAppIds.length === MAX_ACTIVE_GAMES)) {
      throw new Error(`${label}: at most ${MAX_ACTIVE_GAMES} idle games; leave a free slot for card farming.`);
    }
    const excludeAppIds = ids(account.excludeAppIds ?? [], `${label}.excludeAppIds`);
    if (idleAppIds.some(id => excludeAppIds.includes(id))) throw new Error(`${label}: an excluded game is also in the idle list.`);
    if (!farmCards && idleAppIds.length === 0) throw new Error(`${label}: enable farming or choose idle games.`);
    const achievementInput = account.achievements ?? {};
    keys(achievementInput, ['enabled', 'minMinutes', 'maxMinutes', 'dailyLimit'], `${label}.achievements`);
    const achievements = {
      enabled: boolean(achievementInput.enabled, true, `${label}.achievements.enabled`),
      minMinutes: integer(achievementInput.minMinutes ?? 30, 1, 10080, `${label}.achievements.minMinutes`),
      maxMinutes: integer(achievementInput.maxMinutes ?? 120, 1, 10080, `${label}.achievements.maxMinutes`),
      dailyLimit: integer(achievementInput.dailyLimit ?? 10, 1, 100, `${label}.achievements.dailyLimit`)
    };
    if (achievements.minMinutes > achievements.maxMinutes) throw new Error(`${label}: achievement minimum interval exceeds maximum.`);
    return {
      ...account, idleAppIds, excludeAppIds, farmCards,
      achievements,
      enabled: boolean(account.enabled, true, `${label}.enabled`),
      invisible: boolean(account.invisible, true, `${label}.invisible`),
      farmBatchSize: integer(account.farmBatchSize ?? 1, 1, MAX_ACTIVE_GAMES, `${label}.farmBatchSize`)
    };
  });
  return {
    pollMinutes: integer(input.pollMinutes ?? 5, 1, 60, 'pollMinutes'),
    rotationMinutes: integer(input.rotationMinutes ?? 30, 5, 1440, 'rotationMinutes'),
    accounts
  };
}

export async function readConfig(path) {
  return validateConfig(JSON.parse(await readFile(path, 'utf8')));
}
