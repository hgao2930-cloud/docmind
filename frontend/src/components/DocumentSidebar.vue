<script setup lang="ts">
import { ref } from 'vue';
import type { DocumentRecord, DocumentStatus } from '@/api/documents';
import type { DocumentNotice } from '@/composables/useDocuments';

const props = defineProps<{
  documents: DocumentRecord[];
  loading: boolean;
  uploading: boolean;
  processingCount: number;
  readyCount: number;
  selectedScopeId: string | null;
  notice: DocumentNotice | null;
  retryingIds: Set<string>;
  deletingIds: Set<string>;
}>();

const emit = defineEmits<{
  upload: [file: File];
  refresh: [];
  selectScope: [docId: string | null];
  previewChunks: [doc: DocumentRecord];
  retry: [doc: DocumentRecord];
  delete: [doc: DocumentRecord];
  dismissNotice: [];
}>();

const fileInputRef = ref<HTMLInputElement | null>(null);
const isDragOver = ref(false);
const pendingDeleteId = ref<string | null>(null);

function triggerFilePicker(): void {
  if (props.uploading) {
    return;
  }
  fileInputRef.value?.click();
}

function onFileChange(event: Event): void {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  // 每次选择后立即清空 input 值，保证连续重传同一份文件（测 SHA-256 去重）也能触发 change
  input.value = '';
  if (file) {
    emit('upload', file);
  }
}

function onDragEnter(): void {
  if (!props.uploading) {
    isDragOver.value = true;
  }
}

function onDragOver(): void {
  if (!props.uploading) {
    isDragOver.value = true;
  }
}

function onDragLeave(event: DragEvent): void {
  const current = event.currentTarget as HTMLElement | null;
  const related = event.relatedTarget as Node | null;
  if (current && related && current.contains(related)) {
    return;
  }
  isDragOver.value = false;
}

function onDrop(event: DragEvent): void {
  isDragOver.value = false;
  if (props.uploading) {
    return;
  }
  const file = event.dataTransfer?.files?.[0];
  if (file) {
    emit('upload', file);
  }
}

