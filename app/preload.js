'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const EVENTS = new Set(['added', 'update', 'progress', 'removed', 'queue', 'settings', 'add-request', 'clipboard-url', 'completed', 'failed', 'power-countdown', 'queue-finished', 'toast', 'focus-add', 'links-request', 'pair-request']);
contextBridge.exposeInMainWorld('thamara', {
  call: (name, ...args) => ipcRenderer.invoke('api', name, ...args),
  on: (ev, cb) => {
    if (!EVENTS.has(ev)) throw new Error('bad event');
    const h = (_e, data) => cb(data);
    ipcRenderer.on(ev, h);
    return () => ipcRenderer.removeListener(ev, h);
  },
  platform: process.platform,
});
