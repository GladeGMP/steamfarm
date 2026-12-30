import { resolve, dirname, join } from 'node:path';
import SteamUser from 'steam-user';
import { readConfig } from './config.js';
import { FarmBot } from './bot.js';
import { SessionVault } from './vault.js';
import { makeClient, logOn, loginSaved } from './auth.js';
import { serve, running } from './control.js';
import { AchievementBackend } from './achievement-backend.js';
import { AchievementScheduler } from './achievement-scheduler.js';
import { requestGuardCode } from './guard.js';
import { setTimeout as delay } from 'node:timers/promises';

const bots = [];
const saves = new Set();
let server;
let stopping = false;
let phase = 'starting';

async function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  phase = 'stopping';
  console.log('Stopping all accounts.');
  for (const bot of bots) {
    try { bot.stop(); } catch { console.error(`[${bot.account.name}] Connection already closed.`); }
  }
  server?.close();
  const deadline = setTimeout(() => process.exit(code), 5000);
  await Promise.allSettled([...saves, ...bots.map(bot => bot.achievementWork).filter(Boolean)]);
  clearTimeout(deadline);
  setTimeout(() => process.exit(code), 1500);
}

process.on('SIGINT', () => { void shutdown(); });
process.on('SIGTERM', () => { void shutdown(); });

async function main() {
  const args = process.argv.slice(2);
  let path = resolve('accounts.json');
  let check = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--config' && args[i + 1]) path = resolve(args[++i]);
    else if (args[i] === '--check') check = true;
    else if (args[i] === '--help') {
      console.log('Configure: node src/configure.js\nBackground start/stop/status: node src/launch.js start|stop|status\nForeground worker: node src/cli.js\nValidation: node src/cli.js --check\nWorker accepts --config <path>. A temporary Steam Guard window opens only when Steam requests a code.');
      return;
    } else throw new Error('Unknown argument. Use --help.');
  }
  const config = await readConfig(path);
  const enabled = config.accounts.filter(account => account.enabled);
  if (!enabled.length) throw new Error('No enabled accounts. Run configure.cmd.');
  if (check) { console.log(`Configuration valid: ${enabled.length} enabled account(s). No Steam connection made.`); return; }
  if (await running(resolve(dirname(path), '../steamfarm-test/accounts.json'))) throw new Error('Test steamfarm is running. Stop it before starting the main copy.');
  const vault = new SessionVault(join(dirname(path), '.sessions'));
  server = await serve(path, () => ({ pid: process.pid, phase, accounts: bots.map(bot => ({
    name: bot.account.name, online: bot.online, paused: bot.blocked, stopped: bot.stopped, awaitingGuard: Boolean(bot.awaitingGuard), active: bot.active,
    achievements: bot.achievementScheduler?.status ?? { enabled: false }
  })) }), () => { void shutdown(); });
  console.log(`${new Date().toISOString()} Headless worker started.`);
  for (const account of enabled) {
    if (stopping) break;
    const log = message => console.log(`[${new Date().toISOString()}] [${account.name}] ${message}`);
    const slot = bots.length;
    let writing = Promise.resolve();
    function createBot() {
      const client = makeClient();
      const bot = new FarmBot(account, config, client, { log });
      if (account.achievements?.enabled) {
        const allowed = () => bot.online && !bot.stopped && !bot.blocked && !stopping;
        const backend = new AchievementBackend(client, { allowedAppIds: account.idleAppIds, allowed });
        bot.achievementScheduler = new AchievementScheduler({ account, backend,
          path: join(dirname(path), '.runtime', `achievements-${account.name}.json`),
          active: () => bot.active, allowed, log });
      }
      bot.authController = new AbortController();
      let guardAttempts = 0;
      bots[slot] = bot;
      client.on('refreshToken', token => {
        writing = writing.then(() => vault.save(account.accountName, token)).catch(() => {
          log('Could not save renewed session; configure again before the next start.');
        });
        const pending = writing;
        saves.add(pending);
        void pending.finally(() => saves.delete(pending));
      });
      client.on('steamGuard', async (domain, callback, wrong) => {
        if (stopping || bot.stopped || bot.awaitingGuard) return;
        bot.awaitingGuard = true;
        try {
          if (++guardAttempts > 3) throw new Error('Steam Guard attempts exhausted.');
          if (wrong) {
            log('Guard code rejected; waiting 30 seconds for a fresh code.');
            await delay(30000, undefined, { signal: bot.authController.signal });
          }
          log('Steam Guard requested; opening the temporary code window.');
          const code = await requestGuardCode(account.name, domain ? 'email' : 'mobile', { signal: bot.authController.signal });
          bot.awaitingGuard = false;
          if (!stopping && !bot.stopped) callback(code);
        } catch {
          if (!stopping && !bot.stopped) {
            log('Steam Guard cancelled, timed out, or unavailable. Restart this account to try again.');
            client.emit('error', new Error('Steam Guard incomplete.'));
          }
        } finally { bot.awaitingGuard = false; }
      });
      client.on('error', () => {
        bot.stop();
        if (bots.every(item => item.stopped)) phase = 'needs-configuration';
      });
      client.on('loggedOn', () => {
        if (!bot.stopped) client.setPersona(account.invisible ? SteamUser.EPersonaState.Invisible : SteamUser.EPersonaState.Online);
      });
      return bot;
    }
    let bot = createBot();
    let attempts = 0;
    try {
      await loginSaved(account, vault, async details => {
        if (stopping) throw new Error('Stopping.');
        if (attempts++ > 0) {
          bot.stop();
          bot = createBot();
          phase = 'starting';
          log('Saved session rejected; trying the encrypted saved password once.');
        }
        await logOn(bot.client, details);
      });
      if (!stopping) bot.startTimer();
    } catch {
      log('Saved credentials unavailable or login failed. Stop, run configure.cmd and sign in again.');
      bot.stop();
    }
  }
  if (!stopping) phase = bots.some(bot => !bot.stopped) ? 'running' : 'needs-configuration';
}

main().catch(error => {
  console.error(error.code === 'ENOENT' ? 'Configuration missing. Run configure.cmd first.' : error.message);
  if (bots.length || server) void shutdown(1);
  else process.exitCode = 1;
});
