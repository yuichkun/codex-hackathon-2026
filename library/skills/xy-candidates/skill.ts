// Explore three rhythmic figures from a shared two-dimensional gesture.
// Each audition uses the generated notes without replacing the selected figure.
import { choice, defineSkill, xy, type SkillNote, type SkillOutput } from 'kit';

const figures = [
  { name: 'Anchor', description: 'Root and fifth', intervals: [0, 0, 7, 0] },
  { name: 'Answer', description: 'Offbeat reply', intervals: [12, 7, 4, 2] },
  { name: 'Climb', description: 'Rising arpeggio', intervals: [0, 4, 7, 12] },
];
const scale = [0, 2, 4, 5, 7, 9, 11, 12];
const clamp = (n: number) => Math.max(0, Math.min(1, n));

export default defineSkill({
  title: 'Phrase explorer',
  description:
    'Shape a repeating figure by density and register, then compare three ways of phrasing it.',
  controls: {
    xy: xy({
      label: 'Density and lift',
      axes: ['Density', 'Lift'],
      default: [0.5, 0.5],
      help: 'Move right for more attacks per beat and up for a higher register.',
    }),
    variant: choice({
      label: 'Figure',
      options: figures.map((figure) => figure.name),
      default: 'Anchor',
      help: 'Choose a grounded pulse, a syncopated response, or a climbing arpeggio.',
    }),
  },
  generate({ values, range, context, material }) {
    const figure = figures.find((item) => item.name === values.variant) ?? figures[0]!;
    const [density, lift] = values.xy;
    const subdivisions = 1 + Math.round(clamp(density) * 3);
    const step = context.beatTicks / subdivisions;
    const displacement = figure.name === 'Answer' ? 0.5 : 0;
    const root = 48 + ((material[0]?.[0]?.pitch ?? 60) % 12) + scale[Math.round(clamp(lift) * 7)]!;
    const notes: SkillNote[] = [];
    for (let i = 0; ; i++) {
      const start = Math.round((i + displacement) * step);
      if (start >= range.length) break;
      const length = Math.min(range.length - start, Math.max(1, Math.round(step)));
      notes.push({
        start,
        length,
        lengthOffset: Math.max(1, Math.round(length * 0.7)) - length,
        pitch: root + figure.intervals[i % figure.intervals.length]!,
        velocity: i % subdivisions === 0 ? 100 : 78,
      });
    }
    return { notes, note: `${figure.name} · ${notes.length} notes` };
  },
  surface(root, kit) {
    const doc = root.ownerDocument;
    const shell = doc.createElement('section');
    shell.className = 'explorer';
    shell.innerHTML = `
      <style>
        .explorer { box-sizing: border-box; padding: 12px; display:grid; gap:12px; color:var(--fg,#141414); font:13px var(--font,system-ui,sans-serif); }
        .explorer * { box-sizing:border-box; }
        .explorer button { color:inherit; cursor:pointer; font:inherit; }
        .explorer button:focus-visible { outline:2px solid var(--human,#1d4ed8); outline-offset:2px; }
        .explorer button:disabled { opacity:.5; cursor:default; }
        .explorer .pad-head, .explorer .choices-head { display:flex; align-items:baseline; justify-content:space-between; gap:8px; }
        .explorer h3, .explorer p { margin:0; }
        .explorer h3 { font-size:15px; font-weight:650; }
        .explorer output, .explorer .preview { color:var(--muted,#555); font:11px var(--mono,monospace); }
        .explorer .pad { position:relative; width:100%; height:clamp(100px,27vh,168px); overflow:hidden; touch-action:none; cursor:crosshair;
          border:1px solid var(--line,#ddd); border-radius:var(--radius,4px); background-color:var(--panel,#f6f6f4);
          background-image:linear-gradient(to right,var(--line,#ddd) 1px,transparent 1px),linear-gradient(to bottom,var(--line,#ddd) 1px,transparent 1px);
          background-size:25% 25%; }
        .explorer .pad b { position:absolute; transform:translate(-50%,-50%); width:16px; height:16px; border-radius:50%; background:var(--skill,#0f766e); border:2px solid white; box-shadow:0 0 0 1px var(--skill,#0f766e); pointer-events:none; }
        .explorer .axis { position:absolute; font:11px var(--mono,monospace); color:var(--muted,#555); pointer-events:none; }
        .explorer .across { bottom:6px; right:8px; } .explorer .up { top:6px; left:8px; }
        .explorer .choices { display:grid; }
        .explorer .row { display:grid; grid-template-columns:minmax(68px,1fr) minmax(34px,.65fr) auto auto; align-items:center; gap:8px; border-top:1px solid var(--line,#ddd); padding:7px 0; }
        .explorer .row strong, .explorer .row small { display:block; } .explorer .row small { color:var(--muted,#555); }
        .explorer .preview { display:grid; gap:3px; }
        .explorer .strip { min-height:15px; position:relative; }
        .explorer .strip i { display:block; height:2px; background:var(--skill,#0f766e); position:absolute; }
        .explorer .row button, .explorer .stop { background:var(--bg,#fff); border:1px solid var(--line,#ddd); border-radius:var(--radius,4px); padding:4px 7px; }
        .explorer .row button[aria-pressed="true"] { border-color:var(--skill,#0f766e); color:var(--skill,#0f766e); }
        .explorer.compact .row { grid-template-columns:minmax(62px,1fr) auto auto; gap:4px; }
        .explorer.compact .preview { grid-row:2; grid-column:1 / -1; }
        .explorer.compact .strip { display:none; }
      </style>
      <div class="pad-head"><h3>Density and lift</h3><output></output></div>
      <button type="button" class="pad" aria-label="Density and lift pad" aria-description="Use left and right arrows for density, up and down for lift." aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown">
        <span class="axis up">Lift ↑</span><span class="axis across">Density →</span><b></b>
      </button>
      <div class="choices-head"><h3>Phrase candidates</h3><button type="button" class="stop">Stop audition</button></div>
      <div class="choices"></div>`;
    root.append(shell);
    const pad = shell.querySelector<HTMLButtonElement>('.pad')!;
    const marker = pad.querySelector('b')!;
    const readout = shell.querySelector('output')!;
    const choices = shell.querySelector<HTMLElement>('.choices')!;
    const stop = shell.querySelector<HTMLButtonElement>('.stop')!;
    let values = kit.values;
    let playing: string | null = null;
    let pointer: number | null = null;
    let keyboard = false;
    let version = 0;
    let loading = false;
    let disposed = false;
    const rows = figures.map(({ name, description }) => {
      const row = doc.createElement('div');
      row.className = 'row';
      row.innerHTML = `<div><strong></strong><small></small></div>
        <div class="preview"><span class="strip" aria-hidden="true"></span><span class="status"></span></div>
        <button type="button">Audition</button><button type="button">Select</button>`;
      row.querySelector('strong')!.textContent = name;
      row.querySelector('small')!.textContent = description;
      const [listen, select] = row.querySelectorAll('button');
      const audition = listen!;
      const choose = select!;
      audition.setAttribute('aria-label', `Audition ${name}`);
      choose.setAttribute('aria-label', `Select ${name}`);
      const entry = {
        name,
        audition,
        choose,
        strip: row.querySelector<HTMLElement>('.strip')!,
        status: row.querySelector<HTMLElement>('.status')!,
        output: null as SkillOutput | null,
      };
      audition.onclick = () => {
        if (entry.output) {
          kit.audition(entry.output);
          playing = name;
          paint();
        }
      };
      choose.onclick = () => {
        stopPlaying();
        kit.set({ variant: name });
      };
      choices.append(row);
      return entry;
    });

    function paint() {
      const [x, y] = values.xy;
      marker.style.left = `${x * 100}%`;
      marker.style.top = `${(1 - y) * 100}%`;
      readout.value = `${Math.round(x * 100)}% / ${Math.round(y * 100)}%`;
      pad.setAttribute(
        'aria-description',
        `Density ${Math.round(x * 100)}%, lift ${Math.round(y * 100)}%. Use arrow keys to adjust.`,
      );
      for (const row of rows) {
        row.choose.setAttribute('aria-pressed', String(row.name === values.variant));
        row.audition.setAttribute('aria-pressed', String(row.name === playing));
      }
      stop.disabled = playing === null;
    }

    function stopPlaying() {
      if (playing !== null) kit.audition(null);
      playing = null;
      paint();
    }
    stop.onclick = stopPlaying;

    // Coalesce fast pad movements while one three-way comparison is in flight.
    async function refresh() {
      version++;
      for (const row of rows) {
        row.output = null;
        row.audition.disabled = true;
        row.status.textContent = 'Loading…';
        row.strip.replaceChildren();
      }
      if (loading) return;
      loading = true;
      while (!disposed) {
        const snapshot = version;
        const xy = values.xy;
        const results = await Promise.allSettled(
          rows.map(({ name }) => kit.preview({ xy, variant: name })),
        );
        if (disposed) break;
        if (snapshot !== version) continue;
        results.forEach((result, i) => {
          const row = rows[i]!;
          if (result.status === 'rejected') {
            row.status.textContent = 'Unavailable';
            return;
          }
          const notes = result.value.notes;
          row.output = result.value;
          row.audition.disabled = false;
          row.status.textContent = `${notes.length} notes`;
          const fragment = doc.createDocumentFragment();
          const phrase = notes.slice(0, 24);
          const end = phrase.reduce((last, note) => Math.max(last, note.start + note.length), 1);
          const low = Math.min(...phrase.map((n) => n.pitch));
          const high = Math.max(...phrase.map((n) => n.pitch));
          for (const note of phrase) {
            const mark = doc.createElement('i');
            mark.style.left = `${(100 * note.start) / end}%`;
            mark.style.width = `${(100 * note.length) / end}%`;
            mark.style.top = `${Math.round(((high - note.pitch) / Math.max(1, high - low)) * 12)}px`;
            fragment.append(mark);
          }
          row.strip.replaceChildren(fragment);
        });
        break;
      }
      loading = false;
    }

    function update(next: typeof values) {
      const changed = next.xy[0] !== values.xy[0] || next.xy[1] !== values.xy[1];
      if (changed || next.variant !== values.variant) stopPlaying();
      values = next;
      paint();
      if (changed) void refresh();
    }
    function move(x: number, y: number) {
      const point: [number, number] = [clamp(x), clamp(y)];
      if (point[0] === values.xy[0] && point[1] === values.xy[1]) return;
      update({ ...values, xy: point });
      kit.set({ xy: point }, { live: true });
    }
    function position(event: PointerEvent) {
      const rect = pad.getBoundingClientRect();
      if (rect.width && rect.height)
        move(
          (event.clientX - rect.left) / rect.width,
          1 - (event.clientY - rect.top) / rect.height,
        );
    }
    pad.onpointerdown = (event) => {
      if (pointer !== null || event.button !== 0) return;
      if (keyboard) {
        keyboard = false;
        kit.commit();
      }
      pointer = event.pointerId;
      pad.setPointerCapture(pointer);
      position(event);
    };
    pad.onpointermove = (event) => {
      if (pointer === event.pointerId) position(event);
    };
    function finishPointer(event: PointerEvent) {
      if (pointer !== event.pointerId) return;
      if (event.type === 'pointerup') position(event);
      pointer = null;
      kit.commit();
    }
    pad.onpointerup = finishPointer;
    pad.onpointercancel = finishPointer;
    pad.onlostpointercapture = finishPointer;
    const arrows: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowDown: [0, -1],
      ArrowUp: [0, 1],
    };
    pad.onkeydown = (event) => {
      const direction = arrows[event.key];
      if (!direction || pointer !== null) return;
      event.preventDefault();
      keyboard = true;
      move(values.xy[0] + direction[0] * 0.05, values.xy[1] + direction[1] * 0.05);
    };
    function finishKeys() {
      if (keyboard) {
        keyboard = false;
        kit.commit();
      }
    }
    pad.onkeyup = (event) => {
      if (arrows[event.key]) finishKeys();
    };
    pad.onblur = finishKeys;
    const resize = ({ width }: { width: number }) => shell.classList.toggle('compact', width < 330);
    resize(kit.size);
    const offResize = kit.onResize(resize);
    const offChange = kit.onChange(update);
    paint();
    void refresh();
    return () => {
      disposed = true;
      offChange();
      offResize();
      if (pointer !== null || keyboard) kit.commit();
      stopPlaying();
      shell.remove();
    };
  },
});
