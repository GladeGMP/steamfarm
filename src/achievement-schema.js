// Wire types follow binarykvparser 2.3.0 shipped with steam-user 5.3.0.
export function parseBinarySchema(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > 4 * 1024 * 1024) throw new Error('Invalid schema size');
  let offset = 0, nodes = 0;
  function take(size) {
    if (offset + size > buffer.length) throw new Error('Truncated schema');
    const start = offset; offset += size; return start;
  }
  function string() {
    const end = buffer.indexOf(0, offset);
    if (end < 0 || end - offset > 65536) throw new Error('Invalid schema string');
    const value = buffer.toString('utf8', offset, end); offset = end + 1; return value;
  }
  function object(depth) {
    if (depth > 32) throw new Error('Schema nesting limit');
    const result = Object.create(null);
    for (;;) {
      const type = buffer[take(1)];
      if (type === 8 || type === 11) return result;
      if (++nodes > 100000) throw new Error('Schema node limit');
      let name = string();
      if (type === 0 && !name && !Object.keys(result).length) name = string();
      if (!name || Object.hasOwn(result, name)) throw new Error('Empty or duplicate schema key');
      let value;
      if (type === 0) value = object(depth + 1);
      else if (type === 1) value = string();
      else if ([2, 4, 6].includes(type)) value = buffer.readInt32LE(take(4));
      else if (type === 3) { value = buffer.readFloatLE(take(4)); if (!Number.isFinite(value)) throw new Error('Non-finite schema float'); }
      else if (type === 7) value = buffer.readBigUInt64LE(take(8)).toString();
      else if (type === 10) value = buffer.readBigInt64LE(take(8)).toString();
      else throw new Error(`Unsupported schema type ${type}`);
      result[name] = value;
    }
  }
  const result = object(0);
  if (offset !== buffer.length) throw new Error('Trailing schema bytes');
  return result;
}

export function uint32(value, label) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffffffff) throw new Error(`Invalid ${label}`);
  return value;
}

// Achievement bit groups and permission/progress fields follow the inspected
// ASFAchievementManager handler at commit 0775c89326f0a13b26fc831ab3995fc7e5cecf77.
export function achievementSnapshot(appId, response, tree = parseBinarySchema(response.schema)) {
  uint32(appId, 'AppID');
  if (String(response.game_id) !== String(appId)) throw new Error('Response AppID mismatch');
  if (response.eresult !== 1) throw new Error(`Stats request failed (${response.eresult})`);
  const crc = uint32(response.crc_stats, 'stats CRC');
  const root = tree[String(appId)];
  if (!root || typeof root.stats !== 'object') throw new Error('Unknown achievement schema layout');
  if (!Array.isArray(response.stats) || response.stats.length > 100000) throw new Error('Invalid stats list');
  const values = new Map();
  for (const stat of response.stats) {
    const id = uint32(stat.stat_id, 'stat ID');
    if (values.has(id)) throw new Error('Duplicate stat ID');
    values.set(id, uint32(stat.stat_value, 'stat value'));
  }
  const achievements = [];
  for (const [key, stat] of Object.entries(root.stats)) {
    if (!stat || !['4', 'ACHIEVEMENTS'].includes(String(stat.type).toUpperCase())) continue;
    if (!/^\d+$/.test(key)) throw new Error('Invalid schema stat ID');
    const statId = uint32(Number(key), 'schema stat ID');
    // A successful full stats response omits untouched achievement groups.
    // Reference handler above initializes those groups to zero (StatValue = stat_value ?? 0).
    // Missing fields in an explicitly returned stat still fail validation above.
    if (!values.has(statId)) values.set(statId, 0);
    for (const [bitKey, item] of Object.entries(stat.bits ?? {})) {
      const bit = Number(bitKey);
      if (!/^\d+$/.test(bitKey) || !Number.isInteger(bit) || bit < 0 || bit > 31) throw new Error('Invalid achievement bit');
      const value = values.get(statId);
      const restricted = Object.hasOwn(item, 'permission') || Object.hasOwn(stat, 'permission');
      const dependent = Object.hasOwn(item, 'progress');
      achievements.push({ key: `${statId}:${bit}`, statId, bit, name: String(item.name ?? `${statId}:${bit}`),
        displayName: String(item.display?.name?.english ?? item.name ?? `${statId}:${bit}`),
        unlocked: value === undefined ? null : Boolean(value & (2 ** bit)),
        writable: value !== undefined && !restricted && !dependent,
        reason: restricted ? 'protected' : dependent ? 'progress-dependent' : value === undefined ? 'missing stat value' : null });
    }
  }
  return { appId, crc, values, achievements, groups: Object.entries(root.stats).filter(([, s]) => ['4', 'ACHIEVEMENTS'].includes(String(s.type).toUpperCase())).map(([id, s]) => ({ id, permission: s.permission, default: s.default, value: values.get(Number(id)) })) };
}

export function unlockDelta(snapshot, key) {
  const achievement = snapshot.achievements.find(item => item.key === key);
  if (!achievement || !achievement.writable || achievement.unlocked !== false) throw new Error('Achievement is not a writable locked target');
  const value = snapshot.values.get(achievement.statId);
  uint32(value, 'existing stat value');
  return { stat_id: achievement.statId, stat_value: (value | (2 ** achievement.bit)) >>> 0 };
}
