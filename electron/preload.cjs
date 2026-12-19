// 렌더러에 노출되는 안전한 API
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const call = async (ch, ...args) => {
  const r = await ipcRenderer.invoke(ch, ...args);
  if (!r.ok) throw new Error(r.error);
  return r.value;
};
const on = (ch, fn) => {
  const h = (_e, ...a) => fn(...a);
  ipcRenderer.on(ch, h);
  return () => ipcRenderer.removeListener(ch, h);
};

contextBridge.exposeInMainWorld('jcut', {
  info: () => call('app:info'),
  closeApp: () => call('app:close'),
  onBeforeClose: (fn) => on('app:before-close', fn),
  pathForFile: (file) => webUtils.getPathForFile(file),
  openMediaDialog: () => call('dialog:openMedia'),
  openProjectDialog: () => call('dialog:openProject'),
  saveDialog: (opts) => call('dialog:save', opts),
  openFileDialog: (opts) => call('dialog:openFile', opts),
  writeText: (p, c) => call('fs:writeText', p, c),
  readText: (p) => call('fs:readText', p),
  exists: (p) => call('fs:exists', p),
  autosaveWrite: (c) => call('autosave:write', c),
  autosaveRead: () => call('autosave:read'),
  showItem: (p) => call('shell:showItem', p),
  probe: (p) => call('media:probe', p),
  thumbnail: (p, t) => call('media:thumbnail', p, t),
  filmstrip: (p, d) => call('media:filmstrip', p, d),
  levels: (p) => call('media:levels', p),
  proxy: (id, p, info) => call('media:proxy', id, p, info),
  onProxyProgress: (fn) => on('media:proxy-progress', fn),
  encoders: () => call('ffmpeg:encoders'),
  processAudio: (key, p, filters, duration) => call('media:processAudio', key, p, filters, duration),
  onAudioFxProgress: (fn) => on('media:audiofx-progress', fn),
  matteStart: (p, info) => call('matte:start', p, info),
  matteNext: (id) => call('matte:next', id),
  matteWrite: (id, data) => call('matte:write', id, data),
  matteFinish: (id) => call('matte:finish', id),
  matteCancel: (id) => call('matte:cancel', id),
  runExport: (plan, retryPlan) => call('export:run', plan, retryPlan),
  cancelExport: () => call('export:cancel'),
  renderPcm: (plan) => call('export:pcm', plan),
  onExportProgress: (fn) => on('export:progress', fn),
  onExportNotice: (fn) => on('export:notice', fn),
});
