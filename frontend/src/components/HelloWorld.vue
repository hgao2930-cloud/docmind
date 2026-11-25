<template>
  <h3>HealthCheck</h3>
  <div>{{ status }}</div>
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue';

const status = ref<'ok' | 'error' | 'loading'>('loading')
onMounted(async () => {
  const value = await fetch('/api/health')
  status.value = await value.json()
})
</script>

<style scoped></style>