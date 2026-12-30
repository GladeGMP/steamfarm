import { fetchBadges, SessionExpired } from './badges.js';
import { planGames } from './planner.js';

export class FarmBot {
  constructor(account, config, client, { log, scan = fetchBadges, now = Date.now }) {
    Object.assign(this, { account, config, client, log, scan, now });
    this.online = false;
    this.stopped = false;
    this.blocked = false;
    this.cookies = [];
    this.cards = [];
    this.farm = [];
    this.active = [];
    this.lastRotation = 0;
    this.nextScan = 0;
    this.generation = 0;
    this.failures = 0;
    this.controller = null;
    client.on('loggedOn', () => {
      if (this.stopped) { client.logOff(); return; }
      this.online = true;
      this.blocked = Boolean(client.playingState?.blocked);
      this.log('Connected.');
      this.apply();
    });
    client.on('webSession', (_, cookies) => {
      if (this.stopped) return;
      this.invalidate();
      this.cookies = cookies;
      if (!this.failures) this.nextScan = 0;
      void this.tick();
    });
    client.on('playingState', blocked => {
      if (this.blocked === blocked) return;
      this.blocked = blocked;
      if (blocked) this.achievementScheduler?.cancel();
      this.invalidate();
      this.cards = [];
      this.farm = [];
      this.nextScan = 0;
      this.log(blocked ? 'Paused: this account is playing elsewhere.' : 'Other play session ended; resuming.');
      this.apply();
      void this.tick();
    });
    client.on('disconnected', () => this.disconnected('Disconnected; waiting for the library to reconnect.'));
    client.on('error', error => {
      this.disconnected(`Steam error (${Number.isInteger(error.eresult) ? error.eresult : 'connection/authentication'}). Restart to retry this account.`);
    });
  }

  invalidate() {
    this.generation++;
    this.controller?.abort();
    this.controller = null;
  }

  disconnected(message) {
    this.achievementScheduler?.cancel();
    this.online = false;
    this.invalidate();
    this.cookies = [];
    this.cards = [];
    this.farm = [];
    this.active = [];
    if (!this.stopped) this.log(message);
  }

  startTimer() {
    const achievements = () => {
      if (this.achievementScheduler && !this.achievementScheduler.busy) this.achievementWork = this.achievementScheduler.tick();
    };
    this.timer = setInterval(() => { void this.tick(); achievements(); }, 10000);
    achievements();
  }

  apply(rotate = false) {
    if (!this.online || this.stopped) return;
    const plan = this.blocked ? { farm: [], active: [] } : planGames(this.account, this.cards, this.farm, rotate);
    this.farm = plan.farm;
    if (this.active.join(',') === plan.active.join(',')) return;
    this.active = plan.active;
    this.client.gamesPlayed(this.active, false);
    this.log(this.active.length ? `Idling AppIDs: ${this.active.join(', ')} (${this.farm.length} automatic card games).` : 'No games active.');
  }

  async tick() {
    if (!this.online || this.stopped || this.blocked || !this.account.farmCards || !this.cookies.length || this.controller || this.now() < this.nextScan) return;
    const generation = this.generation;
    const controller = new AbortController();
    this.controller = controller;
    this.nextScan = this.now() + this.config.pollMinutes * 60000;
    try {
      const cards = await this.scan(this.client.steamID.getSteamID64(), this.cookies, controller.signal);
      if (generation !== this.generation || this.stopped || !this.online || this.blocked) return;
      this.cards = cards;
      this.failures = 0;
      const rotate = this.now() - this.lastRotation >= this.config.rotationMinutes * 60000;
      if (rotate) this.lastRotation = this.now();
      this.apply(rotate);
      const excluded = new Set(this.account.excludeAppIds);
      const eligible = cards.filter(game => !excluded.has(game.appId));
      this.log(`Badge scan: ${eligible.length} eligible games, ${eligible.reduce((sum, game) => sum + game.drops, 0)} drops remaining.`);
    } catch (error) {
      if (generation !== this.generation || this.stopped) return;
      this.cards = [];
      this.apply();
      this.failures++;
      this.nextScan = this.now() + Math.min(60, this.config.pollMinutes * 2 ** Math.min(this.failures - 1, 6)) * 60000;
      this.log(`Card scan unavailable: ${error.message}. Manual idle list continues; automatic scan will retry.`);
      if (error instanceof SessionExpired && this.online) {
        this.cookies = [];
        this.client.webLogOn();
      }
    } finally {
      if (this.controller === controller) this.controller = null;
    }
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.achievementScheduler?.cancel();
    this.authController?.abort();
    clearInterval(this.timer);
    this.invalidate();
    this.cookies = [];
    if (this.online) this.client.gamesPlayed([], false);
    this.client.logOff();
    this.online = false;
    this.active = [];
  }
}
