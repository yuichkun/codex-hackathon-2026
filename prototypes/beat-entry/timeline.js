(() => {
  'use strict';

  const slots = 8;
  const stepsPerBar = 16;
  const svgNamespace = 'http://www.w3.org/2000/svg';

  function makeButton(className, label) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.setAttribute('aria-label', label);
    return button;
  }

  function drawPattern(events, bars) {
    const svg = document.createElementNS(svgNamespace, 'svg');
    svg.classList.add('arr-pattern');
    svg.setAttribute('viewBox', '0 0 ' + bars * stepsPerBar + ' 3');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');
    const rows = { 36: 2, 38: 1, 42: 0 };
    const path = document.createElementNS(svgNamespace, 'path');
    path.setAttribute('d', events.map(event => {
      const row = rows[event.note];
      return row === undefined ? '' : 'M' + event.step + ' ' + (row + 0.25) + 'h0.82v0.5h-0.82Z';
    }).join(' '));
    svg.append(path);
    return svg;
  }

  window.setupTimeline = function setupTimeline(lane, regions, options) {
    const { createRegion, openRegion, transport, onLengthChange } = options;
    const owner = slot => 'timeline-' + slot;
    const label = slot => (slot + 1) + '小節目';

    function focusSlot(slot, control = 'open') {
      if (slot == null) return;
      const preferred = lane.querySelector('[data-' + control + '-slot="' + slot + '"]');
      if (preferred) return preferred.focus({ preventScroll: true });
      // Undoing a shrink can put the previously focused bar inside another clip.
      for (let start = Number(slot); start >= 0; start--) {
        const open = lane.querySelector('[data-open-slot="' + start + '"]');
        if (open) return open.focus({ preventScroll: true });
      }
    }

    function maxBars(slot) {
      let next = slot + 1;
      while (next < slots && !regions.has(next)) next++;
      return next - slot;
    }

    function clipAt(slot) {
      return lane.querySelector('.arr-clip[data-slot="' + slot + '"]');
    }

    function reflectPlayback(slot, playing) {
      const clip = clipAt(slot);
      if (!clip) return;
      const play = clip.querySelector('.arr-play');
      if (!play || play.getAttribute('aria-pressed') === String(playing)) return;
      clip.classList.toggle('is-playing', playing);
      play.setAttribute('aria-pressed', String(playing));
      play.setAttribute('aria-label', label(slot) + 'のリージョンを' + (playing ? '停止' : '再生'));
    }

    function addPlayControl(clip, slot, region) {
      const play = makeButton('arr-play', label(slot) + 'のリージョンを再生');
      play.dataset.playSlot = slot;
      play.setAttribute('aria-pressed', 'false');
      const head = document.createElement('span');
      head.className = 'arr-playhead';
      head.setAttribute('aria-hidden', 'true');
      clip.append(head, play);

      play.addEventListener('click', async () => {
        const key = owner(slot);
        if (transport.isPlaying(key)) {
          transport.stop(key);
          return;
        }
        try {
          await transport.play(key, region.events, region.bars * stepsPerBar, step => {
            const current = clipAt(slot);
            if (current) {
              current.style.setProperty('--playhead', (100 * step / (regions.get(slot).bars * stepsPerBar)) + '%');
              reflectPlayback(slot, true);
            }
          }, () => reflectPlayback(slot, false));
        } catch (error) {
          console.warn('Could not play the region', error);
        } finally {
          reflectPlayback(slot, transport.isPlaying(key));
        }
      });
    }

    function addResizeControl(clip, slot, region) {
      const handle = document.createElement('div');
      handle.className = 'arr-resize';
      handle.dataset.resizeSlot = slot;
      handle.tabIndex = 0;
      handle.setAttribute('role', 'slider');
      handle.setAttribute('aria-label', label(slot) + 'のリージョンの長さ');
      handle.setAttribute('aria-orientation', 'horizontal');
      handle.setAttribute('aria-valuemin', '1');
      handle.setAttribute('aria-valuemax', maxBars(slot));

      function preview(bars) {
        clip.style.gridColumnEnd = 'span ' + bars;
        handle.setAttribute('aria-valuenow', bars);
        handle.setAttribute('aria-valuetext', bars + '小節');
      }
      function limit(n) { return Math.max(1, Math.min(maxBars(slot), n)); }
      function commit(bars) {
        if (bars === region.bars) return;
        onLengthChange(slot, bars);
        if (lane.contains(clip)) render();
        lane.querySelector('[data-resize-slot="' + slot + '"]')?.focus({ preventScroll: true });
      }
      let drag = null;
      function draggedBars(x) {
        return limit(drag.bars + Math.round((x - drag.x) / drag.pixelsPerBar));
      }
      function cancelDrag() {
        if (!drag) return;
        const id = drag.id;
        drag = null;
        clip.classList.remove('resizing');
        preview(region.bars);
        if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
      }

      handle.addEventListener('pointerdown', event => {
        if (drag || !event.isPrimary || event.button !== 0) return;
        const pixelsPerBar = lane.getBoundingClientRect().width / slots;
        if (!pixelsPerBar) return;
        drag = { id: event.pointerId, bars: region.bars, x: event.clientX, pixelsPerBar };
        handle.setPointerCapture(event.pointerId);
        handle.focus({ preventScroll: true });
        clip.classList.add('resizing');
      });
      handle.addEventListener('pointermove', event => {
        if (drag?.id === event.pointerId) preview(draggedBars(event.clientX));
      });
      handle.addEventListener('pointerup', event => {
        if (drag?.id !== event.pointerId) return;
        const bars = draggedBars(event.clientX);
        cancelDrag();
        commit(bars);
      });
      for (const type of ['lostpointercapture', 'pointercancel']) {
        handle.addEventListener(type, event => {
          if (drag?.id === event.pointerId) cancelDrag();
        });
      }
      handle.addEventListener('keydown', event => {
        if (event.key === 'Escape' && drag) {
          cancelDrag();
          event.preventDefault();
          return;
        }
        if (drag) return;
        let bars;
        switch (event.key) {
          case 'ArrowLeft': case 'ArrowDown': bars = region.bars - 1; break;
          case 'ArrowRight': case 'ArrowUp': bars = region.bars + 1; break;
          case 'Home': bars = 1; break;
          case 'End': bars = maxBars(slot); break;
          default: return;
        }
        event.preventDefault();
        commit(limit(bars));
      });
      preview(region.bars);
      clip.append(handle);
    }

    function render() {
      const content = document.createDocumentFragment();
      for (let slot = 0; slot < slots;) {
        const start = slot;
        const region = regions.get(start);
        if (!region) {
          const empty = makeButton('arr-empty' + (start === 0 ? ' hint' : ''), label(start) + 'に空のリージョンを作る');
          empty.dataset.openSlot = start;
          empty.style.gridColumnStart = start + 1;
          empty.addEventListener('click', () => {
            regions.set(start, createRegion(start));
            render();
            focusSlot(start);
          });
          content.append(empty);
          slot++;
          continue;
        }

        const bars = region.bars || 1;
        const clip = document.createElement('div');
        clip.className = 'arr-clip';
        clip.dataset.slot = start;
        clip.style.gridColumn = (start + 1) + ' / span ' + bars;
        const open = makeButton('arr-open region', label(start) + 'にあるリージョンを開く');
        open.dataset.openSlot = start;
        open.setAttribute('aria-haspopup', 'dialog');
        open.addEventListener('click', () => openRegion(start));
        clip.append(open);

        if (region.events?.length) {
          clip.classList.add('has-notes');
          open.append(drawPattern(region.events, bars));
          addPlayControl(clip, start, region);
        }
        if (region.applied || region.events?.length) addResizeControl(clip, start, region);
        content.append(clip);
        slot += bars;
      }
      lane.replaceChildren(content);
      for (const [slot, region] of regions) {
        if (transport.isPlaying(owner(slot))) {
          transport.update(owner(slot), region.events, region.bars * stepsPerBar);
          reflectPlayback(slot, true);
        }
      }
    }

    render();
    return { render, focusSlot };
  };
})();
