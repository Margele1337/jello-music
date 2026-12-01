// electron-builder 复制 Electron 后会删除 resources/default_app.asar，而 Windows
// 杀毒/索引器可能短暂占用该文件，导致 unlink EBUSY、整个打包失败。
// 打包前将其暂存到包外备份，打包后由 postdist 还原（否则 dev 模式 `electron .` 会静默退出 1）。
const fs = require('node:fs');
const path = require('node:path');

const electronRoot = path.join(__dirname, '..', 'node_modules', 'electron');
const target = path.join(electronRoot, 'dist', 'resources', 'default_app.asar');
const backup = path.join(electronRoot, '.default_app.asar.bak');
const restoreMode = process.argv.includes('--restore');

const retryFs = (action, label, attempt = 1) => {
  try {
    action();
  } catch (error) {
    if (attempt >= 5) {
      console.warn(`[electron-dist] ${label} failed:`, error.message);
      return;
    }
    setTimeout(() => retryFs(action, label, attempt + 1), 400);
  }
};

if (restoreMode) {
  retryFs(() => {
    if (fs.existsSync(target) || !fs.existsSync(backup)) return;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.renameSync(backup, target);
    console.log('[electron-dist] restored default_app.asar');
  }, 'could not restore default_app.asar');
} else {
  retryFs(() => {
    if (!fs.existsSync(target)) return;
    fs.rmSync(backup, { force: true });
    fs.renameSync(target, backup);
    console.log('[electron-dist] stashed default_app.asar');
  }, 'could not stash default_app.asar');
}
