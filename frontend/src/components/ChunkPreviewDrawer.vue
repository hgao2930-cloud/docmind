<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import {
  fetchDocumentChunks,
  type DocumentChunkRecord,
  type DocumentRecord,
} from '@/api/documents';

const props = defineProps<{
  document: DocumentRecord | null;
}>();

const emit = defineEmits<{
  close: [];
}>();

const chunks = ref<DocumentChunkRecord[]>([]);
const loading = ref(false);
const error = ref<string | null>(null);
const searchKeyword = ref('');

let requestToken = 0;

const filteredChunks = computed(() => {
  const kw = searchKeyword.value.trim().toLowerCase();
  if (!kw) {
    return chunks.value;
  }
  return chunks.value.filter(
    (chunk) =>
      chunk.content.toLowerCase().includes(kw) ||
      `#${chunk.chunkIndex + 1}`.includes(kw),
  );
});

function handleKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && props.document) {
    emit('close');
  }
}

watch(
  () => props.document?.id ?? null,
  async (docId) => {
    const currentToken = ++requestToken;
    searchKeyword.value = '';
    error.value = null;

    if (!docId) {
      chunks.value = [];
      loading.value = false;
      window.removeEventListener('keydown', handleKeydown);
      return;
    }

    window.addEventListener('keydown', handleKeydown);
    loading.value = true;
    chunks.value = [];

    try {
      const data = await fetchDocumentChunks(docId, 50);
      if (currentToken !== requestToken) {
        return;
      }
      chunks.value = data;
    } catch (err) {
      if (currentToken !== requestToken) {
        return;
      }
      error.value =
        err instanceof Error && err.message.trim()
          ? err.message
          : '加载切片列表失败';
    } finally {
      if (currentToken === requestToken) {
        loading.value = false;
      }
    }
  },
  { immediate: true },
);

onUnmounted(() => {
  requestToken++;
  window.removeEventListener('keydown', handleKeydown);
});
</script>

<template>
  <Teleport to="body">
    <div
      v-if="document"
      class="drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="文档切片预览"
      @click.self="emit('close')"
    >
      <aside class="drawer-panel">
        <header class="drawer-header">
          <div class="drawer-title-wrap">
            <div class="drawer-kicker">切片索引预览</div>
            <h2 class="drawer-title" :title="document.filename">
              {{ document.title }}
            </h2>
            <p class="drawer-subtitle">
              {{ document.filename }} · 共 {{ document.chunkCount }} 个切片
              <span v-if="document.chunkCount > 50">（当前展示前 50 块）</span>
            </p>
          </div>
          <button
            type="button"
            class="close-btn"
            aria-label="关闭切片预览"
            title="关闭 (Esc)"
            @click="emit('close')"
          >
            ✕
          </button>
        </header>

        <div class="drawer-toolbar">
          <input
            v-model="searchKeyword"
            type="search"
            class="search-input"
            placeholder="按关键词或序号（如 #1）筛选切片内容..."
          />
          <span v-if="!loading && !error" class="filter-count">
            {{ filteredChunks.length }} / {{ chunks.length }} 块
          </span>
        </div>

        <div class="drawer-body">
          <div v-if="loading" class="state-box">正在加载文档切片...</div>
          <div v-else-if="error" class="state-box state-error">
            {{ error }}
          </div>
          <div v-else-if="chunks.length === 0" class="state-box">
            暂无可展示的切片数据
          </div>
          <div v-else-if="filteredChunks.length === 0" class="state-box">
            没有匹配「{{ searchKeyword }}」的切片
          </div>

          <div v-else class="chunk-list">
            <article
              v-for="chunk in filteredChunks"
              :key="chunk.id"
              class="chunk-card"
            >
              <div class="chunk-card-meta">
                <span class="chunk-index">Chunk #{{ chunk.chunkIndex + 1 }}</span>
                <span class="chunk-tokens">{{ chunk.tokenCount }} 字符</span>
              </div>
              <pre class="chunk-content">{{ chunk.content }}</pre>
            </article>
          </div>
        </div>
      </aside>
    </div>
  </Teleport>
</template>

<style scoped>
.drawer-backdrop {
  position: fixed;
  inset: 0;
  z-index: 50;
  background: rgba(15, 23, 42, 0.36);
  backdrop-filter: blur(2px);
  display: flex;
  justify-content: flex-end;
}

.drawer-panel {
  width: min(560px, 100vw);
  height: 100%;
  background: var(--bg-surface);
  box-shadow: var(--shadow-drawer);
  display: flex;
  flex-direction: column;
  border-left: 1px solid var(--border);
}

.drawer-header {
  padding: 18px 20px 14px;
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.drawer-title-wrap {
  min-width: 0;
}

.drawer-kicker {
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--accent);
  margin-bottom: 4px;
}

.drawer-title {
  margin: 0;
  font-size: 17px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.drawer-subtitle {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--text-muted);
}

.close-btn {
  flex-shrink: 0;
  width: 30px;
  height: 30px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 14px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background 0.15s, color 0.15s;
}

.close-btn:hover {
  background: var(--bg-subtle);
  color: var(--text-primary);
}

.drawer-toolbar {
  padding: 12px 20px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-app);
  display: flex;
  align-items: center;
  gap: 10px;
}

.search-input {
  flex: 1;
  min-width: 0;
  padding: 7px 11px;
  border-radius: 7px;
  border: 1px solid var(--border-strong);
  background: var(--bg-surface);
  color: var(--text-primary);
  font-size: 13px;
  outline: none;
  transition: border-color 0.15s, box-shadow 0.15s;
}

.search-input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
}

.filter-count {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--text-muted);
  font-family: var(--mono);
}

.drawer-body {
  flex: 1;
  overflow-y: auto;
  padding: 16px 20px 24px;
}

.state-box {
  padding: 36px 16px;
  text-align: center;
  color: var(--text-muted);
  font-size: 13px;
}

.state-error {
  color: var(--danger-text);
  background: var(--danger-bg);
  border: 1px solid var(--danger-border);
  border-radius: 8px;
  padding: 14px 16px;
}

.chunk-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.chunk-card {
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg-surface);
  overflow: hidden;
  transition: border-color 0.15s;
}

.chunk-card:hover {
  border-color: var(--border-strong);
}

.chunk-card-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  background: var(--bg-subtle);
  border-bottom: 1px solid var(--border);
}

.chunk-index {
  font-size: 12px;
  font-weight: 600;
  font-family: var(--mono);
  color: var(--accent);
}

.chunk-tokens {
  font-size: 11px;
  color: var(--text-muted);
  font-family: var(--mono);
}

.chunk-content {
  margin: 0;
  padding: 12px;
  font-family: var(--sans);
  font-size: 13px;
  line-height: 1.65;
  color: var(--text-primary);
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