function getExtLabel(filename: string): string {
  const dotIdx = filename.lastIndexOf('.');
  if (dotIdx === -1) {
    return 'DOC';
  }
  return filename.slice(dotIdx + 1).toUpperCase();
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getStatusLabel(doc: DocumentRecord): string {
  switch (doc.status) {
    case 'queued':
      return '排队中';
    case 'parsing':
      return '解析切片中';
    case 'embedding':
      return '向量化中';
    case 'ready':
      return `就绪 · ${doc.chunkCount} 块`;
    case 'failed':
      return '处理失败';
  }
}

function isProcessingStatus(status: DocumentStatus): boolean {
  return status === 'queued' || status === 'parsing' || status === 'embedding';
}

function onCardClick(doc: DocumentRecord): void {
  if (doc.status !== 'ready') {
    return;
  }
  const nextScope = props.selectedScopeId === doc.id ? null : doc.id;
  emit('selectScope', nextScope);
}

function confirmDelete(doc: DocumentRecord): void {
  pendingDeleteId.value = null;
  emit('delete', doc);
}
</script>

<template>
  <aside class="sidebar">
    <header class="sidebar-header">
      <div class="brand-row">
        <span class="brand-logo" aria-hidden="true">D</span>
        <div>
          <div class="brand-name">DocMind</div>
          <div class="brand-sub">知识库文档工作台</div>
        </div>
      </div>

      <button
        type="button"
        class="icon-btn"
        :disabled="loading"
        title="刷新文档列表"
        @click="emit('refresh')"
      >
        <span :class="{ spinning: loading }">↻</span>
      </button>
    </header>

    <section class="upload-section">
      <input
        ref="fileInputRef"
        type="file"
        accept=".pdf,.md,.txt"
        class="hidden-input"
        @change="onFileChange"
      />
      <div
        role="button"
        tabindex="0"
        class="dropzone"
        :class="{
          'is-dragover': isDragOver,
          'is-uploading': uploading,
        }"
        @click="triggerFilePicker"
        @keydown.enter.space.prevent="triggerFilePicker"
        @dragenter.prevent="onDragEnter"
        @dragover.prevent="onDragOver"
        @dragleave.prevent="onDragLeave"
        @drop.prevent="onDrop"
      >
        <div class="dropzone-icon">{{ uploading ? '⏳' : '⬆' }}</div>
        <div class="dropzone-title">
          {{ uploading ? '正在上传并校验指纹...' : '点击或拖拽文件到此处上传' }}
        </div>
        <div class="dropzone-hint">
          支持文本型 PDF / Markdown / TXT，单文件 ≤ 10 MB
        </div>
      </div>
    </section>

    <div
      v-if="notice"
      class="notice-banner"
      :class="`notice-${notice.type}`"
      role="status"
    >
      <span class="notice-text">{{ notice.text }}</span>
      <button
        type="button"
        class="notice-close"
        aria-label="关闭提示"
        @click="emit('dismissNotice')"
      >
        ✕
      </button>
    </div>

    <section class="scope-section">
      <div class="section-meta-row">
        <span class="section-label">问答检索范围</span>
        <span v-if="processingCount > 0" class="polling-pill">
          <i class="pulse-dot" />
          {{ processingCount }} 个处理中
        </span>
      </div>
      <button
        type="button"
        class="scope-all-btn"
        :class="{ 'is-active': selectedScopeId === null }"
        @click="emit('selectScope', null)"
      >
        <span>全部就绪文档</span>
        <span class="scope-count">{{ readyCount }}</span>
      </button>
    </section>

    <section class="list-section">
      <div class="section-meta-row">
        <span class="section-label">已入库文档 ({{ documents.length }})</span>
        <span v-if="readyCount > 0" class="scope-tip">点击就绪文档可限定单篇问答</span>
      </div>

      <div v-if="loading && documents.length === 0" class="empty-list">
        正在加载知识库...
      </div>

      <div v-else-if="documents.length === 0" class="empty-list">
        暂无文档，先上传一份 PDF / MD / TXT 开始体验吧
      </div>

      <div v-else class="doc-list">
        <article
          v-for="doc in documents"
          :key="doc.id"
          class="doc-card"
          :class="{
            'is-ready': doc.status === 'ready',
            'is-selected': selectedScopeId === doc.id,
          }"
          @click="onCardClick(doc)"
        >
          <div class="doc-top-row">
            <span class="ext-tag">{{ getExtLabel(doc.filename) }}</span>
            <div class="doc-title-wrap">
              <div class="doc-title" :title="doc.title">{{ doc.title }}</div>
              <div class="doc-sub" :title="doc.filename">
                {{ doc.filename }} · {{ formatBytes(doc.fileSize) }}
              </div>
            </div>
            <span v-if="doc.isPreset" class="preset-tag">预置</span>
          </div>

          <div class="doc-status-row">
            <span class="status-badge" :class="`status-${doc.status}`">
              <i
                v-if="isProcessingStatus(doc.status)"
                class="status-pulse"
              />
              {{ getStatusLabel(doc) }}
            </span>

            <span v-if="selectedScopeId === doc.id" class="scope-badge">
              当前范围
            </span>
          </div>

          <div v-if="doc.status === 'failed' && doc.errorMsg" class="doc-error">
            {{ doc.errorMsg }}
          </div>

          <div class="doc-actions" @click.stop>
            <button
              v-if="doc.status === 'ready'"
              type="button"
              class="action-btn action-primary"
              @click="emit('previewChunks', doc)"
            >
              切片预览
            </button>

            <button
              v-if="doc.status === 'failed'"
              type="button"
              class="action-btn action-warn"
              :disabled="retryingIds.has(doc.id)"
              @click="emit('retry', doc)"
            >
              {{ retryingIds.has(doc.id) ? '重试中...' : '重试' }}
            </button>

            <template v-if="pendingDeleteId === doc.id">
              <button
                type="button"
                class="action-btn action-danger-solid"
                :disabled="deletingIds.has(doc.id)"
                @click="confirmDelete(doc)"
              >
                {{ deletingIds.has(doc.id) ? '删除中...' : '确认删除' }}
              </button>
              <button
                type="button"
                class="action-btn"
                :disabled="deletingIds.has(doc.id)"
                @click="pendingDeleteId = null"
              >
                取消
              </button>
            </template>

            <button
              v-else
              type="button"
              class="action-btn action-danger"
              :disabled="doc.isPreset || deletingIds.has(doc.id)"
              :title="
                doc.isPreset ? '预置演示文档不允许删除' : '删除文档及其切片'
              "
              @click="pendingDeleteId = doc.id"
            >
              删除
            </button>
          </div>
        </article>
      </div>
    </section>
  </aside>
