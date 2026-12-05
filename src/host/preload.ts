// The only thing the page gets from Electron: a narrow bridge for the channels in api.ts.
// src/host/electron-client.ts (page side) turns it into a HostApi.
import { contextBridge, ipcRenderer } from 'electron';
import { CHANNELS, type HostBridge } from './api.ts';

const allowed = new Set<string>(Object.values(CHANNELS));
const check = (channel: string) => {
  if (!allowed.has(channel)) throw new Error(`Unknown channel: ${channel}`);
};

const bridge: HostBridge = {
  invoke(channel, ...args) {
    check(channel);
    return ipcRenderer.invoke(channel, ...args);
  },
  send(channel, ...args) {
    check(channel);
    ipcRenderer.send(channel, ...args);
  },
  on(channel, listener) {
    check(channel);
    const wrapped = (_event: unknown, ...args: unknown[]) => listener(...args);
    ipcRenderer.on(channel, wrapped);
    return () => ipcRenderer.off(channel, wrapped);
  },
};

contextBridge.exposeInMainWorld('hostBridge', bridge);
