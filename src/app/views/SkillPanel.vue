<!-- The ready-made controls for a skill region. The parent owns its values, curves and history. -->
<script setup lang="ts">
import { computed, onBeforeUnmount, useTemplateRef, type Component } from 'vue';
import type { ControlValue, CurvePoint, SkillSource } from '../../core/schema.ts';
import type { Control, Controls, NumberControl as NumberSpec } from '../../skills/kit.ts';
import NumberControl from '../../skills/controls/NumberControl.vue';
import ChoiceControl from '../../skills/controls/ChoiceControl.vue';
import ToggleControl from '../../skills/controls/ToggleControl.vue';
import PitchControl from '../../skills/controls/PitchControl.vue';
import PitchSetControl from '../../skills/controls/PitchSetControl.vue';
import XYControl from '../../skills/controls/XYControl.vue';
import CurveControl from '../../skills/controls/CurveControl.vue';
import StepsControl from '../../skills/controls/StepsControl.vue';
import SeedControl from '../../skills/controls/SeedControl.vue';
import TextControl from '../../skills/controls/TextControl.vue';
import NumberCurve from '../../skills/controls/NumberCurve.vue';
import { controlValue } from '../../skills/controls/controlValue.ts';

const props = defineProps<{
  skill: { title: string; description: string; controls: Controls };
  source: SkillSource;
  note?: string;
  error?: string;
}>();

const emit = defineEmits<{
  values: [patch: Record<string, ControlValue>, options: { live: boolean }];
  curve: [name: string, points: CurvePoint[] | null];
  detach: [];
}>();

const components: Record<Control['kind'], Component> = {
  number: NumberControl,
  choice: ChoiceControl,
  toggle: ToggleControl,
  pitch: PitchControl,
  pitchSet: PitchSetControl,
  xy: XYControl,
  curve: CurveControl,
  steps: StepsControl,
  seed: SeedControl,
  text: TextControl,
};

const groups = computed(() => {
  const byGroup = new Map<string, [string, Control][]>();
  for (const [name, control] of Object.entries(props.skill.controls)) {
    const group = control.group ?? '';
    const entries = byGroup.get(group);
    if (entries) entries.push([name, control]);
    else byGroup.set(group, [[name, control]]);
  }
  return Array.from(byGroup, ([label, entries]) => ({ label, entries }));
});

function valueFor(name: string, control: Control) {
  const saved = Object.hasOwn(props.source.values, name) ? props.source.values[name] : undefined;
  return controlValue(control, saved);
}

// A panel can close before the pointer is released. End each active preview while its
// region is still attached, so the parent can close that edit in its undo history.
const inputs = useTemplateRef<{ finishGesture?: () => void }[]>('inputs');

function finishGestures() {
  for (const input of inputs.value ?? []) input.finishGesture?.();
}

function detach() {
  finishGestures();
  emit('detach');
}

onBeforeUnmount(finishGestures);

function toggleCurve(name: string, control: NumberSpec, enabled: boolean) {
  if (!enabled) {
    emit('curve', name, null);
    return;
  }

  const current = valueFor(name, control);
  const value = Math.max(
    control.min,
    Math.min(control.max, typeof current === 'number' ? current : control.default),
  );
  emit('curve', name, [
    { at: 0, value },
    { at: 1, value },
  ]);
}
</script>

