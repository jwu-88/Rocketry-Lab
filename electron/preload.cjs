const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('rocketryDesktop', Object.freeze({
  isDesktop: true,
  isMac: process.platform === 'darwin',
  authorizeGoogle: (options) => ipcRenderer.invoke('rocketry:authorize-google', options),
}));
