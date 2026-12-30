import { createRequire } from 'node:module';
import { achievementSnapshot, unlockDelta, uint32 } from './achievement-schema.js';

const require = createRequire(import.meta.url);
const version = require('steam-user/package.json').version;
const Schema = require('steam-user/protobufs/generated/_load.js');
const EMsg = require('steam-user/enums/EMsg.js');
const steamRequire = createRequire(require.resolve('steam-user'));
const ByteBuffer = steamRequire('bytebuffer');

// Private transport adapter is deliberately pinned; no mutation of node_modules.
// Message identities/layouts come from installed steam-user 5.3.0, not guessed constants.
export function requestStatsMessage(client, kind, appId, body, { signal, timeoutMs = 15000 } = {}) {
  if (version !== '5.3.0') return Promise.reject(new Error('Achievement adapter requires steam-user 5.3.0'));
  const write = kind === 'write';
  if (!write && kind !== 'read') return Promise.reject(new Error('Unknown stats operation'));
  const request = write ? Schema.CMsgClientStoreUserStats2 : Schema.CMsgClientGetUserStats;
  const reply = write ? Schema.CMsgClientStoreUserStatsResponse : Schema.CMsgClientGetUserStatsResponse;
  const message = write ? EMsg.ClientStoreUserStats2 : EMsg.ClientGetUserStats;
  const expected = write ? EMsg.ClientStoreUserStatsResponse : EMsg.ClientGetUserStatsResponse;
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (error, result) => {
      if (done) return;
      done = true; clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      client.off('disconnected', disconnect); client.off('error', disconnect);
      error ? reject(error) : resolve(result);
    };
    const abort = () => finish(new Error('Achievement request cancelled'));
    const disconnect = () => finish(new Error('Steam disconnected during achievement request'));
    const timer = setTimeout(() => finish(new Error(write ? 'Achievement write outcome unknown: timed out' : 'Achievement read timed out')), timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    client.once('disconnected', disconnect); client.once('error', disconnect);
    if (signal?.aborted) { abort(); return; }
    if (!client.steamID) { disconnect(); return; }
    try {
      uint32(appId, 'AppID');
      const payload = request.encode(request.fromObject(body)).finish();
      client._send({ msg: message, proto: {} }, Buffer.from(payload), (raw, header) => {
        if (done) return;
        try {
          if (ByteBuffer.isByteBuffer(raw)) raw = raw.toBuffer();
          if (header?.msg !== expected || !Buffer.isBuffer(raw) || raw.length > 8 * 1024 * 1024) throw new Error('Invalid achievement response envelope');
          const result = reply.toObject(reply.decode(raw), { longs: String, bytes: Buffer, arrays: true });
          if (String(result.game_id) !== String(appId)) throw new Error('Achievement response AppID mismatch');
          if (result.eresult !== 1) throw new Error(`Achievement request failed (${result.eresult})`);
          finish(null, result);
        } catch (error) { finish(error); }
      });
    } catch (error) { finish(error); }
  });
}

export class AchievementBackend {
  constructor(client, { allowedAppIds, request = requestStatsMessage, allowed = () => true }) {
    Object.assign(this, { client, request, allowed });
    this.appIds = new Set(allowedAppIds);
    this.busy = false;
  }
  check(appId, signal) {
    if (!this.appIds.has(appId) || !this.client.steamID || this.client.playingState?.blocked || !this.allowed() || signal?.aborted) throw new Error('Achievement operation is paused or out of scope');
  }
  async read(appId, signal) {
    this.check(appId, signal);
    const response = await this.request(this.client, 'read', appId, { game_id: String(appId), steam_id_for_user: this.client.steamID.getSteamID64() }, { signal });
    this.check(appId, signal);
    return achievementSnapshot(appId, response);
  }
  async unlock(appId, key, signal) {
    if (this.busy) throw new Error('Another achievement update is in progress');
    this.busy = true;
    try {
      const before = await this.read(appId, signal);
      const delta = unlockDelta(before, key);
      this.check(appId, signal);
      const steamId = this.client.steamID.getSteamID64();
      const response = await this.request(this.client, 'write', appId, { game_id: String(appId), settor_steam_id: steamId,
        settee_steam_id: steamId, crc_stats: before.crc, explicit_reset: false, stats: [delta] }, { signal });
      if (response.stats_out_of_date || response.stats_failed_validation?.length) throw new Error('Steam rejected the achievement update');
      const after = await this.read(appId, signal);
      const result = after.achievements.find(item => item.key === key);
      if (result?.unlocked !== true) throw new Error('Achievement update not confirmed by read-back');
      return result;
    } finally { this.busy = false; }
  }
}
