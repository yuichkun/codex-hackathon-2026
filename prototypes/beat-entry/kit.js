(() => {
  'use strict';
  // Display order for the step sequencer, editor, and miniature piano rolls.
  window.beatKit = Object.freeze([
    {note: 51, name: 'Ride', file: 'ride.wav', shelfHz: 5200},
    {note: 46, name: 'Open Hat', file: 'open-hat.wav', shelfHz: 6200},
    {note: 42, name: 'Closed Hat', file: 'hat.wav', softFile: 'soft-hat.wav', shelfHz: 6500},
    {note: 50, name: 'High Tom', file: 'high-tom.wav', shelfHz: 720},
    {note: 45, name: 'Low Tom', file: 'low-tom.wav', shelfHz: 390},
    {note: 39, name: 'Clap', file: 'clap.wav', shelfHz: 2200},
    {note: 38, name: 'Snare', file: 'snare.wav', softFile: 'soft-snare.wav', shelfHz: 1800},
    {note: 36, name: 'Kick', file: 'kick.wav', shelfHz: 140}
  ].map(Object.freeze));
})();
