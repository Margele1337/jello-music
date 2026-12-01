import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DEV_HOST = '127.0.0.1';
const DEV_PORT = 5173;
const DEV_SERVER_URL = `http://${DEV_HOST}:${DEV_PORT}`;
const MIN_NODE_VERSION = [20, 19, 0];

export const meetsMinNodeVersion = (version, min = MIN_NODE_VERSION) => {
  const parts = String(version || '')
    .replace(/^v/i, '')
    .split('.')
    .slice(0, 3)
    .map((part) => Number.parseInt(part, 10));
  if (parts.length < 2 || parts.some((n) => !Number.isFinite(n))) return false;
  while (parts.length < 3) parts.push(0);
  for (let i = 0; i < 3; i += 1) {
    if (parts[i] > min[i]) return true;
    if (parts[i] < min[i]) return false;
  }
  return true;
};

export const parseDevArgs = (argv = []) => {
  const options = {
    diag: false,
    openSettings: false,
    install: false,
    help: false,
    electronArgs: []
  };
  let passthrough = false;

  for (const arg of argv) {
    const value = String(arg ?? '');
    if (passthrough) {
      options.electronArgs.push(value);
      continue;
    }
    if (value === '--') {
      passthrough = true;
      continue;
    }
    if (value === '--help' || value === '-h') {
      options.help = true;
      continue;
    }
    if (value === '--diag') {
      options.diag = true;
      continue;
    }
    if (value === '--settings') {
      options.openSettings = true;
      options.electronArgs.push('--settings');
      continue;
    }
    if (value === '--install' || value === '-i') {
      options.install = true;
      continue;
    }
    if (/^jello:/i.test(value)) {
      options.electronArgs.push(value);
      continue;
    }
    throw new Error(`未知参数: ${value}（使用 --help 查看用法，或用 -- 向 Electron 透传参数）`);
  }

  return options;
};

const printHelp = () => {
  console.log(`Jello Music 开发环境启动脚本

用法:
  start-dev.cmd [选项] [-- Electron参数...]
  node tools/dev.mjs [选项] [-- Electron参数...]

选项:
  --install, -i   安装或补全根目录与 api 子模块依赖后启动
  --settings      启动后直接打开设置页
  --diag          启用频谱相位诊断服务 (JELLO_DIAG=1, 端口 8791)
  --help, -h      显示本帮助信息`);
};

const npmCommand = () => (process.platform === 'win32' ? 'npm.cmd' : 'npm');

const runStep = (cmd, args, cwd = ROOT_DIR) => {
  const result = spawnSync(cmd, args, {
    cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32' && cmd.endsWith('.cmd')
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`命令执行失败 (${cmd} ${args.join(' ')}), exit=${result.status}`);
  }
};

const isPortOpen = (host, port, timeoutMs = 400) => new Promise((resolve) => {
  const socket = net.connect({ host, port });
  const finish = (open) => {
    socket.destroy();
    resolve(open);
  };
  socket.once('connect', () => finish(true));
  socket.once('error', () => finish(false));
  socket.once('timeout', () => finish(false));
  socket.setTimeout(timeoutMs);
});

const waitForVite = (host, port, viteProc, timeoutMs = 20000) => new Promise((resolve, reject) => {
  const deadline = Date.now() + timeoutMs;
  let settled = false;

  const done = (fn, value) => {
    if (settled) return;
    settled = true;
    viteProc.removeListener('exit', onEarlyExit);
    fn(value);
  };

  const onEarlyExit = (code, signal) => {
    done(reject, new Error(`Vite 提前退出 (code=${code}${signal ? `, signal=${signal}` : ''})`));
  };
  viteProc.once('exit', onEarlyExit);

  const tick = async () => {
    if (settled) return;
    if (await isPortOpen(host, port)) {
      done(resolve);
      return;
    }
    if (Date.now() >= deadline) {
      done(reject, new Error(`等待 Vite (${DEV_SERVER_URL}) 超时`));
      return;
    }
    setTimeout(() => { void tick(); }, 150);
  };
  void tick();
});

const killProcessTree = (child) => {
  if (!child || child.killed || child.exitCode !== null) return;
  try {
    if (process.platform === 'win32' && child.pid) {
      spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
      return;
    }
    child.kill('SIGTERM');
  } catch {
    /* ignore */
  }
};

