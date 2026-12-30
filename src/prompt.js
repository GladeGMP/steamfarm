import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

let queue = Promise.resolve();

export function prompt(label, secret = false, signal) {
  const result = queue.then(() => new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new Error('Input cancelled.')); return; }
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      reject(new Error('Run in an interactive terminal; passwords cannot be passed through a pipe.'));
      return;
    }
    let muted = false;
    let answered = false;
    const output = new Writable({ write(chunk, encoding, done) {
      if (!muted) process.stdout.write(chunk, encoding);
      done();
    } });
    const input = createInterface({ input: process.stdin, output, terminal: true });
    const cancel = () => input.close();
    signal?.addEventListener('abort', cancel, { once: true });
    input.on('SIGINT', () => { input.close(); process.emit('SIGINT'); });
    input.once('close', () => {
      signal?.removeEventListener('abort', cancel);
      if (!answered) reject(new Error('Input cancelled.'));
    });
    input.question(label, value => {
      answered = true;
      muted = false;
      input.close();
      if (secret) process.stdout.write('\n');
      resolve(secret ? value : value.trim());
    });
    muted = secret;
  }));
  queue = result.catch(() => {});
  return result;
}
