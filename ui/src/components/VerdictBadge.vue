<script setup lang="ts">
import { computed } from 'vue';
import { VERDICTS } from '../format';
import type { Verdict } from '../types';

const props = defineProps<{ verdict: Verdict }>();
const v = computed(() => VERDICTS[props.verdict]);
</script>

<template><span class="badge" :class="v.cls" :title="v.blurb">{{ v.icon }} {{ v.label }}</span></template>
