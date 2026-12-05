(() => {
  'use strict';
  // Display order and MIDI mapping for the Notorious Beatmaker preset.
  window.beatKit = Object.freeze([
    {note: 51, name: 'Ride', shelfHz: 5200},
    {note: 46, name: 'Shaker', shelfHz: 6200},
    {note: 42, name: 'Closed Hat', shelfHz: 6500},
    {note: 50, name: 'Synth', shelfHz: 720},
    {note: 45, name: '808', shelfHz: 390},
    {note: 39, name: 'Percussion', shelfHz: 2200},
    {note: 38, name: 'Clap', shelfHz: 1800},
    {note: 36, name: 'Kick', shelfHz: 140}
  ].map(Object.freeze));
})();
