<!-- Displays the project's arrangement and emits edits in musical time.
     The parent owns the project, playback and selection. -->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { Op, Transaction } from '../../core/ops.ts';
import type { Loop, Project, Region, Session, Track } from '../../core/schema.ts';
import { barTicks, beatTicks, formatPosition } from '../../core/time.ts';
import RegionClip from './timeline/RegionClip.vue';
import AutomationTrack from './timeline/AutomationTrack.vue';
import { lastAutomationTick } from './timeline/automation.ts';
import { loopFromDrag, resizedRegionLength, snapBeat, timelineBars } from './timeline/geometry.ts';

const props = defineProps<{ project: Project; session: Session }>();
const emit = defineEmits<{
  transaction: [tx: Transaction];
  session: [patch: Partial<Session>];
  seek: [ticks: number];
}>();

const viewport = ref<HTMLElement>();
const ruler = ref<HTMLElement>();
const zoom = ref(32);
const beat = computed(() => beatTicks(props.project.meter));
const bar = computed(() => barTicks(props.project.meter));
const scale = computed(() => zoom.value / beat.value);
const automationBars = computed(() => {
  const lastTick = lastAutomationTick(props.project.tracks);
  return lastTick > 0 ? Math.floor(lastTick / bar.value) + 1 : 0;
});
const bars = computed(() =>
  Math.max(automationBars.value, timelineBars(props.project, props.session.playhead)),
);
const width = computed(() => bars.value * bar.value * scale.value);
const scrollLeft = ref(0);
const visibleWidth = ref(1024);
const visibleBars = computed(() => {
  const barWidth = bar.value * scale.value;
  const first = Math.max(0, Math.floor(scrollLeft.value / barWidth) - 1);
  const end = Math.min(
    bars.value,
    Math.ceil((scrollLeft.value + visibleWidth.value) / barWidth) + 1,
  );
  return Array.from({ length: Math.max(0, end - first) }, (_, index) => first + index);
});

let observer: ResizeObserver | undefined;
onMounted(() => {
  const element = viewport.value;
  if (!element) return;
  observer = new ResizeObserver(() => {
    visibleWidth.value = element.clientWidth;
  });
  observer.observe(element);
});
onBeforeUnmount(() => observer?.disconnect());

// A trackpad pinch arrives as a wheel event with ctrlKey. Zoom around the time under the pointer.
function pinch(event: WheelEvent) {
  if (!event.ctrlKey && !event.metaKey) return;
  event.preventDefault();
  const element = viewport.value;
  const origin = ruler.value?.getBoundingClientRect().left;
  if (!element || origin === undefined) return;
  const before = scale.value;
  const tick = (event.clientX - origin) / before;
  zoom.value = Math.min(160, Math.max(8, zoom.value * Math.exp(-event.deltaY * 0.01)));
  const moved = tick * (scale.value - before);
  void nextTick(() => {
    element.scrollLeft += moved;
  });
}

// Keep the playhead in view: when it leaves the visible part, bring it back near the left.
watch(
  () => props.session.playhead,
  (playhead) => {
    const element = viewport.value;
    const time = ruler.value?.getBoundingClientRect();
    if (!element || !time) return;
    const view = element.getBoundingClientRect();
    const gutter = time.left - view.left + element.scrollLeft;
    const x = time.left + playhead * scale.value;
    if (x > view.right - 24 || x < view.left + gutter)
      element.scrollLeft = Math.max(0, playhead * scale.value - (view.width - gutter) * 0.1);
  },
);

function edit(label: string, ops: Op[], gesture?: string) {
  emit('transaction', { author: { kind: 'human' }, label, ops, ...(gesture ? { gesture } : {}) });
}

function selectTrack(track: string, region: string | null = null) {
  emit('session', {
    selection: {
      ...props.session.selection,
      tracks: [track],
      regions: region ? [region] : [],
      notes: [],
    },
    focusedRegion: region,
  });
}

