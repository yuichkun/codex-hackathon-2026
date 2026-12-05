// The Mac app's Node side (Electron main process). It opens the window and starts one module
// per area. Each area lives in its own file so that work on one does not touch another:
//   engine-process.ts  starts the native engine and passes its conversation to the page
//   storage.ts         reads and writes projects in the library
//   skills-build.ts    watches the library's skills and builds them for the page
//   ai-bridge.ts       runs the Codex app-server and hands it the app's tools
import { app, BrowserWindow, ipcMain } from 'electron';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { register as registerAi } from './ai-bridge.ts';
import { register as registerEngine } from './engine-process.ts';
import { register as registerSamples } from './samples.ts';
import { register as registerSkills } from './skills-build.ts';
import { register as registerStorage } from './storage.ts';
import { register as registerVoice } from './voice.ts';
import type { HostContext } from './context.ts';

let window: BrowserWindow | null = null;

const context: HostContext = {
  ipcMain,
  window: () => window,
  paths: {
    repo: app.getAppPath(),
    library: process.env.LIBRARY_DIR ?? join(homedir(), 'codex-hackathon-2026-library'),
  },
};

async function open(): Promise<void> {
  window = new BrowserWindow({
    width: 1440,
    height: 900,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  window.on('closed', () => {
    window = null;
  });
  const url = process.env.APP_URL;
  if (url) await window.loadURL(url);
  else await window.loadFile(join(context.paths.repo, 'dist/index.html'));
}

void app.whenReady().then(async () => {
  registerEngine(context);
  registerStorage(context);
  app.once('will-quit', registerSamples(context));
  registerSkills(context);
  registerAi(context);
  registerVoice(context);
  await open();
});

app.on('window-all-closed', () => app.quit());
