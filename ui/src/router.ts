import { createRouter, createWebHistory } from 'vue-router';

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'experiments', component: () => import('./views/ExperimentsView.vue') },
    { path: '/new', name: 'new', component: () => import('./views/NewExperimentView.vue') },
    { path: '/experiments/:id', name: 'experiment', component: () => import('./views/ExperimentView.vue'), props: true },
    { path: '/trials/:id', name: 'trial', component: () => import('./views/TrialView.vue'), props: true },
    { path: '/configs', name: 'configs', component: () => import('./views/ConfigsView.vue') },
    { path: '/tasks', name: 'tasks', component: () => import('./views/TasksView.vue') },
  ],
  scrollBehavior: (to, _from, saved) => saved ?? (to.hash ? { el: to.hash, top: 70 } : { top: 0 }),
});
