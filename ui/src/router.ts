import { createRouter, createWebHistory } from 'vue-router';

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'home', component: () => import('./views/HomeView.vue') },
    { path: '/dashboard', name: 'dashboard', component: () => import('./views/DashboardView.vue') },
    { path: '/experiments', name: 'experiments', component: () => import('./views/ExperimentsView.vue') },
    { path: '/new', name: 'new', component: () => import('./views/NewExperimentView.vue') },
    { path: '/experiments/:id', name: 'experiment', component: () => import('./views/ExperimentView.vue'), props: true },
    { path: '/trials/:id', name: 'trial', component: () => import('./views/TrialView.vue'), props: true },
    { path: '/configs', name: 'configs', component: () => import('./views/ConfigsView.vue') },
    { path: '/tasks', name: 'tasks', component: () => import('./views/TasksView.vue') },
    { path: '/tasks/new', name: 'task-new', component: () => import('./views/TaskEditorView.vue') },
    { path: '/tasks/:id/edit', name: 'task-edit', component: () => import('./views/TaskEditorView.vue'), props: true },
  ],
  scrollBehavior: (to, _from, saved) => saved ?? (to.hash ? { el: to.hash, top: 70 } : { top: 0 }),
});
