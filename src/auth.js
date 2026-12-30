import SteamUser from 'steam-user';
import { setTimeout as delay } from 'node:timers/promises';
import { prompt } from './prompt.js';

export function makeClient() {
  return new SteamUser({ dataDirectory: null, autoRelogin: true, renewRefreshTokens: true });
}

export function logOn(client, details, timeoutMs = 180000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('Login timed out. Run configure.cmd to retry.')), timeoutMs);
    const onLogin = () => finish();
    const onError = error => {
      const failure = new Error(`Steam login failed (${Number.isInteger(error.eresult) ? error.eresult : 'connection/authentication'}). Run configure.cmd.`);
      failure.eresult = error.eresult;
      finish(failure);
    };
    function finish(error) {
      clearTimeout(timer);
      client.off('loggedOn', onLogin);
      client.off('error', onError);
      error ? reject(error) : resolve();
    }
    client.once('loggedOn', onLogin);
    client.once('error', onError);
    try { client.logOn(details); }
    catch {
      const failure = new Error('Unable to start Steam login. Run configure.cmd.');
      if (details.refreshToken) failure.code = 'TOKEN_UNUSABLE';
      finish(failure);
    }
  });
}

export async function loginSaved(account, vault, attempt) {
  let token;
  try { token = await vault.load(account.accountName); } catch { /* A saved password can recover an unavailable session. */ }
  if (token) {
    try { await attempt({ refreshToken: token }); return; }
    catch (error) {
      const expiredSession = [SteamUser.EResult.InvalidPassword, SteamUser.EResult.Expired, SteamUser.EResult.Revoked];
      if (error.code !== 'TOKEN_UNUSABLE' && !expiredSession.includes(error.eresult)) throw error;
    }
  }
  const password = await vault.loadPassword(account.accountName);
  // One password attempt only; network failures and Steam Guard must not cause retry loops.
  await attempt({ accountName: account.accountName, password });
}

export async function authorize(account, vault) {
  const client = makeClient();
  client.setOption('autoRelogin', false);
  client.on('error', () => {});
  let token;
  let closed = false;
  let attempts = 0;
  const controller = new AbortController();
  client.on('refreshToken', value => { token = value; });
  client.on('steamGuard', async (domain, callback, wrong) => {
    try {
      if (++attempts > 3) throw new Error('Steam Guard attempts exhausted.');
      if (wrong) { console.log('Code rejected; waiting for a fresh code.'); await delay(30000); }
      if (closed) return;
      const code = await prompt(`[${account.name}] ${domain ? 'Email' : 'Mobile'} Steam Guard code (hidden): `, true, controller.signal);
      if (!closed) callback(code.trim());
    } catch { if (!closed) client.emit('error', new Error('Steam Guard cancelled.')); }
  });
  try {
    let savedPassword;
    try { savedPassword = await vault.loadPassword(account.accountName); } catch { /* Missing/unreadable passwords require fresh input. */ }
    const entered = await prompt(`[${account.name}] Steam password (hidden; ${savedPassword ? 'Enter reuses saved password' : 'saved encrypted after sign-in'}): `, true);
    const password = entered || savedPassword;
    if (!password) throw new Error('Password is empty.');
    await logOn(client, { accountName: account.accountName, password });
    if (!token) throw new Error('Steam did not issue a reusable session. Try configuration again.');
    await vault.save(account.accountName, token);
    await vault.savePassword(account.accountName, password);
    console.log(`[${account.name}] Password and session saved locally with Windows user encryption.`);
  } finally { closed = true; controller.abort(); client.logOff(); }
}
