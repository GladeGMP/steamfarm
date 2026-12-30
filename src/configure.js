import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';
import { readConfig, validateConfig } from './config.js';
import { prompt } from './prompt.js';
import { SessionVault, atomicWrite } from './vault.js';
import { authorize } from './auth.js';
import { running } from './control.js';

const path = resolve(process.argv[2] ?? 'accounts.json');
const root = dirname(path);
const vault = new SessionVault(join(root, '.sessions'));

async function ask(label, old = '') {
  const reply = await prompt(`${label}${old !== '' ? ` [${old}]` : ''}: `);
  return reply || String(old);
}

async function edit(previous = {}) {
  const name = await ask('Local account label', previous.name ?? 'main');
  const accountName = await ask('Steam login name', previous.accountName ?? '');
  const enabled = (await ask('Enable account? y/n', previous.enabled === false ? 'n' : 'y')).toLowerCase() === 'y';
  const farmCards = (await ask('Automatically farm cards? y/n', previous.farmCards === false ? 'n' : 'y')).toLowerCase() === 'y';
  const raw = await ask('Idle AppIDs, comma-separated; use - to clear', previous.idleAppIds?.join(',') || '-');
  const idleAppIds = raw === '-' ? [] : raw.split(',').map(value => Number(value.trim()));
  const farmBatchSize = Number(await ask('Simultaneous automatic card games', previous.farmBatchSize ?? 1));
  const excluded = await ask('Excluded AppIDs, comma-separated; use - to clear', previous.excludeAppIds?.join(',') || '-');
  const excludeAppIds = excluded === '-' ? [] : excluded.split(',').map(value => Number(value.trim()));
  const invisible = (await ask('Invisible Steam presence? y/n', previous.invisible === false ? 'n' : 'y')).toLowerCase() === 'y';
  const achievementEnabled = (await ask('Automatically unlock random achievements? y/n', previous.achievements?.enabled === false ? 'n' : 'y')).toLowerCase() === 'y';
  const achievements = { enabled: achievementEnabled, minMinutes: previous.achievements?.minMinutes ?? 30, maxMinutes: previous.achievements?.maxMinutes ?? 120, dailyLimit: previous.achievements?.dailyLimit ?? 10 };
  if (achievementEnabled) {
    achievements.minMinutes = Number(await ask('Minimum achievement interval, minutes', achievements.minMinutes));
    achievements.maxMinutes = Number(await ask('Maximum achievement interval, minutes', achievements.maxMinutes));
    achievements.dailyLimit = Number(await ask('Maximum achievement attempts per UTC day', achievements.dailyLimit));
  }
  return { ...previous, name, accountName, enabled, farmCards, idleAppIds, farmBatchSize, invisible, excludeAppIds, achievements };
}

async function save(config) {
  const checked = validateConfig(config);
  try { await copyFile(path, `${path}.bak`); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  await atomicWrite(path, JSON.stringify(checked, null, 2) + '\n');
  return checked;
}

async function main() {
  if (process.platform !== 'win32') throw new Error('Background saved sessions currently require Windows.');
  if (await running(path)) throw new Error('Stop the background worker with stop.cmd before configuring accounts.');
  await mkdir(join(root, '.runtime'), { recursive: true });
  await writeFile(join(root, '.runtime', 'node-path.txt'), process.execPath, 'utf8');
  let config;
  try { config = await readConfig(path); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    config = await save({ pollMinutes: 5, rotationMinutes: 30, accounts: [await edit()] });
  }
  console.log('SteamFarm configuration. Settings save separately from starting the background worker.');
  for (;;) {
    console.log('\n' + config.accounts.map((account, index) => `${index + 1}. ${account.name} (${account.enabled ? 'enabled' : 'disabled'}) — idle: ${account.idleAppIds.join(', ') || 'none'}, cards: ${account.farmCards}, achievements: ${account.achievements.enabled}`).join('\n'));
    const action = (await prompt('[L] Sign in/save password + session  [F] Forget password  [E] Edit  [A] Add  [R] Remove  [G] Timing  [Q] Finish: ')).toLowerCase();
    if (action === 'q') break;
    try {
      if (action === 'l') {
        for (const account of config.accounts.filter(item => item.enabled)) {
          if ((await ask(`Sign in and save ${account.name}? y/n`, 'y')).toLowerCase() === 'y') {
            try { await authorize(account, vault); } catch (error) { console.error(`[${account.name}] ${error.message}`); }
          }
        }
      } else if (action === 'f') {
        const index = Number(await prompt('Account number: ')) - 1;
        if (!Number.isInteger(index) || !config.accounts[index]) throw new Error('Choose a listed account number.');
        await vault.removePassword(config.accounts[index].accountName);
        console.log('Saved password removed. Existing session retained. Signing in with L saves the password again.');
      } else if (action === 'g') {
        const pollMinutes = Number(await ask('Badge scan interval, minutes', config.pollMinutes));
        const rotationMinutes = Number(await ask('Card rotation interval, minutes', config.rotationMinutes));
        config = await save({ ...config, pollMinutes, rotationMinutes });
      } else if (action === 'a') {
        config = await save({ ...config, accounts: [...config.accounts, await edit({ name: `account${config.accounts.length + 1}` })] });
      } else if (action === 'e' || action === 'r') {
        const index = Number(await prompt('Account number: ')) - 1;
        if (!Number.isInteger(index) || !config.accounts[index]) throw new Error('Choose a listed account number.');
        const accounts = [...config.accounts];
        if (action === 'e') accounts[index] = await edit(accounts[index]);
        else accounts.splice(index, 1);
        const removed = config.accounts[index];
        config = await save({ ...config, accounts });
        if (action === 'r' || accounts[index]?.accountName !== removed.accountName) await vault.remove(removed.accountName);
      } else console.log('Choose L, F, E, A, R, G or Q.');
    } catch (error) { console.error(error.message); }
  }
  console.log('Configuration saved. Double-click start.vbs for silent background operation. Use status.cmd or stop.cmd to manage it.');
}

process.on('SIGINT', () => process.exit(130));
main().catch(error => { console.error(error.message); process.exitCode = 1; });
