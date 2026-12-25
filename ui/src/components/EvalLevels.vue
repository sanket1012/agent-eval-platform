<script setup lang="ts">
import { RouterLink, type RouteLocationRaw } from 'vue-router';

/** One agent run, with the evaluation levels drawn as lenses over the part of the run each one looks at. */
defineProps<{ links: { outcome: RouteLocationRaw; trajectory: RouteLocationRaw; component: RouteLocationRaw; cost: RouteLocationRaw; reliability: RouteLocationRaw } }>();
</script>

<template>
  <div class="lv">
    <div class="run">
      <div class="node"><b>Task</b><span>prompt + files</span></div><i class="arr">→</i>
      <div class="node agent"><b>Agent</b><span class="parts"><em>model</em><em>memory</em><em>skills</em><em>tools</em></span></div><i class="arr">→</i>
      <div class="node"><b>Tool calls</b><span>what it did</span></div><i class="arr">→</i>
      <div class="node"><b>Final answer</b><span>reply + files</span></div>
    </div>

    <div class="lenses">
      <RouterLink class="lens comp" :to="links.component" style="grid-column: 3">
        <small>Component</small><b>Which part matters?</b><span>Switch one part, keep the rest</span>
      </RouterLink>
      <RouterLink class="lens traj" :to="links.trajectory" style="grid-column: 5">
        <small>Trajectory</small><b>Right way to get there?</b><span>Tool, arguments, order, extra calls</span>
      </RouterLink>
      <RouterLink class="lens out" :to="links.outcome" style="grid-column: 7">
        <small>Task outcome</small><b>Did it solve it?</b><span>Checks + judge, pass rate, verdict</span>
      </RouterLink>
    </div>

    <div class="wraps">
      <RouterLink class="wrap" :to="links.cost"><small>Efficiency</small><span>tokens · cost · time per trial, over the whole run</span></RouterLink>
      <RouterLink class="wrap" :to="links.reliability"><small>Reliability</small><span>N trials of every task, noise made visible</span></RouterLink>
    </div>
  </div>
</template>

<style scoped>
.lv { --cols: minmax(0, 1fr) 26px minmax(0, 1fr) 26px minmax(0, 1fr) 26px minmax(0, 1fr); }
.run, .lenses { display: grid; grid-template-columns: var(--cols); align-items: stretch; }
.node { background: var(--gray50); border: 1px solid var(--line-input); border-radius: var(--radius); padding: 12px 14px; text-align: center; display: flex; flex-direction: column; gap: 4px; justify-content: center; min-height: 72px; }
.node b { font-size: 14px; } .node span { color: var(--muted); font-size: 12px; }
.node.agent { background: var(--primary-bg); border-color: var(--primary-line); }
.parts { display: flex; gap: 6px; justify-content: center; flex-wrap: wrap; }
.parts em { font-style: normal; background: #fff; border: 1px solid var(--primary-line); color: var(--primary); border-radius: 999px; padding: 0 8px; font-size: 12px; }
.arr { align-self: center; text-align: center; color: var(--placeholder); font-style: normal; font-size: 16px; }

.lenses { margin-top: 0; }
.lens { position: relative; margin-top: 18px; padding: 10px 14px; border: 1px solid var(--line); border-top: 3px solid var(--c, var(--line-input)); border-radius: var(--radius); background: #fff; color: var(--ink); display: flex; flex-direction: column; gap: 2px; text-decoration: none; transition: box-shadow .15s, transform .15s; }
.lens::before { content: ''; position: absolute; left: 50%; top: -19px; height: 18px; border-left: 2px dashed var(--c, var(--line-input)); }
.lens:hover { box-shadow: var(--shadow-md, 0 4px 12px rgba(16, 24, 40, .12)); transform: translateY(-1px); text-decoration: none; color: var(--ink); }
.lens small, .wrap small { color: var(--c, var(--ink3)); font-weight: 600; font-size: 12px; text-transform: uppercase; letter-spacing: .02em; }
.lens b { font-size: 14px; } .lens span { color: var(--muted); font-size: 12px; }
.comp { --c: var(--good); } .traj { --c: #7a5af8; } .out { --c: var(--primary); }

.wraps { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 14px; }
.wrap { display: flex; align-items: baseline; gap: 10px; padding: 8px 14px; border: 1px dashed var(--line-input); border-radius: var(--radius); background: var(--gray50); color: var(--ink); text-decoration: none; }
.wrap span { color: var(--muted); font-size: 12px; }
.wrap:hover { background: #fff; text-decoration: none; color: var(--ink); }
@media (max-width: 1000px) { .run, .lenses { display: flex; flex-direction: column; } .arr { transform: rotate(90deg); } .lens { margin-top: 10px; } .lens::before { display: none; } .wraps { grid-template-columns: 1fr; } }
</style>
