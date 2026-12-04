import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, open, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const projectDir = fileURLToPath(new URL('..', import.meta.url));
const runtimeDir = join(projectDir, '.myshare');
const statePath = join(runtimeDir, 'service.json');
const logPath = join(runtimeDir, 'service.log');
const lockPath = join(runtimeDir, 'operation.lock');
const owner = String(process.pid);
const abort = new AbortController();

for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => abort.abort(new Error('操作已中断。')));

function processCommand(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return '';
  try {
    return execFileSync('ps', ['-ww', '-p', String(pid), '-o', 'args='], { encoding: 'utf8' }).trim();
  } catch (error) {
    if (error.status === 1 && !error.stderr?.toString().trim()) return '';
    throw error;
  }
}

async function takeLock() {
  while (true) {
    try {
      await symlink(owner, lockPath);
      return;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    const previousOwner = await readlink(lockPath).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (previousOwner === null) continue;
    if (processCommand(Number(previousOwner)).includes(join(projectDir, 'scripts/service.mjs'))) {
      throw new Error('另一个 MyShare 启动或停止命令正在执行，请稍后重试。');
    }
    if (await readlink(lockPath).catch(() => null) === previousOwner) await rm(lockPath, { force: true });
  }
}

async function readState() {
  try {
    return JSON.parse(await readFile(statePath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

function serviceIsRunning(state) {
  if (!state || !/^[a-f0-9-]{36}$/.test(state.token)) return false;
  const command = processCommand(state.pid);
  return command.includes(join(projectDir, 'server.mjs')) && command.split(/\s+/).includes(`--myshare-run=${state.token}`);
}

async function waitFor(check) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    abort.signal.throwIfAborted();
    const result = await check();
    if (result) return result;
    await delay(100, undefined, { signal: abort.signal });
  }
  return null;
}

async function startService() {
  if (serviceIsRunning(await readState())) {
    console.log('MyShare 已在运行。');
    return;
  }

  const token = randomUUID();
  const log = await open(logPath, 'w', 0o600);
  let child;
  try {
    try {
      child = spawn(process.execPath, [join(projectDir, 'server.mjs'), `--myshare-run=${token}`], {
        cwd: projectDir, detached: true, stdio: ['ignore', log.fd, log.fd],
      });
      await once(child, 'spawn');
    } finally {
      await log.close();
    }

    const state = { pid: child.pid, token };
    await writeFile(statePath, JSON.stringify(state), { mode: 0o600 });
    const addresses = await waitFor(async () => {
      if (child.exitCode !== null || child.signalCode !== null) throw new Error('MyShare 启动失败。');
      const lines = (await readFile(logPath, 'utf8')).split('\n').filter((line) => /^(本机访问|分享地址) /.test(line));
      return lines.length ? lines : null;
    });
    if (!addresses) throw new Error('MyShare 启动超时。');
    // This child belongs to the launcher. Checking its handle avoids a system-wide process query.
    if (child.exitCode !== null || child.signalCode !== null || !child.kill(0)) {
      throw new Error('MyShare 启动后退出。');
    }

    child.unref();
    console.log('MyShare 已在后台启动。');
    for (const address of addresses) console.log(address);
  } catch (error) {
    if (child?.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await rm(statePath, { force: true });
    const output = await readFile(logPath, 'utf8').catch(() => '');
    const details = output.trim().split('\n').slice(-8).join('\n');
    throw new Error([error.message, details, `日志 ${logPath}`].filter(Boolean).join('\n'));
  }
}

async function stopService() {
  const state = await readState();
  if (!serviceIsRunning(state)) {
    await rm(statePath, { force: true });
    console.log('没有通过 ./start 启动的 MyShare 服务在运行。');
    return;
  }

  try {
    process.kill(state.pid, 'SIGTERM');
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
  if (!await waitFor(() => !serviceIsRunning(state))) throw new Error('MyShare 停止超时，请再运行一次 ./stop。');

  await rm(statePath, { force: true });
  console.log('MyShare 已停止。');
}

try {
  await mkdir(runtimeDir, { recursive: true, mode: 0o700 });
  await takeLock();
  try {
    if (process.argv[2] === 'start') await startService();
    else if (process.argv[2] === 'stop') await stopService();
    else throw new Error('请运行 ./start 或 ./stop。');
  } finally {
    if (await readlink(lockPath).catch(() => null) === owner) await rm(lockPath, { force: true });
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
