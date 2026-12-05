// The Mac app's Node side (Electron main process). It opens the window and starts one module
// per area. Each area lives in its own file so that work on one does not touch another:
//   engine-process.ts  starts the native engine and passes its conversation to the page
//   storage.ts         reads and writes projects in the library
//   generate.ts        generates audio for a project
//   skills-build.ts    watches the library's skills and builds them for the page
//   ai-bridge.ts       runs the Codex app-server and hands it the app's tools
import { app, BrowserWindow, ipcMain } from 'electron';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { register as registerAi } from './ai-bridge.ts';
import { register as registerEngine } from './engine-process.ts';
import { register as registerGenerate, takeFalProvider } from './generate.ts';
import { register as registerSamples } from './samples.ts';
import { register as registerSkills } from './skills-build.ts';
import { register as registerStorage } from './storage.ts';
import { register as registerVoice } from './voice.ts';
import type { HostContext } from './context.ts';

let window: BrowserWindow | null = null;
const generateAudio = takeFalProvider(process.env);

const context: HostContext = {
  ipcMain,
  window: () => window,
  paths: {
    repo: app.getAppPath(),
    library: process.env.LIBRARY_DIR ?? join(homedir(), 'codex-hackathon-2026-library'),
  },
};

const editorUrl = new URL(
  process.env.APP_URL || pathToFileURL(join(context.paths.repo, 'dist/index.html')),
);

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
  await window.loadURL(editorUrl.href);
}

void app.whenReady().then(async () => {
  registerEngine(context);
  const isCurrentProject = registerStorage(context);
  // A top-level navigation can keep the same webContents. Its new page must not inherit
  // the editor's permission to send a generation request.
  registerGenerate(
    context,
    (sender, project) =>
      sender.getURL().split('#')[0] === editorUrl.href.split('#')[0] &&
      isCurrentProject(sender, project),
    generateAudio,
  );
  app.once('will-quit', registerSamples(context));
  registerSkills(context);
  registerAi(context);
  registerVoice(context);
  await open();
});

app.on('window-all-closed', () => app.quit());
