// pet.html 的 api 桩：只为离屏测量/调试渲染层用，不影响正式运行
const { contextBridge } = require('electron');

const noop = () => {};
const asyncNoop = async () => null;

contextBridge.exposeInMainWorld('api', {
  petConfig: async () => ({ scale: 1, bubble: true, topClip: 0, x: 0, y: 0, pinned: false }),
  petSave: noop,
  petDrag: noop,
  petDragEnd: noop,
  petHitRects: noop,
  petDragStats: noop,
  onPetClip: noop,
  onPetSync: noop,
  onPetProgress: noop,
  petProgress: asyncNoop,
  onPetTheme: noop,
});
