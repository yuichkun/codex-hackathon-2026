(() => {
  'use strict';

  // Groove MIDI Dataset 1.0.0, Google LLC, CC BY 4.0. Only locators are shipped.
  // https://magenta.withgoogle.com/datasets/groove
  const archiveUrl = 'https://storage.googleapis.com/magentadata/datasets/groove/groove-v1.0.0-midionly.zip';
  const archiveHash = '651cbc524ffb891be1a3e46d89dc82a1cecb09a57c748c7b45b844c4841dcc1e';
  // Each row identifies one original MIDI file, its raw DEFLATE byte range, and a zero-based bar.
  const entries = [
    ["groove/drummer2/session2/6_rock_130_beat_4-4.mid", 2219990, 952, 1, "beat"],
    ["groove/drummer7/session3/23_pop-soft_83_beat_4-4.mid", 1832752, 2310, 5, "beat"],
    ["groove/drummer7/session2/54_soul-motown_148_beat_4-4.mid", 1872627, 6820, 53, "beat"],
    ["groove/drummer8/session1/6_funk_80_beat_4-4.mid", 462971, 6287, 3, "beat"],
    ["groove/drummer3/session2/32_hiphop_92_beat_4-4.mid", 3022040, 439, 1, "beat"],
    ["groove/drummer1/session3/6_dance-disco_120_beat_4-4.mid", 715929, 14093, 16, "beat"],
    ["groove/drummer5/session2/6_neworleans-secondline_99_beat_4-4.mid", 2478439, 20819, 48, "beat"],
    ["groove/drummer1/session1/184_reggae_78_beat_4-4.mid", 1309537, 3937, 10, "beat"],
    ["groove/drummer5/session1/5_latin-brazilian-samba_89_beat_4-4.mid", 2651599, 18528, 19, "beat"],
    ["groove/drummer8/session1/20_rock-shuffle_112_beat_4-4.mid", 497006, 6529, 29, "beat"],
    ["groove/drummer10/session1/9_jazz-swing_110_beat_4-4.mid", 2108479, 6620, 28, "beat"],
    ["groove/drummer1/session2/32_punk_140_beat_4-4.mid", 1045692, 10113, 37, "beat"],
    ["groove/drummer1/session2/194_rock_115_fill_4-4.mid", 985508, 231, 0, "fill"],
    ["groove/drummer7/session2/130_hiphop_140_fill_4-4.mid", 1880797, 270, 0, "fill"],
    ["groove/drummer7/session3/61_funk_112_fill_4-4.mid", 1654787, 315, 0, "fill"],
    ["groove/drummer1/session1/15_jazz-funk_116_fill_4-4.mid", 1226299, 171, 0, "fill"],
    ["groove/drummer7/session3/158_soul_98_fill_4-4.mid", 1679396, 322, 0, "fill"],
    ["groove/drummer1/session1/227_rock-halftime_140_fill_4-4.mid", 1628586, 506, 0, "fill"],
    ["groove/drummer1/session2/59_punk_128_fill_4-4.mid", 984365, 194, 0, "fill"],
    ["groove/drummer7/session3/89_neworleans-funk_93_fill_4-4.mid", 1720834, 440, 1, "fill"]
  ];

  async function downloadArchive() {
    const response = await fetch(archiveUrl, { credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!response.ok) throw new Error('Groove MIDI Dataset HTTP ' + response.status);
    return response.arrayBuffer();
  }

  // The same checksum and bar locators apply to an official download and a locally selected ZIP.
  window.loadGrooveExamples = async function loadGrooveExamples({ file, sourceBars = false } = {}) {
    if (file && file.size > 4_000_000) throw new Error('Choose the Groove MIDI-only ZIP (under 4 MB).');
    const zip = file ? await file.arrayBuffer() : await downloadArchive();
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', zip));
    const hash = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
    if (hash !== archiveHash) throw new Error('Groove MIDI archive checksum mismatch');

    return Promise.all(entries.map(async ([name, start, size, bar, kind]) => {
      const compressed = new Blob([new Uint8Array(zip, start, size)]);
      const inflated = compressed.stream().pipeThrough(new DecompressionStream('deflate-raw'));
      const midi = await new Response(inflated).arrayBuffer();
      const parser = sourceBars ? window.beatPerformances.parseSourceBars : window.beatPerformances.parseMidi;
      const patterns = parser(midi, { name, kind });
      const phrase = patterns.find(pattern => pattern.bar === bar);
      if (!phrase) throw new Error('Missing performed bar: ' + name);
      return phrase;
    }));
  };
})();
