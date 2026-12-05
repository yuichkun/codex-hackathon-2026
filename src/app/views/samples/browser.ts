// Connect the sample view's events to the catalog and the editor's single placement action.
import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import type { Session } from '../../../core/schema.ts';
import type { HostSamples, SampleInfo } from '../../../host/api.ts';
import { decodeSampleForPreview } from './aiff.ts';
import type { SampleActions } from './place.ts';

export function useSampleBrowser(
  host: HostSamples | null,
  actions: SampleActions | undefined,
  session: () => Session,
) {
  const samples = shallowRef<SampleInfo[]>([]);
  const previewing = ref<string>();
  const error = ref('');
  let revision = 0;
  let unsubscribe: (() => void) | undefined;
  let audio: AudioContext | undefined;
  let playing: AudioBufferSourceNode | undefined;
  let playRequest = 0;

  function showError(reason: unknown) {
    error.value = reason instanceof Error ? reason.message : String(reason);
  }

  async function refresh() {
    if (!host) return;
    const request = ++revision;
    try {
      const result = await host.list();
      if (request === revision) samples.value = result;
    } catch (reason) {
      if (request === revision) showError(reason);
    }
  }

  function stop() {
    playRequest++;
    if (playing) {
      playing.onended = null;
      playing.stop();
      playing.disconnect();
      playing = undefined;
    }
    previewing.value = undefined;
  }

  async function preview(id: string) {
    const wasPlaying = previewing.value === id;
    stop();
    if (!host || wasPlaying) return;
    const request = playRequest;
    error.value = '';
    previewing.value = id;
    try {
      audio ??= new AudioContext();
      const context = audio;
      const [, bytes] = await Promise.all([context.resume(), host.bytes(id)]);
      if (request !== playRequest) return;
      const buffer = await decodeSampleForPreview(context, bytes);
      if (request !== playRequest) return;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      source.onended = () => {
        source.disconnect();
        if (source === playing) {
          playing = undefined;
          previewing.value = undefined;
        }
      };
      playing = source;
      source.start();
    } catch (reason) {
      if (request === playRequest) {
        stop();
        showError(reason);
      }
    }
  }

  async function place(id: string, track = session().selection.tracks[0]) {
    if (!actions || !track) return;
    error.value = '';
    const { selection, playhead } = session();
    try {
      await actions.place(id, track, selection.range?.start ?? playhead, { kind: 'human' });
    } catch (reason) {
      showError(reason);
    }
  }

  function sampleDrag(event: DragEvent) {
    const data = event.dataTransfer;
    if (!data?.types.includes('application/x-daw-sample-id')) return;
    const row =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>('[data-timeline-row]')
        : null;
    const track = row?.dataset.timelineRow;
    if (!track) return;
    event.preventDefault();
    data.dropEffect = 'copy';
    if (event.type === 'drop') {
      const id = data.getData('application/x-daw-sample-id');
      if (samples.value.some((sample) => sample.id === id)) void place(id, track);
    }
  }

  onMounted(() => {
    unsubscribe = host?.onChange(() => void refresh());
    void refresh();
  });
  onBeforeUnmount(() => {
    revision++;
    unsubscribe?.();
    stop();
    if (audio) void audio.close();
  });
  return { samples, previewing, error, preview, stop, place, sampleDrag };
}
