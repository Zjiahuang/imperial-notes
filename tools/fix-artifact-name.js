'use strict';

const path = require('path');

/**
 * GitHub Releases 会强制删除资产名里的非 ASCII 字符（中文名上传后会被净化），
 * 且 electron-builder 会用 safeArtifactName 同时写 latest.yml 和上传资产。
 * 所以这里把「上传名 / 更新清单里的名字」统一成 GitHub 实际保存的 ASCII 名，
 * 例如本地文件 奏折_v2.1.0_x64_Setup.exe -> v2.1.0_x64_Setup.exe。
 * 本地安装包文件名仍保留中文；中文只出现在产品名与快捷方式中。
 */
module.exports = async function fixArtifactName(artifact) {
  if (!artifact || typeof artifact.file !== 'string') return;
  const name = path.basename(artifact.file);
  if (!/\.exe(\.blockmap)?$/i.test(name)) return;
  artifact.safeArtifactName = name
    .replace(/[^\x20-\x7E]/g, '') // GitHub 会删掉所有非 ASCII 字符
    .replace(/^[^0-9A-Za-z]+/, ''); // 去掉净化后残留的前导下划线
};
