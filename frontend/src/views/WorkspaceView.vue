<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import {
  fetchHealth,
  type DocumentRecord,
  type HealthResponse,
} from '@/api/documents';
import ChatPanel from '@/components/ChatPanel.vue';
import ChunkPreviewDrawer from '@/components/ChunkPreviewDrawer.vue';
import DocumentSidebar from '@/components/DocumentSidebar.vue';
import { useChat } from '@/composables/useChat';
import { useDocuments } from '@/composables/useDocuments';

const {
  documents,
  loading,
  uploading,
  retryingIds,
  deletingIds,
  selectedScopeId,
  selectedDocument,
  processingCount,
  readyDocuments,
  totalChunks,
  notice,
  loadDocuments,
  handleUpload,
  handleRetry,
  handleDelete,
  selectScope,
  dismissNotice,
} = useDocuments();

const {
  conversations,
  activeConversationId,
  messages,
  loadingMessages,
  streaming,
  streamingConversationIds,
  chatError,
  quota,
  loadConversations,
  loadQuota,
  selectConversation,
  startNewConversation,
  removeConversation,
  stopStreaming,
  sendQuestion,
  dismissError,
} = useChat();

const health = ref<HealthResponse | null>(null);
const healthError = ref(false);
const previewingDoc = ref<DocumentRecord | null>(null);
const mobileSidebarOpen = ref(false);

async function checkBackendHealth(): Promise<void> {
  try {
    healthError.value = false;
    health.value = await fetchHealth();
  } catch {
    healthError.value = true;
    health.value = null;
  }
}

function openChunkPreview(doc: DocumentRecord): void {
  previewingDoc.value = doc;
  mobileSidebarOpen.value = false;
}

function handleSelectScope(docId: string | null): void {
  selectScope(docId);
  mobileSidebarOpen.value = false;
}

function handleSendQuestion(question: string): void {
  void sendQuestion(question, selectedScopeId.value);
}

function handleSelectConversation(conversationId: string): void {
  void selectConversation(conversationId);
  const conv = conversations.value.find((c) => c.id === conversationId);
  if (conv?.documentId) {
    const isDocReady = readyDocuments.value.some(
      (doc) => doc.id === conv.documentId,
    );
    selectScope(isDocReady ? conv.documentId : null);
  } else {
    selectScope(null);
  }
}

function handleNewConversation(): void {
  startNewConversation();
  // 新建对话默认复位为“全部就绪文档”，避免误沿用上一个对话的单篇锁定
  selectScope(null);
}

watch(documents, (list) => {
  if (!previewingDoc.value) {
    return;
  }
  const latest = list.find((doc) => doc.id === previewingDoc.value?.id);
  if (!latest || latest.status !== 'ready') {
    previewingDoc.value = null;
  } else {
    previewingDoc.value = latest;
  }
});

onMounted(() => {
  void loadDocuments();
  void checkBackendHealth();
  void loadConversations();
  void loadQuota();
});
</script>

