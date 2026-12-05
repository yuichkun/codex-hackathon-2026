// Preview a GM drum performance with the user's original Notorious Kit.
// The shared ZIP reader verifies its WAVs and the player applies its trims and gains.
(() => {
  'use strict';

  // The preset's 45 and 50 are an 808 and a synth. Neither is a GM tom.
  const kitNotes = new Map();
  for (const [pad, notes] of [
    [36, [35, 36]],                     // Kick
    [38, [37, 38, 39, 40]],             // Snares, sidestick and clap use the clap
    [42, [22, 26, 42, 44, 46]],         // Closed, pedal, open and TD-11 hat edges
    [51, [51, 53, 59]],                 // Ride bow, bell and second ride
  ]) {
    for (const note of notes) kitNotes.set(note, pad);
  }

  let selection = 0;
  async function load(input) {
    const choice = ++selection;
    const file = typeof input?.arrayBuffer === 'function'
      ? input
      : input?.length === 1 ? input[0] : null;
    if (!file) throw new Error('Choose the original Notorious Kit ZIP.');
    const entries = await window.beatmakerKit.read(file);
    if (choice !== selection) return false;
    return await window.beatDrums.setKit(entries) && choice === selection;
  }

  function kitNote(note) {
    return kitNotes.get(note) ?? null;
  }

  function schedule(note, velocity, time) {
    const pad = kitNote(note);
    return pad === null ? null : window.beatDrums.schedule(pad, velocity, time);
  }

  window.beatFallbackKit = Object.freeze({
    load,
    enableAudio: () => window.beatDrums.enableAudio(),
    kitNote,
    schedule,
  });
})();
