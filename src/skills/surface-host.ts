// Bootstrap for the opaque-origin iframe. The caller serializes this function into srcdoc,
// so all runtime dependencies belong inside the function; only types may be imported here.
import type { Controls, Skill, SkillContext, SkillOutput, SurfaceKit, Values } from './kit.ts';

type SurfaceValues = Values<Controls>;
type Size = SurfaceKit<Controls>['size'];
interface State {
  values: SurfaceValues;
  context: SkillContext;
  size: Size;
}
type Response =
  | ({ type: 'state' } & State)
  | { type: 'previewResult'; id: number; output: SkillOutput }
  | { type: 'previewError'; id: number; message: string }
  | { type: 'ping' }
  | { type: 'dispose' };

export function startSurfaceHost(): void {
  window.addEventListener('message', mount);

  async function mount(event: MessageEvent) {
    if (event.source !== window.parent || event.data?.type !== 'mount') return;
    if (event.ports.length !== 1 || typeof event.data.code !== 'string') return;
    const port = event.ports[0]!;
    window.removeEventListener('message', mount);
    let { values, context, size } = event.data as State;
    const changed = new Set<(value: SurfaceValues) => void>();
    const resized = new Set<(value: Size) => void>();
    const pending = new Map<
      number,
      { resolve(output: SkillOutput): void; reject(error: Error): void }
    >();
    let nextId = 0;
    let active = true;
    let cleanup: (() => void) | void;

    function dispose() {
      if (!active) return;
      active = false;
      window.removeEventListener('pagehide', dispose);
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
      port.close();
      for (const request of pending.values()) request.reject(new Error('Skill surface closed.'));
      pending.clear();
      changed.clear();
      resized.clear();
      cleanup?.();
    }

    function fail(error: unknown) {
      if (!active) return;
      port.postMessage({
        type: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
      dispose();
    }

    function onError(event: ErrorEvent) {
      event.preventDefault();
      fail(event.error ?? event.message);
    }

    function onRejection(event: PromiseRejectionEvent) {
      event.preventDefault();
      fail(event.reason);
    }

    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    window.addEventListener('pagehide', dispose);
    port.addEventListener('close', dispose);
    port.onmessageerror = () => fail(new Error('Could not read a surface message.'));
    port.onmessage = ({ data }: MessageEvent<Response>) => {
      if (!active) return;
      if (data.type === 'dispose') {
        dispose();
      } else if (data.type === 'ping') {
        port.postMessage({ type: 'pong' });
      } else if (data.type === 'state') {
        const next = data.values;
        const keys = Object.keys(next);
        const didChange =
          Object.keys(values).length !== keys.length ||
          keys.some(
            (key) =>
              !Object.hasOwn(values, key) ||
              JSON.stringify(values[key]) !== JSON.stringify(next[key]),
          );
        const didResize = data.size.width !== size.width || data.size.height !== size.height;
        values = next;
        context = data.context;
        size = data.size;
        if (didChange) for (const listener of changed) listener(values);
        if (didResize) for (const listener of resized) listener(size);
      } else if (data.type === 'previewResult' || data.type === 'previewError') {
        const request = pending.get(data.id);
        if (!request) return;
        pending.delete(data.id);
        if (data.type === 'previewResult') request.resolve(data.output);
        else request.reject(new Error(data.message));
      }
    };
    const kit: SurfaceKit<Controls> = {
      get values() {
        return values;
      },
      get context() {
        return context;
      },
      get size() {
        return size;
      },
      set(patch, options) {
        if (active) port.postMessage({ type: 'set', patch, live: options?.live === true });
      },
      commit() {
        if (active) port.postMessage({ type: 'commit' });
      },
      onChange(listener) {
        changed.add(listener);
        return () => changed.delete(listener);
      },
      onResize(listener) {
        resized.add(listener);
        return () => resized.delete(listener);
      },
      preview(patch) {
        if (!active) return Promise.reject(new Error('Skill surface closed.'));
        return new Promise((resolve, reject) => {
          const id = ++nextId;
          port.postMessage({ type: 'preview', patch, id });
          pending.set(id, { resolve, reject });
        });
      },
      audition(output) {
        if (active) port.postMessage({ type: 'audition', output });
      },
    };

    const moduleUrl = (source: string) =>
      URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    const url = moduleUrl(event.data.code);
    // Keep the native import inside the sandbox. Vite rewrites import expressions in TS
    // into calls to bundler helpers that would be unavailable in the serialized bootstrap.
    const loader = document.createElement('script');
    loader.id = 'surface-module-loader';
    loader.type = 'module';
    loader.src = moduleUrl(
      `document.getElementById("surface-module-loader").receive(import(${JSON.stringify(url)}));`,
    );
    try {
      const module = await new Promise<{ default?: Skill }>((resolve, reject) => {
        Object.assign(loader, { receive: resolve });
        loader.onerror = () => reject(new Error('Could not load the surface module.'));
        document.head.append(loader);
      });
      if (!active) return;
      const root = document.getElementById('surface');
      if (!root || typeof module.default?.surface !== 'function') {
        throw new Error('The skill does not define a custom surface.');
      }
      cleanup = await module.default.surface(root, kit);
      if (active) port.postMessage({ type: 'ready' });
      else cleanup?.();
    } catch (error) {
      fail(error);
    } finally {
      loader.remove();
      URL.revokeObjectURL(loader.src);
      URL.revokeObjectURL(url);
    }
  }
}