<template>
  <div class="workspace-shell">
    <div
      v-if="mobileSidebarOpen"
      class="mobile-backdrop"
      @click="mobileSidebarOpen = false"
    />

    <div class="sidebar-slot" :class="{ 'is-open': mobileSidebarOpen }">
      <DocumentSidebar
        :documents="documents"
        :loading="loading"
        :uploading="uploading"
        :processing-count="processingCount"
        :ready-count="readyDocuments.length"
        :selected-scope-id="selectedScopeId"
        :notice="notice"
        :retrying-ids="retryingIds"
        :deleting-ids="deletingIds"
        @upload="handleUpload"
        @refresh="loadDocuments()"
        @select-scope="handleSelectScope"
        @preview-chunks="openChunkPreview"
        @retry="handleRetry"
        @delete="handleDelete"
        @dismiss-notice="dismissNotice"
      />
    </div>

    <main class="main-stage">
      <header class="topbar">
        <div class="topbar-left">
          <button
            type="button"
            class="mobile-menu-btn"
            aria-label="打开文档侧边栏"
            @click="mobileSidebarOpen = true"
          >
            ☰ 知识库 ({{ documents.length }})
          </button>

          <div
            class="scope-pill"
            :class="{ 'is-single': Boolean(selectedDocument) }"
          >
            <span class="scope-pill-label">当前检索范围：</span>
            <strong v-if="selectedDocument" class="scope-name">
              限定单篇「{{ selectedDocument.title }}」
            </strong>
            <strong v-else>
              全部就绪文档（{{ readyDocuments.length }} 篇）
            </strong>
            <button
              v-if="selectedDocument"
              type="button"
              class="scope-reset-x"
              title="切回全部就绪文档"
              @click="selectScope(null)"
            >
              ✕ 切回全部
            </button>
          </div>
        </div>

        <button
          type="button"
          class="health-pill"
          :class="{
            'is-ok': health?.status === 'ok',
            'is-warn': health?.status === 'error' || healthError,
          }"
          title="点击重新检测后端与数据库连通性"
          @click="checkBackendHealth"
        >
          <i class="health-dot" />
          <span v-if="health?.status === 'ok'">PG · Redis 正常</span>
          <span v-else-if="health?.status === 'error'">
            依赖异常 (PG: {{ health.services.postgres }} / Redis:
            {{ health.services.redis }})
          </span>
          <span v-else-if="healthError">后端 API 未连接</span>
          <span v-else>检测后端状态...</span>
        </button>
      </header>

      <ChatPanel
        :conversations="conversations"
        :active-conversation-id="activeConversationId"
        :messages="messages"
        :loading-messages="loadingMessages"
        :streaming="streaming"
        :streaming-conversation-ids="streamingConversationIds"
        :chat-error="chatError"
        :quota="quota"
        :selected-document="selectedDocument"
        :ready-doc-count="readyDocuments.length"
        :total-chunks="totalChunks"
        @send="handleSendQuestion"
        @stop="stopStreaming"
        @select-conversation="handleSelectConversation"
        @new-conversation="handleNewConversation"
        @delete-conversation="removeConversation"
        @dismiss-error="dismissError"
      />
    </main>

    <ChunkPreviewDrawer
      :document="previewingDoc"
      @close="previewingDoc = null"
    />
  </div>
</template>

<style scoped>
.workspace-shell {
  height: 100%;
  width: 100%;
  display: flex;
  background: var(--bg-app);
  position: relative;
}

.sidebar-slot {
  height: 100%;
  flex-shrink: 0;
}

.main-stage {
  flex: 1;
  min-width: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.topbar {
  height: 54px;
  flex-shrink: 0;
  padding: 0 20px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-surface);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.topbar-left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.mobile-menu-btn {
  display: none;
  padding: 6px 10px;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 600;
  flex-shrink: 0;
}

.scope-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 4px 10px 4px 12px;
  border-radius: 999px;
  background: var(--bg-subtle);
  border: 1px solid var(--border);
  font-size: 12px;
  color: var(--text-secondary);
}

.scope-pill.is-single {
  background: var(--warning-bg);
  border-color: var(--warning-border);
  color: var(--warning-text);
}

.scope-pill strong {
  color: var(--text-primary);
}

.scope-pill.is-single strong {
  color: var(--warning-text);
}

.scope-name {
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.scope-reset-x {
  flex-shrink: 0;
  margin-left: 6px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--warning-border);
  background: #ffffff;
  color: var(--warning-text);
  font-size: 11px;
  font-weight: 600;
  line-height: 1.3;
  transition: background 0.15s, border-color 0.15s;
}

.scope-reset-x:hover {
  background: #fef3c7;
  border-color: #f59e0b;
}

.health-pill {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 11px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg-app);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  transition: background 0.15s;
}

.health-pill:hover {
  background: var(--bg-subtle);
}

.health-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: #94a3b8;
}

.health-pill.is-ok {
  background: var(--success-bg);
  border-color: var(--success-border);
  color: var(--success-text);
}

.health-pill.is-ok .health-dot {
  background: #10b981;
}

.health-pill.is-warn {
  background: var(--danger-bg);
  border-color: var(--danger-border);
  color: var(--danger-text);
}

.health-pill.is-warn .health-dot {
  background: #f43f5e;
}

.mobile-backdrop {
  display: none;
}

@media (max-width: 900px) {
  .mobile-menu-btn {
    display: inline-flex;
    align-items: center;
  }

  .mobile-backdrop {
    display: block;
    position: fixed;
    inset: 0;
    z-index: 30;
    background: rgba(15, 23, 42, 0.35);
  }

  .sidebar-slot {
    position: fixed;
    top: 0;
    left: 0;
    bottom: 0;
    z-index: 40;
    transform: translateX(-100%);
    transition: transform 0.2s ease;
  }

  .sidebar-slot.is-open {
    transform: translateX(0);
  }

  .topbar {
    padding: 0 14px;
  }
}
</style>
