(() => {
  'use strict';

  // Fingerprints identify the original WAV bytes independently of how the ZIP was packed.
  const presetName = 'Cpa_bbl_80_notorious_kit';
  const pads = [
    [36, 'Kick', 'BBL_kick_cy_fy_clunk.wav',
      'd92172adb87000a83bf42f0c11c5830456393c4d952c69b5a9953b6404436b35'],
    [38, 'Clap', 'BBL_clap_vintage_wars.wav',
      '2fd3afffab3517a1c2cc72a1ad1dc47d9057edc7a317069c20e3595adac589d8'],
    [42, 'Closed Hat', 'BBL_hihat_basic_deal.wav',
      '3c7c8f1e66afd128c5926bc7c99056a8ad1467cd1a1d11931b2046451f67ae31'],
    [46, 'Shaker', 'BBL_shaker_doggo.wav',
      'a669123a549414f2f9ad8b4b4d45c1f2178348417e54b79e1904e380613fda2c'],
    [39, 'Percussion', 'BBL_perc_octodoc.wav',
      '1c140fd966ecc3c1d50249cf86fc9401c98ca66c570ab586f57e7a887949d5e1'],
    [50, 'Synth', 'BBL_synth_quest_Em.wav',
      '65dd37eaea8a0fcc8d64f5cec9efd0a4e887d695b017bc6f5723af973ac697d3'],
    [51, 'Ride', 'BBL_cymbal_ride_chili.wav',
      '31f80c99e42989574ddc55adabf8bbf0e6292fca84aa58be856faf9e84cd2b48'],
    [45, '808', 'BBL_808_missing_D.wav',
      '6561a7d0e704167e8af4f1d9c334c69e6db0863414f2f14b578d9f8a385c6b82']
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

  // Embedded WebKit can expose the JUCE resource scheme without Web Crypto.
  // FIPS 180-4 SHA-256 over one bounded (<= 12 MiB) WAV, in both environments.
  const roundConstants = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);
  const rotate = (word, n) => (word >>> n) | (word << (32 - n));

  function portableSha256(bytes) {
    const padded = new Uint8Array(Math.ceil((bytes.length + 9) / 64) * 64);
    padded.set(bytes);
    padded[bytes.length] = 0x80;
    const view = new DataView(padded.buffer);
    view.setUint32(padded.length - 4, bytes.length * 8);
    const words = new Uint32Array(64);
    const state = new Uint32Array([
      0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
    ]);
    for (let offset = 0; offset < padded.length; offset += 64) {
      for (let i = 0; i < 16; i++) words[i] = view.getUint32(offset + 4 * i);
      for (let i = 16; i < 64; i++) {
        const x = words[i - 15], y = words[i - 2];
        const s0 = rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3);
        const s1 = rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10);
        words[i] = words[i - 16] + s0 + words[i - 7] + s1;
      }
      let [a, b, c, d, e, f, g, h] = state;
      for (let i = 0; i < 64; i++) {
        const t1 = h + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) +
          ((e & f) ^ (~e & g)) + roundConstants[i] + words[i];
        const t2 = (rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c));
        h = g; g = f; f = e; e = (d + t1) >>> 0;
        d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      state[0] += a; state[1] += b; state[2] += c; state[3] += d;
      state[4] += e; state[5] += f; state[6] += g; state[7] += h;
    }
    return Array.from(state, word => word.toString(16).padStart(8, '0')).join('');
  }

  async function sha256(bytes) {
    if (globalThis.crypto?.subtle) {
      try {
        const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes);
        return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
      } catch (error) {
        if (error.name !== 'NotSupportedError' && error.name !== 'SecurityError') throw error;
      }
    }
    return portableSha256(bytes);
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
    requireKit(preset?.general?.name === presetName, 'Choose the original Notorious Kit ZIP.');
    const folder = manifest.name.slice(0, manifest.name.lastIndexOf('/') + 1);
    const mappings = byPad(preset?.mappings);
    const sounds = byPad(preset?.sounds);
    let total = 0;
    const samples = pads.map(([note, name, filename, digest], index) => {
      const sample = mappings.get(index + 1).sample;
      const path = checkPath(sample?.path);
      requireKit(path.split('/').pop() === filename, 'The pad does not reference the original Notorious Kit sample.');
      const entry = entries.get(folder + path);
      requireKit(entry, 'A WAV referenced by the preset is missing.');
      const {start, end} = sample;
      const {volume} = sounds.get(index + 1);
      requireKit(fraction(start) && fraction(end) && start < end && fraction(volume), 'The preset contains an invalid sample trim or volume.');
      total += entry.size;
      return {entry, digest, note, name, start, end, volume};
    });
    requireKit(total <= maxArchive, 'The expanded kit exceeds the supported size.');

    const result = [];
    for (const {entry, digest, ...sample} of samples) {
      const bytes = await extract(entry, maxSample);
      const wav = new DataView(bytes.buffer);
      requireKit(bytes.length >= 12 && wav.getUint32(0) === 0x52494646 && wav.getUint32(8) === 0x57415645,
        'A sample in the preset is not a WAV file.');
      requireKit(await sha256(bytes) === digest, 'A WAV differs from the original Notorious Kit sample.');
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

  if (typeof window !== 'undefined') window.beatmakerKit = Object.freeze({read});
  if (typeof module !== 'undefined' && module.exports) module.exports = {read, zipEntries, portableSha256};
})();
