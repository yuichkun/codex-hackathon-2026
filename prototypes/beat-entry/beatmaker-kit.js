(() => {
  'use strict';

  // This is the eight-pad Beatmaker layout supported by this sequencer.
  const pads = [
    [36, 'Kick', /\bkick\b/],
    [38, 'Clap', /\bclap\b/],
    [42, 'Closed Hat', /\b(hi ?hat|closed hat)\b/],
    [46, 'Shaker', /\bshaker\b/],
    [39, 'Percussion', /\bperc(ussion)?\b/],
    [50, 'Synth', /\bsynth\b/],
    [51, 'Ride', /\bride\b/],
    [45, '808', /\b808\b/]
  ];
  const MiB = 1024 * 1024;
  const maxArchive = 64 * MiB;
  const maxSample = 12 * MiB;
  const maxManifest = 512 * 1024;
  const text = new TextDecoder('utf-8', {fatal: true});

  class KitError extends Error {}

  function requireKit(ok, message) {
    if (!ok) throw new KitError(message);
  }

  function checkPath(path) {
    requireKit(typeof path === 'string' && path.length > 0 && path.length <= 1024 &&
      !/[\\:\u0000-\u001f\u007f]/.test(path) &&
      path.split('/').every(part => part && part !== '.' && part !== '..'), 'The kit contains an invalid file path.');
    return path;
  }

  const crcTable = Uint32Array.from({length: 256}, (_, byte) => {
    let crc = byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    return crc;
  });

  function checksum(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
    return (crc ^ 0xffffffff) >>> 0;
  }

  function zipEntries(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const u16 = at => view.getUint16(at, true);
    const u32 = at => view.getUint32(at, true);
    const invalid = 'The ZIP file is incomplete or invalid.';
    // Read the central directory so entries that use a trailing data descriptor
    // (and thus have zero sizes in their local header) are supported.
    let end = bytes.length - 22;
    const earliest = Math.max(0, end - 65535);
    while (end >= earliest && !(u32(end) === 0x06054b50 && end + 22 + u16(end + 20) === bytes.length)) end--;
    requireKit(end >= earliest, invalid);
    const count = u16(end + 10);
    const central = u32(end + 16);
    requireKit(u16(end + 4) === 0 && u16(end + 6) === 0 && u16(end + 8) === count &&
      count <= 256 && central + u32(end + 12) === end, invalid);

    const entries = new Map();
    let at = central;
    for (let i = 0; i < count; i++) {
      requireKit(at + 46 <= end && u32(at) === 0x02014b50 && u16(at + 34) === 0, invalid);
      const nameSize = u16(at + 28);
      const next = at + 46 + nameSize + u16(at + 30) + u16(at + 32);
      requireKit(nameSize <= 1024 && next <= end, invalid);
      const name = text.decode(bytes.subarray(at + 46, at + 46 + nameSize));
      checkPath(name.endsWith('/') ? name.slice(0, -1) : name);
      if (!name.endsWith('/') && !name.split('/').some(part => part.startsWith('.') || part === '__MACOSX')) {
        requireKit(!entries.has(name), 'The kit contains duplicate filenames.');
        entries.set(name, {
          name, flags: u16(at + 8), method: u16(at + 10), crc: u32(at + 16),
          packed: u32(at + 20), size: u32(at + 24), local: u32(at + 42)
        });
      }
      at = next;
    }
    requireKit(at === end, invalid);

    async function extract(entry, limit) {
      const {flags, method, packed, size, local} = entry;
      requireKit(size > 0 && size <= limit, 'A kit file is empty or exceeds the supported size.');
      requireKit(!(flags & ~0x80e) && (method === 0 || method === 8), 'This ZIP uses unsupported compression or encryption.');
      requireKit(local + 30 <= central && u32(local) === 0x04034b50 &&
        u16(local + 6) === flags && u16(local + 8) === method, invalid);
      const nameEnd = local + 30 + u16(local + 26);
      const start = nameEnd + u16(local + 28);
      requireKit(start + packed <= central && text.decode(bytes.subarray(local + 30, nameEnd)) === entry.name, invalid);
      if (!(flags & 8)) requireKit(u32(local + 14) === entry.crc && u32(local + 18) === packed &&
        u32(local + 22) === size, invalid);
      const compressed = bytes.subarray(start, start + packed);
      let output;
      if (method === 0) {
        requireKit(size === packed, invalid);
        output = compressed.slice();
      } else {
        let inflater;
        try {
          inflater = new DecompressionStream('deflate-raw');
        } catch {
          throw new KitError('This browser cannot decompress this ZIP.');
        }
        const reader = new Blob([compressed]).stream().pipeThrough(inflater).getReader();
        output = new Uint8Array(size);
        let written = 0;
        try {
          for (;;) {
            const {value, done} = await reader.read();
            if (done) break;
            requireKit(written + value.length <= size, invalid);
            output.set(value, written);
            written += value.length;
          }
          requireKit(written === size, invalid);
        } catch (error) {
          await reader.cancel().catch(() => {});
          throw error;
        } finally {
          reader.releaseLock();
        }
      }
      requireKit(checksum(output) === entry.crc, 'A file in the ZIP is damaged.');
      return output;
    }
    return {entries, extract};
  }

  function byPad(items) {
    const invalid = 'Choose a Beatmaker preset with eight numbered pads.';
    requireKit(Array.isArray(items) && items.length === pads.length, invalid);
    const slots = new Map();
    for (const item of items) {
      const index = item?.index;
      requireKit(Number.isInteger(index) && index >= 1 && index <= pads.length && !slots.has(index), invalid);
      slots.set(index, item);
    }
    return slots;
  }

  const fraction = value => Number.isFinite(value) && value >= 0 && value <= 1;

  async function readArchive(file) {
    requireKit(file && typeof file.arrayBuffer === 'function' && file.size >= 22 && file.size <= maxArchive,
      'Choose a Beatmaker kit ZIP of 64 MiB or less.');
    const archive = new Uint8Array(await file.arrayBuffer());
    requireKit(archive.length === file.size, 'The ZIP could not be read.');
    const {entries, extract} = zipEntries(archive);
    const manifests = [...entries.values()].filter(entry => /\.json$/i.test(entry.name));
    requireKit(manifests.length === 1, 'Choose a ZIP containing a single kit preset JSON.');
    const manifest = manifests[0];
    const preset = JSON.parse(text.decode(await extract(manifest, maxManifest)));
    const folder = manifest.name.slice(0, manifest.name.lastIndexOf('/') + 1);
    const mappings = byPad(preset?.mappings);
    const sounds = byPad(preset?.sounds);
    let total = 0;
    const samples = pads.map(([note, name, role], index) => {
      const sample = mappings.get(index + 1).sample;
      const path = checkPath(sample?.path);
      const label = path.split('/').pop().toLowerCase().replace(/\.wav$/, '').replace(/[^a-z0-9]+/g, ' ');
      requireKit(/\.wav$/i.test(path) && role.test(label) && pads.filter(([, , r]) => r.test(label)).length === 1 &&
        !(note === 42 && /\bopen(ed)?\b/.test(label)), 'The preset uses an unsupported pad layout.');
      const entry = entries.get(folder + path);
      requireKit(entry, 'A WAV referenced by the preset is missing.');
      const {start, end} = sample;
      const {volume} = sounds.get(index + 1);
      requireKit(fraction(start) && fraction(end) && start < end && fraction(volume), 'The preset contains an invalid sample trim or volume.');
      total += entry.size;
      return {entry, note, name, start, end, volume};
    });
    requireKit(total <= maxArchive, 'The expanded kit exceeds the supported size.');

    const result = [];
    for (const {entry, ...sample} of samples) {
      const bytes = await extract(entry, maxSample);
      const wav = new DataView(bytes.buffer);
      requireKit(bytes.length >= 12 && wav.getUint32(0) === 0x52494646 && wav.getUint32(8) === 0x57415645,
        'A sample in the preset is not a WAV file.');
      result.push({...sample, bytes: bytes.buffer});
    }
    return result;
  }

  async function read(file) {
    try {
      return await readArchive(file);
    } catch (error) {
      if (error instanceof KitError) throw error;
      throw new KitError('The kit ZIP or its preset JSON could not be read.');
    }
  }

  window.beatmakerKit = Object.freeze({read});
})();
