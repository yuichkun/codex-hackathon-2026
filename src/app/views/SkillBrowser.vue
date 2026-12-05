<!-- Lists the available rules and lets a musician place one in the selected track's loop. -->
<script setup lang="ts">
defineProps<{
  skills: readonly { name: string; title: string; description: string }[];
  track?: string;
  grooveMaterial?: boolean;
}>();

const emit = defineEmits<{ place: [name: string] }>();
</script>

<template>
  <section class="skill-browser" aria-label="Skill library">
    <header>
      <h2 class="own-heading">Skill library</h2>
      <span>{{
        track === undefined ? 'Select a track to place a skill.' : `Place on ${track}`
      }}</span>
    </header>
    <ul v-if="skills.length">
      <li v-for="skill in skills" :key="skill.name">
        <h3>{{ skill.title }}</h3>
        <p>{{ skill.description }}</p>
        <button
          type="button"
          :disabled="track === undefined"
          :aria-label="
            skill.name === 'drum-groove' && grooveMaterial
              ? `Place ${skill.title} on selected phrase`
              : `Place ${skill.title} in loop`
          "
          @click="emit('place', skill.name)"
        >
          {{
            skill.name === 'drum-groove' && grooveMaterial ? 'Use selected phrase' : 'Place in loop'
          }}
        </button>
      </li>
    </ul>
    <p v-else class="empty">No skills available.</p>
  </section>
</template>

<style scoped>
.skill-browser {
  padding: 14px 16px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--bg);
}
header {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 8px 12px;
}
h2,
h3,
p {
  margin: 0;
}
h2 {
  font-size: 16px;
}
h3 {
  font-size: 14px;
}
header span,
p {
  color: var(--muted);
}
ul {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 190px), 1fr));
  gap: 12px 20px;
  padding: 0;
  margin: 12px 0 0;
  list-style: none;
}
li {
  display: grid;
  grid-template-rows: auto 1fr auto;
  justify-items: start;
  gap: 5px;
  border-top: 1px solid var(--line);
  padding-top: 10px;
  overflow-wrap: anywhere;
}
li p {
  line-height: 1.4;
}
li button {
  margin-top: 4px;
}
.empty {
  margin-top: 8px;
}
</style>
