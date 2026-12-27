// 构建清单和服务端读取配置时共用，兼容旧部署中保留的站名。
/** @param {string | undefined} value */
function resolveSiteName(value) {
  const name = value?.trim();
  return !name || name === '私人影院' ? '映屿' : name;
}

module.exports = { resolveSiteName };