</template>

<style scoped>
.sidebar {
  width: 340px;
  height: 100%;
  background: var(--bg-surface);
  border-right: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  flex-shrink: 0;
}

.sidebar-header {
  padding: 16px 16px 12px;
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.brand-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.brand-logo {
  width: 32px;
  height: 32px;
  border-radius: 8px;
  background: linear-gradient(135deg, #2563eb, #4f46e5);
  color: #fff;
  font-weight: 700;
  font-size: 16px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 2px 6px rgba(37, 99, 235, 0.25);
}

.brand-name {
  font-size: 15px;
  font-weight: 700;
  line-height: 1.2;
  color: var(--text-primary);
}

.brand-sub {
  font-size: 11px;
  color: var(--text-muted);
}

.icon-btn {
  width: 30px;
  height: 30px;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 15px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background 0.15s, color 0.15s;
}

.icon-btn:hover:not(:disabled) {
  background: var(--bg-subtle);
  color: var(--text-primary);
}

.icon-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.spinning {
  display: inline-block;
  animation: spin-icon 0.9s linear infinite;
}

.upload-section {
  padding: 12px 16px 10px;
}

.hidden-input {
  display: none;
}

.dropzone {
  border: 1.5px dashed var(--border-strong);
  border-radius: 10px;
  padding: 14px 12px;
  background: var(--bg-app);
  text-align: center;
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s;
}

.dropzone:hover,
.dropzone.is-dragover {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.dropzone.is-uploading {
  opacity: 0.72;
  cursor: wait;
}

.dropzone-icon {
  font-size: 18px;
  line-height: 1;
  margin-bottom: 6px;
  color: var(--accent);
}

.dropzone-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.dropzone-hint {
  margin-top: 2px;
  font-size: 11px;
  color: var(--text-muted);
}

.notice-banner {
  margin: 0 16px 10px;
  padding: 8px 10px;
  border-radius: 8px;
  font-size: 12px;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  border: 1px solid transparent;
}

.notice-success {
  background: var(--success-bg);
  color: var(--success-text);
  border-color: var(--success-border);
}

.notice-info {
  background: var(--accent-soft);
  color: var(--accent-hover);
  border-color: var(--accent-border);
}

.notice-error {
  background: var(--danger-bg);
  color: var(--danger-text);
  border-color: var(--danger-border);
}

.notice-text {
  line-height: 1.4;
}

.notice-close {
  border: none;
  background: transparent;
  color: inherit;
  opacity: 0.75;
  padding: 0 2px;
  font-size: 12px;
  line-height: 1;
}

.notice-close:hover {
  opacity: 1;
}

.scope-section {
  padding: 4px 16px 12px;
  border-bottom: 1px solid var(--border);
}

.section-meta-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}

.section-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  letter-spacing: 0.02em;
}

.scope-tip {
  font-size: 11px;
  color: var(--text-muted);
}

.polling-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-weight: 600;
  color: var(--info-text);
  background: var(--info-bg);
  border: 1px solid var(--info-border);
  padding: 1px 7px;
  border-radius: 999px;
}

.pulse-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--info-text);
  animation: pulse-dot 1.2s ease-in-out infinite;
}

