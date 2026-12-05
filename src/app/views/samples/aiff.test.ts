// Generate small stereo PCM fixtures, including AIFF-C byte ordering, alignment and signed 24-bit audio.
import { expect, it } from 'vite-plus/test';
import { decodePcmAiff } from './aiff.ts';

function chunk(type: string, data: Buffer) {
  const out = Buffer.alloc(8 + data.length + (data.length % 2));
  out.write(type);
  out.writeUInt32BE(data.length, 4);
  data.copy(out, 8);
  return out;
}

function fixture(width: number, codec?: string) {
  const common = Buffer.alloc(codec ? 24 : 18);
  common.writeUInt16BE(2);
  common.writeUInt32BE(2, 2);
  common.writeUInt16BE(width * 8, 6);
  common.writeUInt16BE(0x400b, 8);
  common.writeUInt32BE(0xfa000000, 10); // 8 kHz
  if (codec) common.write(codec, 18);

  // SSND starts with the offset and block size. Two alignment bytes precede the samples.
  const sound = Buffer.alloc(10 + 4 * width);
  sound.writeUInt32BE(2);
  const scale = 2 ** (width * 8 - 1);
  [-1, 0.25, -0.5, 0.75].forEach((value, index) => {
    if (codec === 'sowt') sound.writeIntLE(value * scale, 10 + index * width, width);
    else sound.writeIntBE(value * scale, 10 + index * width, width);
  });
  const parts = [Buffer.from(codec ? 'AIFC' : 'AIFF')];
  if (codec) parts.push(chunk('FVER', Buffer.from([0xa2, 0x80, 0x51, 0x40])));
  parts.push(chunk('COMM', common), chunk('ANNO', Buffer.from('x')), chunk('SSND', sound));
  return chunk('FORM', Buffer.concat(parts));
}

it.each([1, 2, 3, 4])('decodes %i-byte signed PCM in AIFF and AIFF-C', (width) => {
  for (const codec of [undefined, 'NONE', 'twos', 'sowt']) {
    const pcm = decodePcmAiff(fixture(width, codec));
    expect(pcm?.sampleRate).toBe(8000);
    expect(pcm?.channels.map((channel) => Array.from(channel))).toEqual([
      [-1, -0.5],
      [0.25, 0.75],
    ]);
  }
});

it('leaves compressed audio and incomplete chunks to the native decoder', () => {
  expect(decodePcmAiff(fixture(2, 'ulaw'))).toBeNull();
  expect(decodePcmAiff(fixture(3).subarray(0, -1))).toBeNull();
  expect(decodePcmAiff(Buffer.from('RIFF'))).toBeNull();
});
