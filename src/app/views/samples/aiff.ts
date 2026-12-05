// Decode integer PCM when Web Audio lacks an AIFF codec. COMM describes the interleaved
// sample frames; SSND can start after alignment bytes and other optional chunks.
function fourCC(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  );
}

function readPcm(view: DataView, offset: number, width: number, little: boolean): number {
  if (width === 1) return view.getInt8(offset) / 128;
  if (width === 2) return view.getInt16(offset, little) / 32768;
  if (width === 4) return view.getInt32(offset, little) / 2147483648;
  const high = view.getInt8(offset + (little ? 2 : 0));
  const middle = view.getUint8(offset + 1);
  const low = view.getUint8(offset + (little ? 0 : 2));
  return ((high << 16) | (middle << 8) | low) / 8388608;
}

export function decodePcmAiff(bytes: Uint8Array) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (v.byteLength < 12 || fourCC(v, 0) !== 'FORM') return null;
  const form = fourCC(v, 8);
  if (form !== 'AIFF' && form !== 'AIFC') return null;
  const end = 8 + v.getUint32(4);
  if (end > v.byteLength) return null;
  let count = 0;
  let frames = 0;
  let width = 0;
  let sampleRate = 0;
  let little = false;
  let soundStart = 0;
  let soundEnd = 0;
  for (let chunk = 12; chunk + 8 <= end;) {
    const type = fourCC(v, chunk);
    const size = v.getUint32(chunk + 4);
    const data = chunk + 8;
    if (data + size > end) return null;
    if (type === 'COMM') {
      if (size < (form === 'AIFC' ? 22 : 18)) return null;
      count = v.getUint16(data);
      frames = v.getUint32(data + 2);
      width = v.getUint16(data + 6) / 8;
      if (![1, 2, 3, 4].includes(width)) return null;
      // AIFF's 80-bit extended float has an explicit integer bit.
      const exponent = v.getUint16(data + 8);
      if (!exponent || exponent >= 0x7fff) return null;
      const mantissa = v.getUint32(data + 10) + v.getUint32(data + 14) / 2 ** 32;
      sampleRate = mantissa * 2 ** (exponent - 16383 - 31);
      if (form === 'AIFC') {
        const codec = fourCC(v, data + 18);
        if (!['NONE', 'twos', 'sowt'].includes(codec)) return null;
        little = codec === 'sowt';
      }
    } else if (type === 'SSND') {
      if (size < 8) return null;
      soundStart = data + 8 + v.getUint32(data);
      soundEnd = data + size;
    }
    chunk = data + size + (size % 2);
  }
  if (!count || count > 32 || !frames || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    return null;
  }
  if (!soundStart || frames * count * width > soundEnd - soundStart) return null;
  const channels = Array.from({ length: count }, () => new Float32Array(frames));
  let offset = soundStart;
  for (let frame = 0; frame < frames; frame++) {
    for (const channel of channels) {
      channel[frame] = readPcm(v, offset, width, little);
      offset += width;
    }
  }
  return { sampleRate, channels };
}

export async function decodeSampleForPreview(context: BaseAudioContext, bytes: Uint8Array) {
  try {
    // decodeAudioData takes ownership of its input buffer, including on rejection.
    return await context.decodeAudioData(new Uint8Array(bytes).buffer);
  } catch (reason) {
    const pcm = decodePcmAiff(bytes);
    if (!pcm) throw reason;
    const buffer = context.createBuffer(
      pcm.channels.length,
      pcm.channels[0]!.length,
      pcm.sampleRate,
    );
    pcm.channels.forEach((channel, index) => buffer.copyToChannel(channel, index));
    return buffer;
  }
}