.scope-all-btn {
  width: 100%;
  padding: 8px 11px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--bg-app);
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 500;
  display: flex;
  align-items: center;
  justify-content: space-between;
  transition: border-color 0.15s, background 0.15s, color 0.15s;
}

.scope-all-btn:hover {
  background: var(--bg-hover);
}

.scope-all-btn.is-active {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent-hover);
  font-weight: 600;
}

.scope-count {
  font-size: 12px;
  font-family: var(--mono);
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
}

.list-section {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 12px 16px 16px;
}

.empty-list {
  padding: 28px 12px;
  text-align: center;
  font-size: 12px;
  color: var(--text-muted);
  border: 1px dashed var(--border);
  border-radius: 10px;
}

.doc-list {
  flex: 1;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-right: 2px;
}

.doc-card {
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 10px 11px;
  background: var(--bg-surface);
  transition: border-color 0.15s, box-shadow 0.15s, background 0.15s;
}

.doc-card.is-ready {
  cursor: pointer;
}

.doc-card.is-ready:hover {
  border-color: var(--border-strong);
  box-shadow: var(--shadow-sm);
}

.doc-card.is-selected {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.doc-top-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.ext-tag {
  flex-shrink: 0;
  margin-top: 2px;
  padding: 2px 6px;
  border-radius: 5px;
  background: var(--bg-subtle);
  color: var(--text-secondary);
  font-size: 10px;
  font-weight: 700;
  font-family: var(--mono);
}

.doc-title-wrap {
  flex: 1;
  min-width: 0;
}

.doc-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.doc-sub {
  font-size: 11px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.preset-tag {
  flex-shrink: 0;
  font-size: 10px;
  font-weight: 600;
  padding: 2px 6px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent-hover);
  border: 1px solid var(--accent-border);
}

.doc-status-row {
  margin-top: 8px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.status-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  border: 1px solid transparent;
}

.status-pulse {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: currentColor;
  animation: pulse-dot 1.1s ease-in-out infinite;
}

.status-queued {
  background: var(--bg-subtle);
  color: var(--text-secondary);
  border-color: var(--border);
}

.status-parsing {
  background: var(--warning-bg);
  color: var(--warning-text);
  border-color: var(--warning-border);
}

.status-embedding {
  background: var(--info-bg);
  color: var(--info-text);
  border-color: var(--info-border);
}

.status-ready {
  background: var(--success-bg);
  color: var(--success-text);
  border-color: var(--success-border);
}

.status-failed {
  background: var(--danger-bg);
  color: var(--danger-text);
  border-color: var(--danger-border);
}

.scope-badge {
  font-size: 11px;
  font-weight: 600;
  color: var(--accent-hover);
}

.doc-error {
  margin-top: 7px;
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--danger-bg);
  border: 1px solid var(--danger-border);
  color: var(--danger-text);
  font-size: 11px;
  line-height: 1.4;
  word-break: break-word;
}

.doc-actions {
  margin-top: 9px;
  padding-top: 8px;
  border-top: 1px solid var(--border);
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.action-btn {
  padding: 4px 9px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 500;
  transition: background 0.15s, border-color 0.15s, color 0.15s;
}

.action-btn:hover:not(:disabled) {
  background: var(--bg-subtle);
  color: var(--text-primary);
}

.action-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.action-primary {
  color: var(--accent-hover);
  border-color: var(--accent-border);
  background: var(--accent-soft);
}

.action-primary:hover:not(:disabled) {
  background: #dbeafe;
  color: var(--accent-hover);
}

.action-warn {
  color: var(--warning-text);
  border-color: var(--warning-border);
  background: var(--warning-bg);
}

.action-danger:hover:not(:disabled) {
  color: var(--danger-text);
  border-color: var(--danger-border);
  background: var(--danger-bg);
}

.action-danger-solid {
  color: #fff;
  background: #e11d48;
  border-color: #e11d48;
}

.action-danger-solid:hover:not(:disabled) {
  background: #be123c;
  color: #fff;
}
</style>
