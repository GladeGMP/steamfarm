import { randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { atomicWrite } from './vault.js';

export function randomDelay(minMinutes, maxMinutes, random = randomInt) {
  if (!Number.isSafeInteger(minMinutes) || !Number.isSafeInteger(maxMinutes) || minMinutes < 1 || maxMinutes > 10080 || minMinutes > maxMinutes) throw new Error('Invalid achievement interval');
  return random(minMinutes * 60000, maxMinutes * 60000 + 1);
}

export class AchievementScheduler {
  constructor({ account, backend, path, active, allowed, log, now = Date.now, random = randomInt,
    read = async file => JSON.parse(await readFile(file, 'utf8')), save = async (file, state) => atomicWrite(file, JSON.stringify(state, null, 2)) }) {
    Object.assign(this, { account, backend, path, active, allowed, log, now, random, readState: read, saveState: save });
    this.settings = account.achievements;
    this.busy = false; this.state = null; this.controller = null;
  }
  cancel() { this.controller?.abort(); }
  get status() { return this.state ? { nextAt: this.state.nextAt, halted: this.state.halted, attemptsToday: this.state.count, pending: this.state.pending } : { nextAt: null, halted: false }; }
  async persist() { await this.saveState(this.path, this.state); }
  async initialize() {
    try { this.state = await this.readState(this.path); }
    catch (error) {
      if (error.code !== 'ENOENT') throw new Error('Achievement journal unreadable; refusing writes');
      this.state = { version: 1, account: this.account.accountName, day: '', count: 0, nextAt: 0, halted: false, pending: null };
    }
    const s = this.state;
    if (s.version !== 1 || s.account !== this.account.accountName || typeof s.day !== 'string' || !Number.isSafeInteger(s.count) || s.count < 0 || !Number.isSafeInteger(s.nextAt) || s.nextAt < 0 || typeof s.halted !== 'boolean') throw new Error('Achievement journal invalid; refusing writes');
    if (s.pending) { s.halted = true; this.log('Achievement scheduler paused: a previous write needs verification.'); }
    if (s.nextAt <= this.now()) s.nextAt = this.now() + randomDelay(this.settings.minMinutes, this.settings.maxMinutes, this.random);
    await this.persist();
  }
  async tick() {
    if (!this.settings?.enabled || this.busy || !this.allowed()) return;
    this.busy = true;
    const controller = new AbortController(); this.controller = controller;
    try {
      if (!this.state) await this.initialize();
      if (this.state.halted || this.state.nextAt > this.now() || controller.signal.aborted || !this.allowed()) return;
      const day = new Date(this.now()).toISOString().slice(0, 10);
      if (this.state.day !== day) { this.state.day = day; this.state.count = 0; }
      this.state.nextAt = this.now() + randomDelay(this.settings.minMinutes, this.settings.maxMinutes, this.random);
      await this.persist();
      if (this.state.count >= this.settings.dailyLimit) return;
      const games = this.active().filter(id => this.account.idleAppIds.includes(id) && !this.account.excludeAppIds.includes(id));
      for (let i = games.length - 1; i > 0; i--) { const j = this.random(0, i + 1); [games[i], games[j]] = [games[j], games[i]]; }
      // Try at most three random listed games per interval; never alter progress stats.
      for (const appId of games.slice(0, 3)) {
        if (controller.signal.aborted || !this.allowed()) return;
        let snapshot;
        try { snapshot = await this.backend.read(appId, controller.signal); }
        catch { if (!controller.signal.aborted) this.log(`Achievement read unavailable for AppID ${appId}; no write made.`); continue; }
        const choices = snapshot.achievements.filter(item => item.writable && item.unlocked === false);
        if (!choices.length) continue;
        const target = choices[this.random(0, choices.length)];
        if (controller.signal.aborted || !this.allowed() || !this.active().includes(appId)) return;
        this.state.pending = { appId, key: target.key, name: target.displayName, at: this.now() };
        this.state.count++;
        await this.persist();
        const result = await this.backend.unlock(appId, target.key, controller.signal);
        this.state.lastVerified = { ...this.state.pending, verifiedAt: this.now() };
        this.state.pending = null;
        await this.persist();
        this.log(`Achievement verified: ${result.displayName} (AppID ${appId}). Next interval: ${new Date(this.state.nextAt).toISOString()}.`);
        return;
      }
    } catch (error) {
      if (!this.state) this.state = { halted: true };
      this.state.halted = true;
      this.log(`Achievement scheduler paused: ${error.message}`);
      try { await this.persist(); } catch { this.log('Could not save achievement journal; writes remain disabled for this process.'); }
    } finally { this.busy = false; if (this.controller === controller) this.controller = null; }
  }
}
