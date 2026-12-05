const test = require('node:test');
const assert = require('node:assert/strict');
const {crc32, deflateRawSync} = require('node:zlib');
const {createHash} = require('node:crypto');
const {read, zipEntries, portableSha256} = require('../beatmaker-kit.js');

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

// Original identifiers, paired only with synthetic PCM bytes.
const filenames = [
  'BBL_kick_cy_fy_clunk.wav', 'BBL_clap_vintage_wars.wav', 'BBL_hihat_basic_deal.wav', 'BBL_shaker_doggo.wav',
  'BBL_perc_octodoc.wav', 'BBL_synth_quest_Em.wav', 'BBL_cymbal_ride_chili.wav', 'BBL_808_missing_D.wav'
];
function fixture(changePreset = () => {}) {
  const mappings = filenames.map((filename, i) => ({
    index: i + 1, sample: {path: 'samples/' + filename, start: i === 2 ? .1 : 0, end: i === 4 ? .6 : 1}
  }));
  const sounds = filenames.map((filename, i) => ({index: i + 1, volume: i / 8}));
  const entries = mappings.map(({index, sample}) => {
    const data = Buffer.alloc(46);
    data.write('RIFF'); data.writeUInt32LE(38, 4); data.write('WAVEfmt ', 8);
    data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
    data.writeUInt32LE(44100, 24); data.writeUInt32LE(88200, 28);
    data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34); data.write('data', 36);
    data.writeUInt32LE(2, 40); data.writeInt16LE(index * 128, 44);
    return {name: 'kit/' + sample.path, data, method: index % 2 ? 0 : 8, descriptor: index % 3 === 0};
  });
  const preset = {general: {name: 'Cpa_bbl_80_notorious_kit'}, mappings: mappings.reverse(), sounds};
  changePreset(preset);
  entries.unshift({name: 'kit/preset.json', data: JSON.stringify(preset), descriptor: true});
  entries.push({name: '__MACOSX/kit/._preset.json', data: 'irrelevant'});
  return entries;
}

test('extracts all eight synthetic WAVs from stored/deflated records with and without descriptors', async () => {
  const files = fixture();
  const {entries, extract} = zipEntries(new Uint8Array(await zip(files).arrayBuffer()));
  assert.equal(entries.size, filenames.length + 1);
  for (const file of files.slice(1, 9)) {
    const bytes = await extract(entries.get(file.name), 1024);
    assert.deepEqual(Buffer.from(bytes), file.data);
  }
  // Correct filenames and intact CRCs cannot make unrelated audio pass.
  await assert.rejects(read(zip(files)), /WAV differs from the original Notorious Kit/);
});

test('WebKit fallback agrees with SHA-256 across single/multiple blocks and padding boundaries', () => {
  for (const length of [0, 1, 46, 55, 56, 63, 64, 65, 119, 120, 2048, 98231]) {
    const bytes = Buffer.from(Array.from({length}, (_, i) => (i * 13 + 7) % 256));
    assert.equal(portableSha256(bytes), createHash('sha256').update(bytes).digest('hex'));
  }
});

test('rejects incompatible pad roles, missing samples, invalid indices and trim/gain before activating any voice', async () => {
  const check = async (edit, message) => assert.rejects(read(zip(fixture(edit))), message);
  await check(p => p.general.name = 'other_kit', /Choose the original Notorious Kit/);
  await check(p => p.mappings[0].sample.path = 'samples/' + filenames[0], /original Notorious Kit sample/);
  await check(p => p.mappings[5].sample.path = 'samples/open_hihat.wav', /original Notorious Kit sample/);
  await check(p => p.mappings[0].sample.path = 'missing/' + filenames[7], /missing/);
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
  await assert.rejects(read(zip(files.map((f,i) => i === 1 ? {...f, wrongCrc:true} : f))), /damaged/);
  await assert.rejects(read(zip(files.map((f,i) => i === 1 ? {...f, data:'invalid'} : f))), /not a WAV/);
  await assert.rejects(read(zip(files.map((f,i) => i === 1 ? {...f, declaredSize:2} : f))), /incomplete or invalid/);
  await assert.rejects(read(zip(files.map((f,i) => i === 1 ? {...f, declaredSize:13 * 1024 * 1024} : f))), /supported size/);
  await assert.rejects(read(new Blob([Buffer.alloc(32)])), /incomplete or invalid/);
  await assert.rejects(read({size:65 * 1024 * 1024, arrayBuffer(){ throw Error('should not read'); }}), /64 MiB/);
});
