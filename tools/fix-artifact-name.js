'use strict';

const path = require('path');

/**
 * electron-builder 只把 [0-9A-Za-z._-] 当作 GitHub 安全文件名。
 * 我们的产物名带中文（奏折_vX.X.X_x64_...），默认会被替换成
 * zouzhe-setup-<version>.exe，导致 Releases 资产名、latest.yml 的
 * 下载地址与本地实际文件名三者对不上，自动更新会下载失败。
 *
 * 在 artifactBuildCompleted 阶段把 safeArtifactName 改成 percent-encoded
 * 的真实文件名：
 *   - GitHub 上传接口会解码 ?name= 参数，Release 里显示的仍是中文名；
 *   - latest.yml 记录编码后的名字，electron-updater 拼出的下载地址一致；
 *   - Node 的 http 请求路径只含 ASCII，不会触发 ERR_UNESCAPED_CHARACTERS。
 */
module.exports = async function fixArtifactName(artifact) {
  if (!artifact || typeof artifact.file !== 'string') return;
  const name = path.basename(artifact.file);
  if (!/\.exe(\.blockmap)?$/i.test(name)) return;
  artifact.safeArtifactName = encodeURIComponent(name);
};