function deleteSelection(event: KeyboardEvent) {
  if (
    event.target instanceof Element &&
    event.target.closest('input, select, textarea, [contenteditable=true]')
  )
    return;
  const selected = new Set(props.session.selection.regions);
  const ops: Op[] = props.project.tracks.flatMap((track) =>
    track.regions
      .filter((region) => selected.has(region.id))
      .map((region) => ({ op: 'removeRegion' as const, region: region.id })),
  );
  if (!ops.length) return;
  event.preventDefault();
  edit(ops.length === 1 ? 'Delete region' : 'Delete regions', ops);
  emit('session', {
    selection: { ...props.session.selection, regions: [], notes: [] },
    focusedRegion: selected.has(props.session.focusedRegion ?? '')
      ? null
      : props.session.focusedRegion,
  });
}

function tickAt(clientX: number) {
  return (clientX - (ruler.value?.getBoundingClientRect().left ?? 0)) / scale.value;
}

function seekAt(event: MouseEvent) {
  emit('seek', Math.max(0, Math.round(tickAt(event.clientX))));
}

function addRegion(track: Track, event: MouseEvent) {
  edit('Add note region', [
    {
      op: 'addNoteRegion',
      track: track.id,
      start: snapBeat(tickAt(event.clientX), beat.value),
      length: bar.value,
      name: 'New region',
    },
  ]);
}

type RegionDrag = {
  kind: 'region';
  mode: 'move' | 'resize';
  region: string;
  start: number;
  length: number;
  lastTrack: string;
  lastTime: number;
};
type LoopDrag = {
  kind: 'loop';
  mode: 'draw' | 'move' | 'start' | 'end';
  loop: Loop;
  lastStart: number;
  lastLength: number;
};
type Drag = (RegionDrag | LoopDrag) & {
  pointer: number;
  anchor: number;
  clientX: number;
  clientY: number;
  gesture: string;
  moved: boolean;
};
let drag: Drag | null = null;

function capture(event: PointerEvent) {
  const element = viewport.value!;
  event.preventDefault();
  element.focus({ preventScroll: true });
  element.setPointerCapture(event.pointerId);
  return {
    pointer: event.pointerId,
    anchor: tickAt(event.clientX),
    clientX: event.clientX,
    clientY: event.clientY,
    gesture: crypto.randomUUID(),
    moved: false,
  };
}

function beginRegion(event: PointerEvent, mode: RegionDrag['mode'], track: Track, region: Region) {
  if (drag || event.button !== 0) return;
  selectTrack(track.id, region.id);
  drag = {
    ...capture(event),
    kind: 'region',
    mode,
    region: region.id,
    start: region.start,
    length: region.length,
    lastTrack: track.id,
    lastTime: mode === 'move' ? region.start : region.length,
  };
}

function beginLoop(event: PointerEvent, mode: LoopDrag['mode']) {
  if (drag || event.button !== 0) return;
  const loop = { ...props.project.loop };
  drag = {
    ...capture(event),
    kind: 'loop',
    mode,
    loop,
    lastStart: loop.start,
    lastLength: loop.length,
  };
}

