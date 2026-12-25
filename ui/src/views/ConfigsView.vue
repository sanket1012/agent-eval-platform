<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '../api';
import DeleteBar from '../components/DeleteBar.vue';
import Pager from '../components/Pager.vue';
import PageHeader from '../components/PageHeader.vue';
import SortTh from '../components/SortTh.vue';
import { useSort } from '../sort';
import { usePager } from '../pager';
import { deleteSummary, useDeleteMode } from '../deleteMode';
import { RouterLink } from 'vue-router';
import { dt, harnessName, modelParts, settingChips, shortHash } from '../format';
import type { ConfigVersion, ModelEntry } from '../types';

const configs = ref<ConfigVersion[]>([]);
const models = ref<Record<string, ModelEntry>>({});
const harnesses = ref<string[]>([]);
const form = ref({ name: '', harness: '', model: '', memory: false, skills: false, temperature: 0, extra: '' });
const err = ref('');
const ok = ref('');
const msg = ref('');   // outcome of a delete, shown in the header (the create form's messages live inside the form)
const creating = ref(false);

async function load() {
  [configs.value, models.value, harnesses.value] = await Promise.all([api.configs(), api.models(), api.harnesses()]);
  if (!form.value.harness) form.value.harness = harnesses.value[0] ?? 'minimal';
  if (!form.value.model) form.value.model = Object.keys(models.value)[0] ?? '';
  if (!configs.value.length) creating.value = true;
}
onMounted(load);
const search = ref('');
const found = computed(() => {
  const q = search.value.trim().toLowerCase();
  return q ? configs.value.filter((c) => [c.name, c.hash, c.spec.harness, c.spec.model].some((x) => String(x).toLowerCase().includes(q))) : configs.value;
});
const sort = useSort(() => found.value, {
  name: (c) => c.name.toLowerCase(), version: (c) => c.version, created: (c) => c.created_at, harness: (c) => harnessName(c.spec.harness), model: (c) => c.spec.model,
  memory: (c) => (settingChips(c.spec.settings).memory.tone === 'on' ? 1 : 0), skills: (c) => (settingChips(c.spec.settings).skills.tone === 'on' ? 1 : 0),
  temp: (c) => Number(settingChips(c.spec.settings).temperature) || 0,
});

const pager = usePager(sort.sorted);

const settings = computed(() => {
  let extra: Record<string, unknown> = {};
  if (form.value.extra.trim()) { try { extra = JSON.parse(form.value.extra); } catch { return null; } }
  return { memory: form.value.memory, skills: form.value.skills, temperature: form.value.temperature, ...extra };
});
const price = (m: string) => { const e = models.value[m]; return e?.price_in_per_m != null ? `$${e.price_in_per_m} in / $${e.price_out_per_m} out per 1M tokens` : 'no price listed'; };

// Delete: pick config versions, confirm, gone. A version an experiment ran cannot be picked (its results need it).
const del = useDeleteMode();
const delBusy = ref(false);
const delErr = ref('');
const label = (hash: string) => { const c = configs.value.find((x) => x.hash === hash); return c ? `${c.name} v${c.version}` : hash; };
const pickedLabels = computed(() => del.picked.value.map(label));
const deletable = computed(() => pager.slice.value.filter((c) => !c.used_by).map((c) => c.hash));
async function confirmDelete() {
  delBusy.value = true; delErr.value = '';
  try {
    const r = await api.deleteConfigs(del.picked.value);
    msg.value = deleteSummary('config version', r);
    del.stop(); await load();
  } catch (e) { delErr.value = (e as Error).message; } finally { delBusy.value = false; }
}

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
    <span v-if="msg" class="muted">{{ msg }}</span>
    <button v-if="!del.selecting.value" class="btn danger" @click="del.start()">Delete</button>
    <button class="btn primary" @click="creating = !creating">{{ creating ? 'Close' : 'Create config' }}</button>
  </PageHeader>
  <div class="page-content">
    <DeleteBar v-if="del.selecting.value" noun="config version" :labels="pickedLabels" :busy="delBusy" :error="delErr" @cancel="del.stop()" @confirm="confirmDelete" />
    <div v-if="creating" class="card">
      <h2>Create a Config</h2>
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
    <div class="card row">
      <label class="inline-select">Search<input v-model="search" type="text" placeholder="config name, harness or model" style="width: 260px" /></label>
    </div>
    <div class="card flush">
      <div class="cfg-scroll">
      <table class="compact">
        <thead><tr><th v-if="del.selecting.value" style="width: 44px"><input type="checkbox" aria-label="Select all on this page" :checked="deletable.length > 0 && deletable.every(del.has)" :disabled="!deletable.length" @change="del.pickMany(deletable, ($event.target as HTMLInputElement).checked)" /></th><SortTh :s="sort.state" k="name">Config</SortTh><SortTh :s="sort.state" k="version">Version</SortTh><SortTh :s="sort.state" k="created">Created</SortTh><SortTh :s="sort.state" k="harness">Harness</SortTh><SortTh :s="sort.state" k="model">Model</SortTh><SortTh :s="sort.state" k="memory">Memory</SortTh><SortTh :s="sort.state" k="skills">Skills</SortTh><SortTh :s="sort.state" k="temp" class="num">Temp.</SortTh><th>Other</th></tr></thead>
        <tbody>
          <tr v-for="c in pager.slice.value" :key="c.hash">
            <td v-if="del.selecting.value" class="nowrap"><input v-if="!c.used_by" type="checkbox" :checked="del.has(c.hash)" :aria-label="`Select ${c.name} v${c.version}`" @change="del.toggle(c.hash)" /><span v-else class="muted" :title="`Used by ${c.used_by} experiment${c.used_by === 1 ? '' : 's'}, so it cannot be deleted`">in use</span></td>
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
          <tr v-if="!found.length"><td :colspan="del.selecting.value ? 10 : 9" class="muted" style="padding: 20px">{{ configs.length ? 'No configs match.' : 'No configs yet. Use “Create config” above.' }}</td></tr>
        </tbody>
      </table>
      </div>
      <Pager always v-model:page="pager.page.value" v-model:size="pager.size.value" :total="pager.total.value" />
    </div>
  </div>
</template>

<style scoped>
/* The table scrolls inside the card, so the search row above and the pager below stay on screen. */
.cfg-scroll { max-height: calc(100vh - 270px); min-height: 240px; overflow: auto; }
.cfg-scroll thead th { position: sticky; top: 0; z-index: 1; }
.grid3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
</style>