const ensureElectronDefaultApp = () => {
  const electronDir = path.join(ROOT_DIR, 'node_modules', 'electron');
  const defaultApp = path.join(electronDir, 'dist', 'resources', 'default_app.asar');
  if (fs.existsSync(defaultApp)) return;

  const backup = path.join(electronDir, '.default_app.asar.bak');
  if (fs.existsSync(backup)) {
    fs.mkdirSync(path.dirname(defaultApp), { recursive: true });
    fs.renameSync(backup, defaultApp);
    console.log('[dev] 已从打包备份还原 Electron default_app.asar');
    return;
  }

  const installScript = path.join(electronDir, 'install.js');
  if (!fs.existsSync(installScript)) return;
  console.log('[dev] 检测到 Electron default_app.asar 缺失（通常由打包清理导致），正在恢复...');
  // electron/install.js 在 path.txt 存在且 exe 存在时会提前退出，先删掉 path.txt 触发修复解压
  fs.rmSync(path.join(electronDir, 'path.txt'), { force: true });
  runStep(process.execPath, [installScript], electronDir);
  if (!fs.existsSync(defaultApp)) {
    throw new Error('未能恢复 node_modules/electron/dist/resources/default_app.asar，请重新执行 npm install');
  }
};

const ensurePrerequisites = (forceInstall) => {
  if (!meetsMinNodeVersion(process.versions.node)) {
    throw new Error(`需要 Node.js >= 20.19.0，当前版本为 ${process.versions.node}`);
  }

  const apiEntry = path.join(ROOT_DIR, 'api', 'app.js');
  if (!fs.existsSync(apiEntry)) {
    console.log('[dev] 检测到 api 子模块尚未初始化，正在拉取...');
    runStep('git', ['submodule', 'update', '--init', '--recursive']);
    if (!fs.existsSync(apiEntry)) {
      throw new Error('api/app.js 不存在，请先执行 git submodule update --init --recursive');
    }
  }

  const viteBin = path.join(ROOT_DIR, 'node_modules', 'vite', 'bin', 'vite.js');
  const electronCli = path.join(ROOT_DIR, 'node_modules', 'electron', 'cli.js');
  const apiExpress = path.join(ROOT_DIR, 'api', 'node_modules', 'express', 'package.json');
  const npm = npmCommand();

  if (forceInstall || !fs.existsSync(viteBin) || !fs.existsSync(electronCli)) {
    console.log('[dev] 正在安装根目录依赖...');
    runStep(npm, ['install']);
  }

  ensureElectronDefaultApp();

  if (forceInstall || !fs.existsSync(apiExpress)) {
    console.log('[dev] 正在安装 api 侧车依赖...');
    runStep(npm, ['--prefix', 'api', 'install', '--no-package-lock']);
  }

  return { viteBin, electronCli };
};

export const main = async (argv = process.argv.slice(2)) => {
  const options = parseDevArgs(argv);
  if (options.help) {
    printHelp();
    return 0;
  }

  const { viteBin, electronCli } = ensurePrerequisites(options.install);

  if (await isPortOpen(DEV_HOST, DEV_PORT)) {
    throw new Error(`端口 ${DEV_HOST}:${DEV_PORT} 已被占用，请先关闭旧的 Vite/开发实例`);
  }

  console.log(`[dev] 启动 Vite (${DEV_SERVER_URL})...`);
  const viteProc = spawn(process.execPath, [viteBin], {
    cwd: ROOT_DIR,
    stdio: 'inherit'
  });

  let electronProc = null;
  let shuttingDown = false;
  const cleanup = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    killProcessTree(electronProc);
    killProcessTree(viteProc);
  };

  process.on('SIGINT', () => {
    cleanup();
    process.exit(130);
  });
  process.on('SIGTERM', () => {
    cleanup();
    process.exit(143);
  });

  try {
    await waitForVite(DEV_HOST, DEV_PORT, viteProc);
  } catch (error) {
    cleanup();
    throw error;
  }

  console.log(`[dev] 启动 Electron${options.diag ? ' (JELLO_DIAG=1)' : ''}...`);
  electronProc = spawn(process.execPath, [electronCli, '.', ...options.electronArgs], {
    cwd: ROOT_DIR,
    stdio: 'inherit',
    env: {
      ...process.env,
      VITE_DEV_SERVER_URL: DEV_SERVER_URL,
      ...(options.diag ? { JELLO_DIAG: '1' } : {})
    }
  });

  return new Promise((resolve) => {
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(code);
    };

    electronProc.once('exit', (code, signal) => {
      finish(code ?? (signal ? 1 : 0));
    });
    viteProc.once('exit', (code) => {
      if (!shuttingDown) {
        console.error(`[dev] Vite 意外退出 (code=${code})，正在关闭开发环境...`);
        finish(code || 1);
      }
    });
  });
};

const isDirectEntry = () => Boolean(
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
);

if (isDirectEntry()) {
  main().then((code) => {
    process.exit(code);
  }).catch((error) => {
    console.error(`[dev] 启动失败: ${error?.message || error}`);
    process.exit(1);
  });
}
