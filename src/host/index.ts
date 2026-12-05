// The page asks for its host here and nowhere else.
import type { HostApi } from './api.ts';
import { createBrowserHost } from './browser.ts';
import { createElectronHost } from './electron-client.ts';

let host: HostApi | undefined;

/** The host this page runs in: the Mac app when its bridge is there, otherwise the browser host. */
export function getHost(): HostApi {
  host ??= window.hostBridge ? createElectronHost(window.hostBridge) : createBrowserHost();
  return host;
}
