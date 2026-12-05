import type { BrowserWindow, IpcMain } from 'electron';

/** What every module of the Node side gets. */
export interface HostContext {
  ipcMain: IpcMain;
  /** The app's window, or null while there is none. Send to the page with window()?.webContents.send(channel, …). */
  window: () => BrowserWindow | null;
  paths: {
    /** The repository (the app's own files; the engine binary is under engine/dist/). */
    repo: string;
    /** The library: <library>/skills/<name>/ and <library>/projects/<name>/. Outside the repository. */
    library: string;
  };
}
