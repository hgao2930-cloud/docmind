<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import type { ConversationRecord, QuotaStatus } from '@/api/chat';
import type { DocumentRecord } from '@/api/documents';
import type { ChatUiMessage } from '@/composables/useChat';
import { renderSafeMarkdown } from '@/utils/markdown';

const props = defineProps<{
  conversations: ConversationRecord[];
  activeConversationId: string | null;
  messages: ChatUiMessage[];
  loadingMessages: boolean;
  streaming: boolean;
  streamingConversationIds: Set<string>;
  chatError: string | null;
  quota: QuotaStatus | null;
  selectedDocument: DocumentRecord | null;
  readyDocCount: number;
  totalChunks: number;
}>();

const emit = defineEmits<{
  send: [question: string];
  stop: [];
  selectConversation: [id: string];
  newConversation: [];
  deleteConversation: [id: string];
  resetScope: [];
  dismissError: [];
}>();

const CONV_ACCENT_PALETTE = [
  '#2563eb', // blue
  '#7c3aed', // violet
  '#0d9488', // teal
  '#d97706', // amber
  '#db2777', // pink
  '#059669', // emerald
];

function getConvAccent(id: string | null): string {
  if (!id) {
    return '#64748b';
  }
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  }
  return CONV_ACCENT_PALETTE[hash % CONV_ACCENT_PALETTE.length];
}

const activeConversation = computed(
  () =>
    props.conversations.find((c) => c.id === props.activeConversationId) ??
    null,
);

const activeAccent = computed(() => getConvAccent(props.activeConversationId));

const SUGGESTED_QUESTIONS = [
  '这份知识库的核心技术栈和整体架构是什么？',
  '为什么文档解析和向量化要用 Redis + BullMQ 独立 Worker？',
  '系统是如何防止大模型幻觉与公网 API 额度被刷爆的？',
  '知识库增删文档后，问答缓存如何保证一致性？',
];

const inputText = ref('');
const messageListRef = ref<HTMLElement | null>(null);
const expandedSourceMsgIds = ref<Set<number>>(new Set());

function toggleSources(messageId: number): void {
  const next = new Set(expandedSourceMsgIds.value);
  if (next.has(messageId)) {
    next.delete(messageId);
  } else {
    next.add(messageId);
  }
  expandedSourceMsgIds.value = next;
}

function submitQuestion(): void {
  const q = inputText.value.trim();
  if (!q || props.streaming) {
    return;
  }
  inputText.value = '';
  emit('send', q);
}

function handleKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    submitQuestion();
  }
}

function useSuggested(question: string): void {
  if (props.streaming) {
    return;
  }
  emit('send', question);
}

async function scrollToBottom(): Promise<void> {
  await nextTick();
  const el = messageListRef.value;
  if (!el) {
    return;
  }
  el.scrollTop = el.scrollHeight;
}

watch(
  () =>
    props.messages.map((m) => `${m.id}:${m.content.length}:${m.sources.length}`).join('|'),
  () => {
    void scrollToBottom();
  },
);
</script>

