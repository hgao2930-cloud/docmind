<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import {
  fetchHealth,
  type DocumentRecord,
  type HealthResponse,
} from '@/api/documents';
import ChunkPreviewDrawer from '@/components/ChunkPreviewDrawer.vue';
import DocumentSidebar from '@/components/DocumentSidebar.vue';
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

          <div class="scope-pill">
            <span class="scope-pill-label">当前检索范围：</span>
            <strong v-if="selectedDocument">
              限定单篇「{{ selectedDocument.title }}」
            </strong>
            <strong v-else>
              全部就绪文档（{{ readyDocuments.length }} 篇）
            </strong>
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

      <div class="stage-content">
        <div class="stage-container">
          <section class="hero-card">
            <div class="hero-badge">Phase 2 已打通 · 文档异步入库闭环</div>
            <h1>知识库已准备就绪，右侧 AI 问答区即将上线</h1>
            <p class="hero-desc">
              当前工作台已连通「文档上传 → SHA-256 指纹去重 → BullMQ 异步队列 →
              文本解析与分块 → 1024 维向量写入 PostgreSQL」。你可以直接在左侧管理文档、切换检索范围并查看原文切片。
            </p>

            <div class="stats-grid">
              <div class="stat-box">
                <div class="stat-value">{{ documents.length }}</div>
                <div class="stat-label">文档总数</div>
              </div>
              <div class="stat-box">
                <div class="stat-value">{{ readyDocuments.length }}</div>
                <div class="stat-label">已就绪可检索</div>
              </div>
              <div class="stat-box">
                <div class="stat-value">{{ totalChunks }}</div>
                <div class="stat-label">累计向量切片</div>
              </div>
            </div>
          </section>

          <section class="cards-row">
            <div class="info-card">
              <h2>当前可验收交互</h2>
              <ol class="guide-list">
                <li>
                  在左侧拖拽或点击上传一份
                  <code>.pdf</code> / <code>.md</code> / <code>.txt</code>
                  文档，观察状态徽章自动流转到「就绪」。
                </li>
                <li>
                  点击任意就绪卡片上的<strong>「切片预览」</strong>，在右侧抽屉查看切好的原文分块与字数统计。
                </li>
                <li>
                  连续上传同一份文件两次，体验
                  <code>SHA-256</code> 指纹去重与秒级复用提示。
                </li>
                <li>
                  点击就绪文档卡片切换<strong>「全部 / 单篇」</strong>检索作用域，或测试删除文档清理磁盘与切片。
                </li>
              </ol>
            </div>

            <div class="info-card next-phase-card">
              <h2>下一步：Phase 3 AI 流式问答区</h2>
              <p class="next-phase-desc">
                这里将承载完整的 RAG 对话体验，直接复用你刚刚建立好的切片向量与检索作用域：
              </p>
              <ul class="roadmap-list">
                <li><code>pgvector</code> 余弦 Top-K 语义召回与防幻觉阈值兜底</li>
                <li>SSE 逐字流式输出 + <code>AbortController</code> 随时停止生成</li>
                <li>回答末尾自动挂载 <code>[1][2]</code> 原文引用溯源卡片</li>
                <li>Redis 滑动窗口限流、日额度熔断与 <code>kb:version</code> 缓存</li>
              </ul>
            </div>
          </section>
        </div>
      </div>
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
  height: 58px;
  flex-shrink: 0;
  padding: 0 22px;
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
  padding: 5px 12px;
  border-radius: 999px;
  background: var(--bg-subtle);
  border: 1px solid var(--border);
  font-size: 12px;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.scope-pill strong {
  color: var(--text-primary);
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

.stage-content {
  flex: 1;
  overflow-y: auto;
  padding: 28px 24px;
}

.stage-container {
  max-width: 820px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.hero-card {
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: 14px;
  padding: 24px;
  box-shadow: var(--shadow-sm);
}

.hero-badge {
  display: inline-block;
  font-size: 11px;
  font-weight: 600;
  color: var(--accent-hover);
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  padding: 3px 9px;
  border-radius: 999px;
  margin-bottom: 10px;
}

.hero-card h1 {
  margin: 0;
  font-size: 21px;
  font-weight: 700;
  color: var(--text-primary);
  line-height: 1.35;
}

.hero-desc {
  margin: 10px 0 0;
  font-size: 13px;
  color: var(--text-secondary);
  line-height: 1.65;
}

.stats-grid {
  margin-top: 18px;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

.stat-box {
  padding: 14px 16px;
  border-radius: 10px;
  background: var(--bg-app);
  border: 1px solid var(--border);
}

.stat-value {
  font-size: 24px;
  font-weight: 700;
  font-family: var(--mono);
  color: var(--text-primary);
  line-height: 1.2;
}

.stat-label {
  margin-top: 4px;
  font-size: 12px;
  color: var(--text-muted);
}

.cards-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

.info-card {
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: 14px;
  padding: 20px;
  box-shadow: var(--shadow-sm);
}

.info-card h2 {
  margin: 0 0 12px;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary);
}

.guide-list,
.roadmap-list {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 9px;
  font-size: 13px;
  color: var(--text-secondary);
  line-height: 1.6;
}

.next-phase-card {
  background: linear-gradient(180deg, #ffffff 0%, #f8faff 100%);
}

.next-phase-desc {
  margin: 0 0 10px;
  font-size: 13px;
  color: var(--text-secondary);
  line-height: 1.6;
}

code {
  font-family: var(--mono);
  font-size: 12px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--bg-subtle);
  color: var(--text-primary);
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

  .cards-row {
    grid-template-columns: 1fr;
  }

  .stats-grid {
    grid-template-columns: 1fr;
  }

  .topbar {
    padding: 0 14px;
  }

  .stage-content {
    padding: 16px 14px;
  }
}
</style>
