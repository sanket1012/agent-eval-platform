<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '../api';
import { shortHash } from '../format';
import type { ConfigVersion, ModelEntry } from '../types';

const configs = ref<ConfigVersion[]>([]);
const models = ref<Record<string, ModelEntry>>({});
const harnesses = ref<string[]>([]);
const form = ref({ name: '', harness: '', model: '', memory: false, skills: false, temperature: 0, extra: '' });
const err = ref('');
const ok = ref('');

async function load() {
  [configs.value, models.value, harnesses.value] = await Promise.all([api.configs(), api.models(), api.harnesses()]);
  if (!form.value.harness) form.value.harness = harnesses.value[0] ?? 'minimal';
  if (!form.value.model) form.value.model = Object.keys(models.value)[0] ?? '';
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
  <div class="page-head"><div><h1>Configs</h1><p class="sub">A config is harness × model × settings. Configs are immutable: changing one creates a new version, so an old experiment always points at exactly what it ran.</p></div></div>
  <div class="grid2" style="align-items: start">
    <div class="card" style="padding: 0">
      <table>
        <thead><tr><th>Name</th><th>Harness</th><th>Model</th><th>Settings</th><th>Hash</th></tr></thead>
        <tbody>
          <tr v-for="c in configs" :key="c.hash">
            <td><b>{{ c.name }}</b> <span class="muted">v{{ c.version }}</span></td><td>{{ c.spec.harness }}</td><td>{{ c.spec.model }}</td>
            <td><span v-for="(v, k) in c.spec.settings" :key="k" class="chip">{{ k }}={{ v }}</span></td><td class="mono muted">{{ shortHash(c.hash) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <div class="card">
      <h2>Create a config</h2>
      <label class="field"><span>Name</span><input v-model="form.name" type="text" placeholder="e.g. hermes-gpt4omini-ms" />
        <div class="hint">Reusing a name with different content creates the next version.</div></label>
      <div class="grid2">
        <label class="field"><span>Harness</span><select v-model="form.harness"><option v-for="h in harnesses" :key="h">{{ h }}</option></select></label>
        <label class="field"><span>Model</span><select v-model="form.model"><option v-for="(_, m) in models" :key="m">{{ m }}</option></select><div class="hint">{{ price(form.model) }}</div></label>
      </div>
      <div class="row" style="margin-bottom: 12px">
        <label><input v-model="form.memory" type="checkbox" /> memory</label>
        <label><input v-model="form.skills" type="checkbox" /> skills</label>
        <label style="display: flex; align-items: center; gap: 6px">temperature <input v-model.number="form.temperature" type="number" step="0.1" min="0" max="2" style="width: 80px" /></label>
      </div>
      <label class="field"><span>Extra settings (JSON, optional)</span><textarea v-model="form.extra" placeholder='{"max_steps": 30}' /></label>
      <div v-if="err" class="alert err">{{ err }}</div><div v-if="ok" class="alert info">{{ ok }}</div>
      <button class="btn primary" :disabled="!form.name.trim() || !form.model" @click="create">Create</button>
    </div>
  </div>
</template>