<template>
  <section class="chat-panel">
    <div class="conversation-bar">
      <button
        type="button"
        class="new-chat-btn"
        @click="emit('newConversation')"
      >
        + 新建对话
      </button>

      <div class="conversation-tabs">
        <div
          v-for="conv in conversations"
          :key="conv.id"
          class="conv-tab"
          :class="{ 'is-active': activeConversationId === conv.id }"
          :style="
            activeConversationId === conv.id
              ? { borderColor: getConvAccent(conv.id) }
              : undefined
          "
          role="button"
          tabindex="0"
          :title="conv.title"
          @click="emit('selectConversation', conv.id)"
          @keydown.enter.space.prevent="emit('selectConversation', conv.id)"
        >
          <i
            class="conv-color-dot"
            :class="{ 'is-pulsing': streamingConversationIds.has(conv.id) }"
            :style="{ backgroundColor: getConvAccent(conv.id) }"
            :title="
              streamingConversationIds.has(conv.id) ? '后台生成中' : conv.title
            "
          />
          <span class="conv-title">{{ conv.title }}</span>
          <button
            type="button"
            class="conv-del"
            aria-label="删除会话"
            title="删除该会话"
            @click.stop="emit('deleteConversation', conv.id)"
          >
            ✕
          </button>
        </div>
      </div>
    </div>

    <div
      class="active-conv-banner"
      :style="{ borderLeftColor: activeAccent }"
    >
      <div class="banner-left">
        <i
          class="banner-dot"
          :class="{ 'is-pulsing': streaming }"
          :style="{ backgroundColor: activeAccent }"
        />
        <span class="banner-title">
          {{ activeConversation ? activeConversation.title : '新对话（未发送）' }}
        </span>
        <span class="banner-count">{{ messages.length }} 条消息</span>
      </div>

      <div class="banner-right">
        <span
          class="banner-scope"
          :class="{ 'is-single': Boolean(selectedDocument) }"
        >
          {{
            selectedDocument
              ? `单篇：${selectedDocument.title}`
              : `全库（${readyDocCount} 篇）`
          }}
        </span>
        <button
          v-if="selectedDocument"
          type="button"
          class="banner-reset-btn"
          title="恢复检索全部就绪文档"
          @click="emit('resetScope')"
        >
          切回全部
        </button>
      </div>
    </div>

    <div ref="messageListRef" class="message-viewport">
      <div v-if="loadingMessages" class="empty-stage">
        <div class="loading-tip">正在加载历史对话...</div>
      </div>

      <div v-else-if="messages.length === 0" class="empty-stage">
        <div class="welcome-card">
          <div class="welcome-kicker">DocMind RAG 知识库问答</div>
          <h1>基于你的文档直接提问，回答附带原文溯源</h1>
          <p class="welcome-sub">
            当前已就绪 <strong>{{ readyDocCount }}</strong> 篇文档、累计
            <strong>{{ totalChunks }}</strong> 个向量切片。
            <span v-if="readyDocCount === 0">
              先在左侧上传 PDF / MD / TXT 文档等待就绪，即可开始精准问答。
            </span>
            <span v-else>
              可以直接点击下方推荐问题，或在底部输入框自由提问。
            </span>
          </p>

          <div class="suggested-grid">
            <button
              v-for="q in SUGGESTED_QUESTIONS"
              :key="q"
              type="button"
              class="suggested-btn"
              :disabled="streaming"
              @click="useSuggested(q)"
            >
              <span class="suggested-icon">✦</span>
              <span>{{ q }}</span>
            </button>
          </div>
        </div>
      </div>

      <div v-else class="message-list">
        <article
          v-for="msg in messages"
          :key="msg.id"
          class="msg-row"
          :class="`role-${msg.role}`"
        >
          <div class="msg-avatar">
            {{ msg.role === 'user' ? '我' : 'AI' }}
          </div>

          <div class="msg-bubble">
            <div v-if="msg.role === 'user'" class="user-text">
              {{ msg.content }}
            </div>

            <template v-else>
              <div
                v-if="msg.content"
                class="md-body"
                v-html="renderSafeMarkdown(msg.content)"
              />
              <div v-else-if="msg.streaming" class="thinking-tip">
                正在检索知识库并生成回答...
              </div>
              <span v-if="msg.streaming" class="stream-cursor" />

              <div
                v-if="msg.cached || msg.stopped"
                class="msg-meta-badges"
              >
                <span v-if="msg.cached" class="meta-badge badge-cache">
                  ⚡ 命中版本化缓存
                </span>
                <span v-if="msg.stopped" class="meta-badge badge-stopped">
                  已停止生成
                </span>
              </div>

              <div v-if="msg.sources.length > 0" class="sources-box">
                <button
                  type="button"
                  class="sources-toggle"
                  @click="toggleSources(msg.id)"
                >
                  <span>
                    参考来源（{{ msg.sources.length }} 条原文引用）
                  </span>
                  <span class="toggle-arrow">
                    {{ expandedSourceMsgIds.has(msg.id) ? '收起 ▲' : '展开 ▼' }}
                  </span>
                </button>

                <div
                  v-if="expandedSourceMsgIds.has(msg.id)"
                  class="sources-list"
                >
                  <div
                    v-for="src in msg.sources"
                    :key="`${msg.id}-${src.index}`"
                    class="source-item"
                  >
                    <div class="source-header">
                      <span class="source-index">[{{ src.index }}]</span>
                      <span class="source-doc" :title="src.documentTitle">
                        《{{ src.documentTitle }}》
                      </span>
                      <span class="source-chunk">
                        Chunk #{{ src.chunkIndex + 1 }}
                      </span>
                      <span class="source-score">
                        相似度 {{ (src.score * 100).toFixed(0) }}%
                      </span>
                    </div>
                    <p class="source-excerpt">{{ src.excerpt }}</p>
                  </div>
                </div>
              </div>
            </template>
          </div>
        </article>
      </div>
    </div>

    <footer class="composer-wrap">
      <div v-if="chatError" class="chat-error-banner" role="alert">
        <span>{{ chatError }}</span>
        <button
          type="button"
          class="error-close"
          aria-label="关闭错误提示"
          @click="emit('dismissError')"
        >
          ✕
        </button>
      </div>

      <div class="composer-box">
        <textarea
          v-model="inputText"
          class="composer-input"
          rows="2"
          :disabled="streaming"
          placeholder="基于当前知识库提问...（Enter 发送，Shift + Enter 换行）"
          @keydown="handleKeydown"
        />

        <div class="composer-actions">
          <button
            v-if="streaming"
            type="button"
            class="stop-btn"
            @click="emit('stop')"
          >
            ■ 停止生成
          </button>
          <button
            v-else
            type="button"
            class="send-btn"
            :disabled="!inputText.trim()"
            @click="submitQuestion"
          >
            发送 ↵
          </button>
        </div>
      </div>

      <div class="composer-footer">
        <span class="scope-hint">
          检索范围：
          <strong>
            {{
              selectedDocument
                ? `单篇《${selectedDocument.title}》`
                : `全部就绪文档（${readyDocCount} 篇）`
            }}
          </strong>
        </span>

        <span v-if="quota" class="quota-hint">
          今日剩余体验：
          <strong>{{ quota.ip.remaining }} / {{ quota.ip.limit }}</strong>
          （全站剩余 {{ quota.global.remaining }}）
        </span>
      </div>
    </footer>
  </section>
