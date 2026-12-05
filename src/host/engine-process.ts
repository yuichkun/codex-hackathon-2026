// Starts the native engine (engine/dist/) as a child process, speaks engine/protocol.ts with it over a local socket, and passes commands and events between it and the page on CHANNELS.engineCommand and CHANNELS.engineEvent.
// Not written yet: this file is the place for it. See the task on the board for the details.
import type { HostContext } from './context.ts';

export function register(_context: HostContext): void {}