<template>
  <section class="skill-panel" :aria-label="skill.title">
    <header class="skill-header">
      <div>
        <h2>{{ skill.title }}</h2>
        <p v-if="skill.description">{{ skill.description }}</p>
      </div>
      <div class="header-actions">
        <button type="button" class="detach" @click="detach">Detach</button>
        <span
          v-if="Object.keys(skill.controls).some((name) => !source.touched.includes(name))"
          class="legend"
        >
          <i class="default-dot" aria-hidden="true"></i> Untouched value
        </span>
      </div>
    </header>

    <slot name="surface" />

    <div class="groups">
      <section v-for="group in groups" :key="group.label" class="control-group">
        <h3 v-if="group.label">{{ group.label }}</h3>
        <div v-for="[name, control] in group.entries" :key="name" class="control">
          <div class="control-heading">
            <span :title="control.help" class="control-label">{{ control.label }}</span>
            <span
              v-if="!source.touched.includes(name)"
              class="default-dot"
              role="img"
              aria-label="Untouched value"
              title="Untouched value"
            />
          </div>
          <component
            :is="components[control.kind]"
            ref="inputs"
            :control="control"
            :value="valueFor(name, control)"
            @change="
              (value: ControlValue, options: { live: boolean }) =>
                emit('values', { [name]: value }, options)
            "
          />
          <template v-if="control.kind === 'number'">
            <label class="follow-curve">
              <input
                type="checkbox"
                :checked="!!source.curves[name]"
                @change="
                  toggleCurve(name, control, ($event.currentTarget as HTMLInputElement).checked)
                "
              />
              Follow curve
            </label>
            <NumberCurve
              v-if="source.curves[name]"
              :control="control"
              :points="source.curves[name]!"
              @change="(points) => emit('curve', name, points)"
            />
          </template>
        </div>
      </section>
    </div>

    <footer v-if="note || error" class="result">
      <p v-if="note" class="note">{{ note }}</p>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
    </footer>
  </section>
</template>

<style scoped>
.skill-panel {
  color: var(--fg);
  background: var(--bg);
  font-family: var(--font);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  container-type: inline-size;
}
.skill-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 1rem;
  padding: 1.45rem clamp(1rem, 3cqi, 2rem);
}
.skill-header h2 {
  margin: 0;
  font-size: clamp(1.45rem, 4cqi, 2rem);
  font-weight: 650;
  letter-spacing: -0.045em;
  line-height: 1.08;
  overflow-wrap: anywhere;
}
.skill-header p {
  margin: 0.5rem 0 0;
  max-width: 68ch;
  color: var(--muted);
  line-height: 1.45;
}
.header-actions {
  display: grid;
  justify-items: end;
  gap: 0.75rem;
}
.legend {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  color: var(--muted);
  font-size: 0.73rem;
  white-space: nowrap;
}
.control > :deep(select),
.control > :deep(input) {
  width: 100%;
  min-width: 0;
  padding: 0.44rem 0.55rem;
  font: inherit;
  color: var(--fg);
  background-color: var(--bg);
  border: 1px solid var(--line);
  border-radius: var(--radius);
}
.skill-panel :deep(:focus-visible) {
  outline: 2px solid var(--human);
  outline-offset: 2px;
}
.detach {
  flex-shrink: 0;
  padding: 0.42rem 0.75rem;
}
.groups {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.control-group {
  min-width: 0;
  border-top: 1px solid var(--line);
  padding: 1rem clamp(1rem, 3cqi, 2rem) 1.25rem;
}
.control-group:nth-child(even) {
  border-left: 1px solid var(--line);
}
.control-group:only-child {
  grid-column: 1 / -1;
}
.control-group h3 {
  margin: 0 0 1.1rem;
  color: var(--skill);
  font: 600 0.74rem/1.2 var(--mono);
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.control + .control {
  margin-top: 1rem;
}
.control-heading {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  margin-bottom: 0.45rem;
}
.control-label {
  font-weight: 620;
  overflow-wrap: anywhere;
}
.default-dot {
  width: 0.42rem;
  height: 0.42rem;
  border-radius: 50%;
  background: var(--ai);
}
.follow-curve {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  min-height: 1.8rem;
  font-size: 0.78rem;
  cursor: pointer;
}
.follow-curve input {
  margin: 0;
  accent-color: var(--fg);
}
.result {
  padding: 0.8rem clamp(1rem, 3cqi, 2rem);
  background: var(--panel);
  border-top: 1px solid var(--line);
}
.result p {
  margin: 0;
  line-height: 1.5;
}
.result p + p {
  margin-top: 0.35rem;
}
.error {
  color: var(--warning);
}
@container (max-width: 38rem) {
  .groups {
    grid-template-columns: minmax(0, 1fr);
  }
  .control-group:nth-child(even) {
    border-left: 0;
  }
}
</style>