</template>

<style scoped>
.chat-panel {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg-app);
}

.conversation-bar {
  flex-shrink: 0;
  padding: 8px 18px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-surface);
  display: flex;
  align-items: center;
  gap: 10px;
}

.new-chat-btn {
  flex-shrink: 0;
  padding: 5px 11px;
  border-radius: 7px;
  border: 1px solid var(--accent-border);
  background: var(--accent-soft);
  color: var(--accent-hover);
  font-size: 12px;
  font-weight: 600;
  transition: background 0.15s;
}

.new-chat-btn:hover {
  background: #dbeafe;
}

.conversation-tabs {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  overflow-x: auto;
  padding-bottom: 1px;
}

.conv-tab {
  flex-shrink: 0;
  max-width: 190px;
  padding: 4px 8px 4px 10px;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: var(--bg-app);
  color: var(--text-secondary);
  font-size: 12px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s, color 0.15s;
}

.conv-tab:hover {
  background: var(--bg-hover);
}

.conv-tab.is-active {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent-hover);
  font-weight: 600;
}

.conv-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.conv-color-dot {
  flex-shrink: 0;
  width: 7px;
  height: 7px;
  border-radius: 999px;
}

.conv-color-dot.is-pulsing,
.banner-dot.is-pulsing {
  animation: pulse-dot 1s ease-in-out infinite;
}

.active-conv-banner {
  flex-shrink: 0;
  margin: 10px 22px 0;
  padding: 8px 14px;
  border-radius: 10px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-left: 4px solid var(--accent);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  box-shadow: var(--shadow-sm);
}

.banner-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.banner-dot {
  flex-shrink: 0;
  width: 8px;
  height: 8px;
  border-radius: 999px;
}

.banner-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.banner-count {
  flex-shrink: 0;
  font-size: 11px;
  font-family: var(--mono);
  color: var(--text-muted);
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--bg-subtle);
}

.banner-right {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 6px;
}

.banner-scope {
  font-size: 11.5px;
  color: var(--text-secondary);
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--bg-subtle);
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.banner-scope.is-single {
  background: var(--warning-bg);
  color: var(--warning-text);
  border: 1px solid var(--warning-border);
  font-weight: 600;
}

.banner-reset-btn {
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid var(--accent-border);
  background: var(--accent-soft);
  color: var(--accent-hover);
  font-size: 11px;
  font-weight: 600;
}

.banner-reset-btn:hover {
  background: #dbeafe;
}

