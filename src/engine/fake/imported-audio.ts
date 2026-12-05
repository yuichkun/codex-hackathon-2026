// Renderer-local association between the native host's resolved paths and bytes the user
// already supplied to importAudio. A path is an identifier here, never a filesystem request.
const storagePaths = new Map<string, WeakRef<Blob>>();

export function registerStorageAudioPath(path: string, imported?: Blob): void {
  // The storage instance owns the bytes. A second engine or a closed project need not retain a copy.
  if (imported) storagePaths.set(path, new WeakRef(imported));
  else storagePaths.delete(path);
}

export async function readSampleBytes(file: string): Promise<ArrayBuffer> {
  const imported = storagePaths.get(file)?.deref();
  if (imported) return imported.arrayBuffer();

  // A bare absolute path in PlanAudio denotes a native file. Forwarding it to the page
  // origin would disclose the path and fetch the dev server's HTML instead of the recording.
  if (file.startsWith('/') || file.includes('\\') || /^[a-z]:/i.test(file)) {
    throw new Error(
      'This recording is unavailable in the page. Import the audio again and use the new project reference.',
    );
  }
  const url = new URL(file, globalThis.location?.href ?? 'http://localhost/');
  if (!['http:', 'https:', 'blob:', 'data:'].includes(url.protocol)) {
    throw new Error('Import local audio before playing it in the stand-in engine.');
  }
  const response = await fetch(file);
  if (!response.ok) throw new Error(`Could not load audio (HTTP ${response.status}): ${file}`);
  return response.arrayBuffer();
}
