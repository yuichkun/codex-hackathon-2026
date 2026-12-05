<!-- Hosts one custom skill surface in an opaque-origin document. The page owns
     the project values, preview runtime and audition; the private port carries intents. -->
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue';
import type { ControlValue } from '../../core/schema.ts';
import type { SkillContext, SkillOutput } from '../../skills/kit.ts';
import { createSurfaceBridge } from '../../skills/surface-frame.ts';
import hostTemplate from '../../skills/surface-host.html?raw';
import { startSurfaceHost } from '../../skills/surface-host.ts';

type Values = Record<string, ControlValue>;
const props = defineProps<{
  code: string;
  values: Values;
  context: SkillContext;
  preview: (patch: Values) => Promise<SkillOutput>;
}>();
const emit = defineEmits<{
  values: [patch: Values, options: { live: boolean }];
  audition: [output: SkillOutput | null];
}>();

const frame = useTemplateRef<HTMLIFrameElement>('frame');
const hostPage = ref('');
const issue = ref('');
let mounted = false;
let transferred = false;
let bridge: ReturnType<typeof createSurfaceBridge> | undefined;
let observer: ResizeObserver | undefined;
let loadDeadline: number | undefined;
let heartbeat: number | undefined;

function disconnect() {
  window.clearTimeout(loadDeadline);
  window.clearInterval(heartbeat);
  observer?.disconnect();
  observer = undefined;
  const previous = bridge;
  bridge = undefined;
  previous?.dispose();
}

function fail(message: string) {
  issue.value = message || 'The skill surface could not be loaded.';
  disconnect();
}

function restart() {
  if (!mounted) return;
  disconnect();
  transferred = false;
  issue.value = '';
  const nonce = crypto.randomUUID().replaceAll('-', '');
  // Only the trusted bootstrap goes into the document. The skill bundle is data on the port handshake.
  const bootstrap = '(' + startSurfaceHost.toString().replace(/<\/script/gi, '<\\/script') + ')()';
  hostPage.value = hostTemplate
    .replaceAll('__SURFACE_NONCE__', nonce)
    .replace('__SURFACE_BOOTSTRAP__', () => bootstrap);
  loadDeadline = window.setTimeout(() => fail('The skill surface did not finish loading.'), 12000);
}

function frameSize() {
  return { width: frame.value?.clientWidth ?? 0, height: frame.value?.clientHeight ?? 0 };
}

function updateState() {
  bridge?.update(props.values, props.context, frameSize());
}

function connect(event: Event) {
  const element = frame.value;
  if (!element || event.target !== element || issue.value) return;
  if (transferred) {
    fail('The skill surface navigated away.');
    return;
  }
  const target = element.contentWindow;
  if (!target) {
    fail('Could not open the skill surface.');
    return;
  }
  transferred = true;
  const channel = new MessageChannel();
  bridge = createSurfaceBridge(channel.port1, {
    values: (patch, options) => emit('values', patch, options),
    audition: (output) => emit('audition', output),
    preview: (patch) => props.preview(patch),
    error: fail,
    ready() {
      window.clearTimeout(loadDeadline);
      window.clearInterval(heartbeat);
      heartbeat = window.setInterval(() => {
        if (bridge && !document.hidden && !bridge.ping())
          fail('The skill surface stopped responding.');
      }, 3000);
    },
  });
  try {
    // Values and context are JSON data by contract; Vue may wrap their nested values in proxies.
    const state = JSON.parse(JSON.stringify({ values: props.values, context: props.context }));
    // A sandboxed document has an opaque origin. Send once to this exact WindowProxy.
    target.postMessage({ type: 'mount', code: props.code, ...state, size: frameSize() }, '*', [
      channel.port2,
    ]);
    observer = new ResizeObserver(updateState);
    observer.observe(element);
  } catch (error) {
    channel.port2.close();
    fail(error instanceof Error ? error.message : String(error));
  }
}

function resetHeartbeat() {
  bridge?.resetHeartbeat();
}

onMounted(() => {
  mounted = true;
  document.addEventListener('visibilitychange', resetHeartbeat);
  restart();
});
watch(() => props.code, restart, { flush: 'sync' });
watch(() => [props.values, props.context], updateState, { deep: true, flush: 'post' });
onBeforeUnmount(() => {
  mounted = false;
  document.removeEventListener('visibilitychange', resetHeartbeat);
  disconnect();
});
</script>

<template>
  <div class="skill-surface">
    <div v-if="issue" class="surface-error">
      <p role="alert">{{ issue }}</p>
      <button type="button" @click="restart">Reload surface</button>
    </div>
    <iframe
      v-else-if="hostPage"
      :key="hostPage"
      ref="frame"
      title="Custom skill surface"
      sandbox="allow-scripts"
      referrerpolicy="no-referrer"
      :srcdoc="hostPage"
      @load="connect"
    ></iframe>
  </div>
</template>

<style scoped>
.skill-surface {
  min-width: 0;
}
iframe {
  width: 100%;
  height: var(--skill-surface-height, 360px);
  display: block;
  border: 0;
  background: var(--bg);
}
.surface-error {
  padding: 16px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
}
.surface-error p {
  margin: 0 0 12px;
  color: var(--warning);
}
</style>