.conv-del {
  flex-shrink: 0;
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 11px;
  padding: 0 2px;
  line-height: 1;
}

.conv-del:hover {
  color: var(--danger-text);
}

.message-viewport {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 20px 22px;
}

.empty-stage {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.loading-tip {
  font-size: 13px;
  color: var(--text-muted);
}

.welcome-card {
  max-width: 680px;
  width: 100%;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: 16px;
  padding: 26px 24px;
  box-shadow: var(--shadow-sm);
}

.welcome-kicker {
  display: inline-block;
  font-size: 11px;
  font-weight: 600;
  color: var(--accent-hover);
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  padding: 2px 9px;
  border-radius: 999px;
  margin-bottom: 10px;
}

.welcome-card h1 {
  margin: 0;
  font-size: 20px;
  font-weight: 700;
  color: var(--text-primary);
}

.welcome-sub {
  margin: 8px 0 18px;
  font-size: 13px;
  color: var(--text-secondary);
  line-height: 1.6;
}

.suggested-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.suggested-btn {
  text-align: left;
  padding: 11px 12px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--bg-app);
  color: var(--text-primary);
  font-size: 12.5px;
  line-height: 1.45;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  transition: border-color 0.15s, background 0.15s, transform 0.15s;
}

.suggested-btn:hover:not(:disabled) {
  border-color: var(--accent-border);
  background: var(--accent-soft);
  transform: translateY(-1px);
}

.suggested-icon {
  color: var(--accent);
  flex-shrink: 0;
  margin-top: 1px;
}

.message-list {
  max-width: 820px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.msg-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.msg-row.role-user {
  flex-direction: row-reverse;
}

.msg-avatar {
  flex-shrink: 0;
  width: 30px;
  height: 30px;
  border-radius: 8px;
  font-size: 12px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.role-user .msg-avatar {
  background: var(--accent);
  color: #fff;
}

.role-assistant .msg-avatar {
  background: var(--bg-surface);
  color: var(--accent-hover);
  border: 1px solid var(--border-strong);
}

.msg-bubble {
  max-width: min(720px, 85%);
  border-radius: 12px;
  padding: 11px 14px;
  font-size: 13.5px;
  line-height: 1.65;
}

.role-user .msg-bubble {
  background: var(--accent);
  color: #fff;
  border-top-right-radius: 4px;
}

.user-text {
  white-space: pre-wrap;
  word-break: break-word;
}

.role-assistant .msg-bubble {
  background: var(--bg-surface);
  color: var(--text-primary);
  border: 1px solid var(--border);
  border-top-left-radius: 4px;
  box-shadow: var(--shadow-sm);
}

.thinking-tip {
  color: var(--text-muted);
  font-size: 13px;
}

.stream-cursor {
  display: inline-block;
  width: 7px;
  height: 14px;
  margin-left: 3px;
  vertical-align: middle;
  border-radius: 2px;
  background: var(--accent);
  animation: pulse-dot 0.8s ease-in-out infinite;
}

.msg-meta-badges {
  margin-top: 8px;
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.meta-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 999px;
}

.badge-cache {
  background: var(--success-bg);
  color: var(--success-text);
  border: 1px solid var(--success-border);
}

.badge-stopped {
  background: var(--warning-bg);
  color: var(--warning-text);
  border: 1px solid var(--warning-border);
}

.sources-box {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--border);
}

.sources-toggle {
  width: 100%;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--bg-app);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 600;
  display: flex;
  align-items: center;
  justify-content: space-between;
  transition: background 0.15s;
}

.sources-toggle:hover {
  background: var(--bg-hover);
}

.toggle-arrow {
  font-size: 11px;
  color: var(--text-muted);
}

