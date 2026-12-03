'use strict';

/**
 * 修复桌面快捷方式图标：
 * Windows 会按「图标文件路径 + 索引」缓存图标，exe 换了图标但旧缓存还在时，
 * 桌面会继续显示旧图。这里把快捷方式的图标指向随应用一起安装的 icon.ico，
 * 换个缓存键，Explorer 就会重新读取，不需要清缓存或重启资源管理器。
 *
 * 用法：electron tools/fix-shortcut.js
 */

const { app, shell } = require('electron');
const fs = require('fs');
const path = require('path');

const INSTALL_DIR = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'zouzhe');
const EXE = path.join(INSTALL_DIR, '奏折.exe');
const ICO = path.join(INSTALL_DIR, 'icon.ico');
const SOURCE_ICO = path.join(__dirname, '..', 'build', 'icon.ico');

app.whenReady().then(() => {
  if (!fs.existsSync(EXE)) {
    console.error('没找到已安装的 奏折.exe：', EXE);
    app.exit(1);
    return;
  }
  if (!fs.existsSync(ICO)) {
    fs.copyFileSync(SOURCE_ICO, ICO);
    console.log('已复制图标到安装目录:', ICO);
  }

  const desktop = app.getPath('desktop');
  const lnk = path.join(desktop, '奏折.lnk');
  const options = {
    target: EXE,
    cwd: INSTALL_DIR,
    icon: ICO,
    iconIndex: 0,
    description: '奏折 - 每日待批事项与批阅进度',
  };

  const ok = shell.writeShortcutLink(lnk, fs.existsSync(lnk) ? 'replace' : 'create', options);
  console.log(ok ? `快捷方式已更新：${lnk}` : `快捷方式写入失败：${lnk}`);
  console.log('图标来源:', ICO);

  // 开始菜单快捷方式同样处理
  const startMenu = path.join(
    app.getPath('appData'),
    'Microsoft', 'Windows', 'Start Menu', 'Programs', '奏折.lnk'
  );
  if (fs.existsSync(startMenu)) {
    const ok2 = shell.writeShortcutLink(startMenu, 'replace', options);
    console.log(ok2 ? '开始菜单快捷方式已更新' : '开始菜单快捷方式更新失败');
  }

  setTimeout(() => app.quit(), 300);
});