function updateDrag(event: PointerEvent) {
  if (!drag || event.pointerId !== drag.pointer) return;
  if (!drag.moved && Math.hypot(event.clientX - drag.clientX, event.clientY - drag.clientY) < 3)
    return;
  drag.moved = true;
  const here = tickAt(event.clientX);
  if (drag.kind === 'loop') {
    const range = loopFromDrag(drag.mode, drag.loop, drag.anchor, here, beat.value);
    if (range.start === drag.lastStart && range.length === drag.lastLength) return;
    drag.lastStart = range.start;
    drag.lastLength = range.length;
    edit('Set loop range', [{ op: 'setProject', loop: range }], drag.gesture);
    return;
  }
  const delta = here - drag.anchor;
  if (drag.mode === 'resize') {
    const length = resizedRegionLength(drag.start, drag.start + drag.length + delta, beat.value);
    if (length === drag.lastTime) return;
    drag.lastTime = length;
    edit('Resize region', [{ op: 'setRegion', region: drag.region, length }], drag.gesture);
    return;
  }
  const target = document
    .elementFromPoint(event.clientX, event.clientY)
    ?.closest<HTMLElement>('[data-timeline-row]');
  const track =
    (target && viewport.value?.contains(target) && target.dataset.timelineRow) || drag.lastTrack;
  const start = snapBeat(drag.start + delta, beat.value);
  if (start === drag.lastTime && track === drag.lastTrack) return;
  if (track !== drag.lastTrack) selectTrack(track, drag.region);
  drag.lastTrack = track;
  drag.lastTime = start;
  edit('Move region', [{ op: 'setRegion', region: drag.region, start, track }], drag.gesture);
}

function finishDrag(event: PointerEvent) {
  if (drag?.pointer !== event.pointerId) return;
  if (event.type === 'pointerup') updateDrag(event);
  drag = null;
  const element = viewport.value;
  if (element?.hasPointerCapture(event.pointerId)) element.releasePointerCapture(event.pointerId);
}
</script>

