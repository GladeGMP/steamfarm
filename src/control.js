import { createConnection, createServer } from 'node:net';
import { createHash } from 'node:crypto';
import { userInfo } from 'node:os';
import { resolve } from 'node:path';

export function endpoint(configPath) {
  const key = createHash('sha256').update(`${userInfo().username}:${resolve(configPath).toLowerCase()}`).digest('hex').slice(0, 24);
  return `\\\\.\\pipe\\steamfarm-${key}`;
}

export function control(configPath, command = 'status') {
  return new Promise((resolveResult, reject) => {
    const socket = createConnection(endpoint(configPath));
    let data = '';
    socket.setTimeout(2000, () => socket.destroy(new Error('Background worker did not respond.')));
    socket.on('connect', () => socket.write(`${command}\n`));
    socket.on('data', chunk => {
      data += chunk;
      if (data.length > 65536) socket.destroy(new Error('Invalid status response.'));
    });
    socket.once('error', reject);
    socket.once('end', () => {
      try { resolveResult(JSON.parse(data)); } catch { reject(new Error('Invalid status response.')); }
    });
  });
}

export async function running(configPath) {
  try { return await control(configPath); }
  catch (error) {
    if (['ENOENT', 'ECONNREFUSED'].includes(error.code)) return null;
    throw error;
  }
}

export function serve(configPath, status, stop) {
  return new Promise((resolveServer, reject) => {
    const server = createServer(socket => {
      let data = '';
      socket.setTimeout(2000, () => socket.destroy());
      socket.on('error', () => {});
      socket.on('data', chunk => {
        data += chunk;
        if (data.length > 100) { socket.destroy(); return; }
        if (!data.includes('\n')) return;
        const command = data.trim();
        socket.end(JSON.stringify(command === 'stop' ? { stopping: true } : status()));
        if (command === 'stop') setImmediate(stop);
      });
    });
    server.once('error', reject);
    server.listen(endpoint(configPath), () => resolveServer(server));
  });
}
