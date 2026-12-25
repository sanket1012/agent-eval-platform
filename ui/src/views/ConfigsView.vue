<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '../api';
import PageHeader from '../components/PageHeader.vue';
import { RouterLink } from 'vue-router';
import { dt, harnessName, modelParts, settingChips, shortHash } from '../format';
import type { ConfigVersion, ModelEntry } from '../types';

const configs = ref<ConfigVersion[]>([]);
const models = ref<Record<string, ModelEntry>>({});
const harnesses = ref<string[]>([]);
const form = ref({ name: '', harness: '', model: '', memory: false, skills: false, temperature: 0, extra: '' });
const err = ref('');
const ok = ref('');
const creating = ref(false);

async function load() {
  [configs.value, models.value, harnesses.value] = await Promise.all([api.configs(), api.models(), api.harnesses()]);
  if (!form.value.harness) form.value.harness = harnesses.value[0] ?? 'minimal';
  if (!form.value.model) form.value.model = Object.keys(models.value)[0] ?? '';
  if (!configs.value.length) creating.value = true;
}
onMounted(load);

const settings = computed(() => {
  let extra: Record<string, unknown> = {};
  if (form.value.extra.trim()) { try { extra = JSON.parse(form.value.extra); } catch { return null; } }
  return { memory: form.value.memory, skills: form.value.skills, temperature: form.value.temperature, ...extra };
});
const price = (m: string) => { const e = models.value[m]; return e?.price_in_per_m != null ? `$${e.price_in_per_m} in / $${e.price_out_per_m} out per 1M tokens` : 'no price listed'; };

async function create() {
  err.value = ''; ok.value = '';
  if (!settings.value) { err.value = 'Extra settings is not valid JSON.'; return; }
  try {
    const r = await api.createConfig({ name: form.value.name.trim(), harness: form.value.harness, model: form.value.model, settings: settings.value });
    ok.value = r.created ? `Created ${r.name} version ${r.version}.` : `Identical to existing ${r.name} version ${r.version}; nothing new created.`;
    await load();
  } catch (e) { err.value = (e as Error).message; }
}
</script>

<template>
  <PageHeader title="Configs" caption="Harness × model × settings. A change makes a new version.">
    <button class="btn primary" @click="creating = !creating">{{ creating ? 'Close' : 'Create config' }}</button>
  </PageHeader>
  <div class="page-content">
    <div v-if="creating" class="card">
      <h2>Create a config</h2>
      <div class="grid3">
        <label class="field"><span>Name</span><input v-model="form.name" type="text" placeholder="e.g. hermes-gpt4omini-ms" />
          <div class="hint">Same name, new content = next version.</div></label>
        <label class="field"><span>Harness</span><select v-model="form.harness"><option v-for="h in harnesses" :key="h">{{ h }}</option></select></label>
        <label class="field"><span>Model</span><select v-model="form.model"><option v-for="(_, m) in models" :key="m">{{ m }}</option></select><div class="hint">{{ price(form.model) }}</div></label>
      </div>
      <div class="row" style="margin-bottom: 12px">
        <label><input v-model="form.memory" type="checkbox" /> memory</label>
        <label><input v-model="form.skills" type="checkbox" /> skills</label>
        <label style="display: flex; align-items: center; gap: 6px">temperature <input v-model.number="form.temperature" type="number" step="0.1" min="0" max="2" style="width: 80px" /></label>
      </div>
      <label class="field"><span>Extra settings (JSON, optional)</span><textarea v-model="form.extra" placeholder='{"max_steps": 30}' /></label>
      <div v-if="err" class="alert err">{{ err }}</div><div v-if="ok" class="alert info">{{ ok }} <RouterLink to="/new">Use in an experiment →</RouterLink></div>
      <button class="btn primary" :disabled="!form.name.trim() || !form.model" @click="create">Create</button>
    </div>
    <div class="card flush">
      <table class="compact">
        <thead><tr><th>Config</th><th>Version</th><th>Created</th><th>Harness</th><th>Model</th><th>Memory</th><th>Skills</th><th class="num">Temp.</th><th>Other</th></tr></thead>
        <tbody>
          <tr v-for="c in configs" :key="c.hash">
            <td class="nowrap"><b>{{ c.name }}</b><div class="hint mono" :title="c.hash">{{ shortHash(c.hash) }}</div></td>
            <td class="nowrap">v{{ c.version }}</td>
            <td class="nowrap muted">{{ dt(c.created_at) }}</td>
            <td class="nowrap">{{ harnessName(c.spec.harness) }}</td>
            <td><span class="mono nowrap">{{ modelParts(c.spec.model).name }}</span><div class="hint">{{ modelParts(c.spec.model).provider }}</div></td>
            <td><span class="chip" :class="`t-${settingChips(c.spec.settings).memory.tone}`">{{ settingChips(c.spec.settings).memory.text }}</span></td>
            <td><span class="chip" :class="`t-${settingChips(c.spec.settings).skills.tone}`">{{ settingChips(c.spec.settings).skills.text }}</span></td>
            <td class="num">{{ settingChips(c.spec.settings).temperature }}</td>
            <td><span v-for="o in settingChips(c.spec.settings).other" :key="o.key" class="chip">{{ o.text }}</span></td>
          </tr>
          <tr v-if="!configs.length"><td colspan="9" class="muted" style="padding: 20px">No configs yet. Use “Create config” above.</td></tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<style scoped>
.grid3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
</style>