<template>
  <section class="timeline" aria-label="Timeline">
    <header class="toolbar">
      <h2 class="own-heading">Arrangement</h2>
      <button type="button" @click="edit('Add track', [{ op: 'addTrack' }])">+ Track</button>
      <label class="zoom"
        >Zoom
        <input
          v-model.number="zoom"
          type="range"
          min="8"
          max="160"
          step="any"
          aria-label="Timeline zoom"
      /></label>
    </header>
    <div
      ref="viewport"
      tabindex="0"
      class="viewport"
      @scroll="scrollLeft = viewport?.scrollLeft ?? 0"
      @wheel="pinch"
      @keydown.delete="deleteSelection"
      @pointermove="updateDrag"
      @pointerup="finishDrag"
      @pointercancel="finishDrag"
      @lostpointercapture="finishDrag"
    >
      <div
        class="sheet"
        :style="{
          '--time-width': width + 'px',
          '--beat-width': zoom + 'px',
          '--bar-width': bar * scale + 'px',
        }"
      >
        <div class="row">
          <div class="gutter axis-label">Bars</div>
          <div
            ref="ruler"
            class="ruler"
            role="slider"
            tabindex="0"
            aria-label="Playhead position"
            :aria-valuemin="0"
            :aria-valuemax="bars * bar"
            :aria-valuenow="session.playhead"
            :aria-valuetext="formatPosition(session.playhead, project.meter)"
            @click="seekAt"
            @keydown.left.prevent="emit('seek', Math.max(0, session.playhead - beat))"
            @keydown.right.prevent="emit('seek', Math.min(bars * bar, session.playhead + beat))"
            @keydown.home.prevent="emit('seek', 0)"
          >
            <span
              v-for="index in visibleBars"
              :key="index"
              :style="{ left: index * bar * scale + 'px' }"
              >{{ index + 1 }}</span
            >
          </div>
        </div>
        <div class="row">
          <div class="gutter axis-label">Loop</div>
          <div
            class="loop-lane"
            aria-label="Loop lane"
            title="Drag to draw a loop"
            @pointerdown="beginLoop($event, 'draw')"
          >
            <div
              class="loop-band"
              :class="{ inactive: !project.loop.enabled }"
              :style="{
                left: project.loop.start * scale + 'px',
                width: project.loop.length * scale + 'px',
              }"
              title="Move loop range"
              @pointerdown.stop="beginLoop($event, 'move')"
            >
              <span
                class="loop-start"
                title="Resize loop start"
                @pointerdown.stop="beginLoop($event, 'start')"
              ></span>
              <span
                class="loop-end"
                title="Resize loop end"
                @pointerdown.stop="beginLoop($event, 'end')"
              ></span>
            </div>
          </div>
        </div>
        <AutomationTrack
          v-for="track in project.tracks"
          :key="track.id"
          :track="track"
          :selected="session.selection.tracks.includes(track.id)"
          :pixels-per-tick="scale"
          :width="width"
          @transaction="emit('transaction', $event)"
          @select="selectTrack(track.id)"
          @add-region="addRegion(track, $event)"
        >
          <RegionClip
            v-for="region in track.regions"
            :key="region.id"
            :region="region"
            :selected="session.selection.regions.includes(region.id)"
            :pixels-per-tick="scale"
            @begin="(event, mode) => beginRegion(event, mode, track, region)"
            @select="selectTrack(track.id, region.id)"
          />
        </AutomationTrack>
        <div class="time-overlay">
          <div class="playhead" :style="{ left: session.playhead * scale + 'px' }"></div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.timeline {
  min-width: 0;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--bg);
  color: var(--fg);
  overflow: hidden;
}
.toolbar {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--line);
}
.toolbar h2 {
  font-size: 16px;
  margin: 0;
}
.toolbar button {
  font-size: 12px;
  font-weight: 600;
}
.zoom {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
  font-size: 12px;
  color: var(--fg);
}
.zoom input {
  width: clamp(42px, 10vw, 96px);
  accent-color: var(--fg);
}
.viewport {
  --gutter-width: clamp(132px, 20vw, 200px);
  overflow-x: auto;
}
.viewport:focus-visible {
  outline: 2px solid var(--selected);
  outline-offset: -2px;
}
.sheet {
  position: relative;
  width: calc(var(--gutter-width) + var(--time-width));
  min-width: 100%;
}
.row {
  display: grid;
  grid-template-columns: var(--gutter-width) var(--time-width);
}
.gutter {
  position: sticky;
  left: 0;
  z-index: 3;
  display: grid;
  min-width: 0;
  border-right: 1px solid var(--line);
  background: var(--bg);
}
.axis-label {
  align-items: center;
  padding: 0 14px;
  background: var(--panel);
  color: var(--fg);
  font-family: var(--mono);
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.08em;
}
.ruler,
.loop-lane {
  position: relative;
}
.ruler {
  height: 32px;
  background: var(--panel);
  cursor: crosshair;
}
.ruler span {
  position: absolute;
  top: 6px;
  bottom: 0;
  border-left: 1px solid var(--line);
  padding-left: 6px;
  font: 11px var(--mono);
}
.loop-lane {
  height: 23px;
  border-top: 1px solid var(--line);
  touch-action: none;
  cursor: crosshair;
  background: var(--panel);
}
.loop-band {
  position: absolute;
  top: 4px;
  bottom: 4px;
  background: var(--fg);
  border-radius: 2px;
  cursor: grab;
}
.loop-band.inactive {
  opacity: 0.4;
}
.loop-start,
.loop-end {
  position: absolute;
  top: 0;
  bottom: 0;
  width: min(9px, 25%);
  cursor: ew-resize;
}
.loop-start {
  left: 0;
}
.loop-end {
  right: 0;
}
.loop-start::after,
.loop-end::after {
  content: '';
  position: absolute;
  top: 3px;
  bottom: 3px;
  left: calc(50% - 0.5px);
  width: 1px;
  background: var(--bg);
}
.time-overlay {
  position: absolute;
  pointer-events: none;
  inset: 0 0 0 var(--gutter-width);
  overflow: hidden;
}
.playhead {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  z-index: 2;
  background: var(--playing);
}
.playhead::before {
  content: '';
  position: absolute;
  top: 0;
  left: -4px;
  border: 4.5px solid transparent;
  border-top: 7px solid var(--playing);
}
@media (max-width: 480px) {
  .toolbar {
    padding: 10px;
    gap: 8px;
  }
}
</style>