.sources-list {
  margin-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.source-item {
  padding: 9px 10px;
  border-radius: 8px;
  background: var(--bg-app);
  border: 1px solid var(--border);
}

.source-header {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 11.5px;
  margin-bottom: 4px;
}

.source-index {
  font-weight: 700;
  font-family: var(--mono);
  color: var(--accent-hover);
}

.source-doc {
  font-weight: 600;
  color: var(--text-primary);
}

.source-chunk {
  font-family: var(--mono);
  color: var(--text-muted);
}

.source-score {
  margin-left: auto;
  font-family: var(--mono);
  font-weight: 600;
  color: var(--success-text);
  background: var(--success-bg);
  padding: 1px 6px;
  border-radius: 999px;
}

.source-excerpt {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
}

.composer-wrap {
  flex-shrink: 0;
  padding: 12px 22px 14px;
  border-top: 1px solid var(--border);
  background: var(--bg-surface);
}

.chat-error-banner {
  max-width: 820px;
  margin: 0 auto 10px;
  padding: 8px 12px;
  border-radius: 8px;
  background: var(--danger-bg);
  border: 1px solid var(--danger-border);
  color: var(--danger-text);
  font-size: 12.5px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.error-close {
  border: none;
  background: transparent;
  color: inherit;
  font-size: 12px;
}

.composer-box {
  max-width: 820px;
  margin: 0 auto;
  display: flex;
  align-items: flex-end;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 12px;
  border: 1.5px solid var(--border-strong);
  background: var(--bg-app);
  transition: border-color 0.15s, box-shadow 0.15s;
}

.composer-box:focus-within {
  border-color: var(--accent);
  background: var(--bg-surface);
  box-shadow: 0 0 0 3px var(--accent-soft);
}

.composer-input {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  resize: none;
  outline: none;
  font-family: inherit;
  font-size: 13.5px;
  line-height: 1.5;
  color: var(--text-primary);
  max-height: 140px;
}

.composer-actions {
  flex-shrink: 0;
}

.send-btn,
.stop-btn {
  padding: 7px 14px;
  border-radius: 8px;
  border: none;
  font-size: 12.5px;
  font-weight: 600;
  transition: background 0.15s, opacity 0.15s;
}

.send-btn {
  background: var(--accent);
  color: #fff;
}

.send-btn:hover:not(:disabled) {
  background: var(--accent-hover);
}

.send-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.stop-btn {
  background: #e11d48;
  color: #fff;
}

.stop-btn:hover {
  background: #be123c;
}

.composer-footer {
  max-width: 820px;
  margin: 8px auto 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  font-size: 11.5px;
  color: var(--text-muted);
}

.composer-footer strong {
  color: var(--text-secondary);
}

/* Safe Markdown 内容样式 */
.md-body :deep(p) {
  margin: 0 0 8px;
}

.md-body :deep(p:last-child) {
  margin-bottom: 0;
}

.md-body :deep(.md-h) {
  margin: 10px 0 6px;
  font-size: 14.5px;
  font-weight: 700;
  color: var(--text-primary);
}

.md-body :deep(.md-list) {
  margin: 6px 0 8px;
  padding-left: 20px;
}

.md-body :deep(.md-list li) {
  margin-bottom: 4px;
}

.md-body :deep(.md-quote) {
  margin: 6px 0;
  padding: 6px 10px;
  border-left: 3px solid var(--accent-border);
  background: var(--bg-app);
  color: var(--text-secondary);
  border-radius: 0 6px 6px 0;
}

.md-body :deep(.md-inline-code) {
  font-family: var(--mono);
  font-size: 12px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--bg-subtle);
  color: var(--text-primary);
}

.md-body :deep(.md-code-block) {
  margin: 8px 0;
  border-radius: 8px;
  overflow: hidden;
  border: 1px solid #1e293b;
  background: #0f172a;
  color: #e2e8f0;
}

.md-body :deep(.md-code-lang) {
  padding: 4px 10px;
  font-size: 11px;
  font-family: var(--mono);
  color: #94a3b8;
  background: #1e293b;
}

.md-body :deep(.md-code-block pre) {
  margin: 0;
  padding: 10px 12px;
  overflow-x: auto;
  font-family: var(--mono);
  font-size: 12px;
  line-height: 1.55;
}

.md-body :deep(.md-link) {
  color: var(--accent);
  text-decoration: underline;
}

.md-body :deep(.citation-badge) {
  display: inline-block;
  margin: 0 1px;
  padding: 0 4px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 700;
  font-family: var(--mono);
  background: var(--accent-soft);
  color: var(--accent-hover);
  border: 1px solid var(--accent-border);
  vertical-align: baseline;
}

@media (max-width: 900px) {
  .conversation-bar,
  .message-viewport,
  .composer-wrap {
    padding-left: 14px;
    padding-right: 14px;
  }

  .suggested-grid {
    grid-template-columns: 1fr;
  }

  .msg-bubble {
    max-width: 92%;
  }
}
</style>
