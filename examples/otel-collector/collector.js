import { spawn, spawnSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { verifyOtlpResponse } from './otlp.js';

export const collectorVersion = '0.143.0';

export function verifyCollector(executable) {
  const result = spawnSync(executable, ['--version'], { encoding: 'utf8', timeout: 10_000 });
  if (result.error || result.status !== 0) {
    throw new Error('Cannot run otelcol-contrib --version (' + (result.error?.code ?? result.status) + ')');
  }
  if (result.stdout.trim() !== 'otelcol-contrib version ' + collectorVersion) {
    throw new Error('Expected otelcol-contrib version ' + collectorVersion);
  }
}

function loopbackPort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(error => error ? reject(error) : resolve(port));
    });
  });
}

function sendLogs(port, batch) {
  const body = JSON.stringify(batch);
  return new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port, path: '/v1/logs', method: 'POST', agent: false,
      signal: AbortSignal.timeout(5_000),
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
    }, async response => {
      try {
        if (response.statusCode !== 200) {
          response.resume();
          throw new Error('Collector rejected OTLP logs (HTTP ' + response.statusCode + ')');
        }
        response.setEncoding('utf8');
        let text = '';
        for await (const chunk of response) text += chunk;
        verifyOtlpResponse(text);
        resolve();
      } catch (error) {
        reject(error);
      }
    });
    req.once('error', reject);
    req.end(body);
  });
}

export async function collect(executable, scenario, directory, batches) {
  const port = await loopbackPort();
  const configs = ['collector.yaml', scenario + '.yaml'].map(name =>
    '--config=file:' + fileURLToPath(new URL('config/' + name, import.meta.url)));
  const child = spawn(executable, configs, {
    cwd: directory,
    env: { ...process.env, JOINWITNESS_OTLP_PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  let exited = false;
  const closed = new Promise(resolve => child.once('close', () => {
    exited = true;
    resolve();
  }));
  let spawnError;
  child.on('error', error => { spawnError = error; });
  let startupLog = '';
  let ready = false;
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8').on('data', chunk => {
      if (ready) return;
      startupLog = (startupLog + chunk).slice(-4096);
      ready = startupLog.includes('Everything is ready. Begin running and processing data.');
    });
  }

  function checkRunning() {
    if (spawnError) throw new Error('Collector process failed (' + spawnError.code + ')');
    if (exited || child.exitCode !== null || child.signalCode !== null) {
      throw new Error('Collector exited before export was checked' + (ready ? '' : '\n' + startupLog.trim()));
    }
  }

  try {
    const deadline = Date.now() + 15_000;
    while (!ready) {
      checkRunning();
      if (Date.now() >= deadline) throw new Error('Timed out waiting for Collector startup\n' + startupLog.trim());
      await delay(25);
    }
    checkRunning();
    for (const batch of batches) await sendLogs(port, batch);
    const files = await readdir(directory);
    if (files.length !== 1 || files[0] !== 'export.jsonl') throw new Error('Collector did not produce exactly one export file');
    const data = await readFile(join(directory, 'export.jsonl'));
    checkRunning();
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  } finally {
    if (!exited) {
      child.kill();
      const timer = setTimeout(() => child.kill('SIGKILL'), 2_000);
      await closed;
      clearTimeout(timer);
    }
  }
}
