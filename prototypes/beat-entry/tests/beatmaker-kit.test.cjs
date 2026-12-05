const test = require('node:test');
const assert = require('node:assert/strict');
const {crc32, deflateRawSync} = require('node:zlib');
globalThis.window = {};
require('../beatmaker-kit.js');
const {read} = window.beatmakerKit;
delete globalThis.window;

// Synthetic ZIP writer. Some Beatmaker exports defer sizes to data descriptors.
function zip(entries) {
  const records = [], directory = [];
  let offset = 0;
  for (const {name, data, method = 8, descriptor = false, wrongCrc = false, declaredSize} of entries) {
    const path = Buffer.from(name);
    const bytes = Buffer.from(data);
    const packed = method === 8 ? deflateRawSync(bytes) : bytes;
    const crc = crc32(bytes) ^ Number(wrongCrc);
    const size = declaredSize ?? bytes.length;
    const local = Buffer.alloc(30), central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(descriptor ? 8 : 0, 6);
    local.writeUInt16LE(method, 8);
    const lengths = Buffer.alloc(12);
    lengths.writeUInt32LE(crc >>> 0, 0);
    lengths.writeUInt32LE(packed.length, 4);
    lengths.writeUInt32LE(size, 8);
    if (!descriptor) lengths.copy(local, 14);
    local.writeUInt16LE(path.length, 26);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(descriptor ? 8 : 0, 8);
    central.writeUInt16LE(method, 10);
    lengths.copy(central, 16);
    central.writeUInt16LE(path.length, 28);
    central.writeUInt32LE(offset, 42);
    const record = Buffer.concat(descriptor ? [local, path, packed, lengths] : [local, path, packed]);
    records.push(record);
    directory.push(central, path);
    offset += record.length;
  }
  const cd = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Blob([...records, cd, end]);
}

const labels = ['kick', 'clap', 'closed-hat', 'shaker', 'perc', 'synth', 'ride', '808'];
function fixture(changePreset = () => {}) {
  const mappings = labels.map((label, i) => ({
    index: i + 1, sample: {path: 'samples/' + label + '.wav', start: i === 2 ? .1 : 0, end: i === 4 ? .6 : 1}
  }));
  const sounds = labels.map((label, i) => ({index: i + 1, volume: i / 8}));
  const entries = mappings.map(({index, sample}) => {
    const data = Buffer.alloc(46);
    data.write('RIFF'); data.writeUInt32LE(38, 4); data.write('WAVEfmt ', 8);
    data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
    data.writeUInt32LE(44100, 24); data.writeUInt32LE(88200, 28);
    data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34); data.write('data', 36);
    data.writeUInt32LE(2, 40); data.writeInt16LE(index * 128, 44);
    return {name: 'kit/' + sample.path, data, method: index % 2 ? 0 : 8, descriptor: index % 3 === 0};
  });
  const preset = {mappings: mappings.reverse(), sounds};
  changePreset(preset);
  entries.unshift({name: 'kit/preset.json', data: JSON.stringify(preset), descriptor: true});
  entries.push({name: '__MACOSX/kit/._preset.json', data: 'irrelevant'});
  return entries;
}

test('returns complete pad-indexed WAVs, trim and linear gain from nested stored/deflated entries', async () => {
  const files = fixture();
  const voices = await read(zip(files));
  assert.deepEqual(voices.map(v => [v.note,v.name]), [
    [36,'Kick'],[38,'Clap'],[42,'Closed Hat'],[46,'Shaker'],[39,'Percussion'],[50,'Synth'],[51,'Ride'],[45,'808']
  ]);
  for (const [i, voice] of voices.entries()) {
    assert.ok(voice.bytes instanceof ArrayBuffer);
    assert.deepEqual(Buffer.from(voice.bytes), files[i + 1].data);
    assert.deepEqual([voice.start, voice.end, voice.volume], [i === 2 ? .1 : 0, i === 4 ? .6 : 1, i / 8]);
  }
});

test('rejects incompatible pad roles, missing samples, invalid indices and trim/gain before activating any voice', async () => {
  const check = async (edit, message) => assert.rejects(read(zip(fixture(edit))), message);
  await check(p => p.mappings[0].sample.path = 'samples/kick.wav', /pad layout/);
  await check(p => p.mappings[5].sample.path = 'samples/open_hihat.wav', /pad layout/);
  await check(p => p.mappings[0].sample.path = 'samples/missing-808.wav', /missing/);
  await check(p => p.mappings[0].sample.path = '../samples/808.wav', /invalid file path/);
  await check(p => p.mappings[0].index = 7, /eight numbered pads/);
  await check(p => p.sounds.pop(), /eight numbered pads/);
  await check(p => p.sounds[1].volume = -1, /volume/);
  await check(p => p.mappings[3].sample.end = 0, /trim/);
});

test('rejects bad archives and ambiguous presets without exposing content in errors', async () => {
  const files = fixture();
  await assert.rejects(read(zip([...files, files[0]])), /duplicate filenames/);
  await assert.rejects(read(zip([...files, {name:'another.json',data:'{}'}])), /single kit preset/);
  await assert.rejects(read(zip([...files, {name:'../unsafe',data:'x'}])), /invalid file path/);
  await assert.rejects(read(zip([{...files[0], data:'bad JSON'}])), /could not be read/);
  await assert.rejects(read(zip([{...files[0], method:99}])), /unsupported compression/);
  await assert.rejects(read(zip(files.map((f,i) => i === 2 ? {...f, wrongCrc:true} : f))), /damaged/);
  await assert.rejects(read(zip(files.map((f,i) => i === 2 ? {...f, data:'invalid'} : f))), /not a WAV/);
  await assert.rejects(read(zip(files.map((f,i) => i === 2 ? {...f, declaredSize:2} : f))), /incomplete or invalid/);
  await assert.rejects(read(zip(files.map((f,i) => i === 2 ? {...f, declaredSize:13 * 1024 * 1024} : f))), /supported size/);
  await assert.rejects(read(new Blob([Buffer.alloc(32)])), /incomplete or invalid/);
  await assert.rejects(read({size:65 * 1024 * 1024, arrayBuffer(){ throw Error('should not read'); }}), /64 MiB/);
});
