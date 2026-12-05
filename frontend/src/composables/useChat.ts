import { computed, onUnmounted, ref } from 'vue';
import {
  deleteConversation,
  fetchConversationMessages,
  fetchConversations,
  fetchQuota,
  streamChatRequest,
  type ConversationRecord,
  type MessageRecord,
  type QuotaStatus,
} from '@/api/chat';

export interface ChatUiMessage extends MessageRecord {
  /** 稳定的前端渲染与折叠状态键，避免流结束回填服务端 messageId 时引起引用卡突然收起 */
  localKey: string;
  cached?: boolean;
  streaming?: boolean;
  stopped?: boolean;
}

interface ActiveStreamEntry {
  controller: AbortController;
  assistantMsg: ChatUiMessage;
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

export function useChat() {
  const conversations = ref<ConversationRecord[]>([]);
  const activeConversationId = ref<string | null>(null);
  const activeDraftKey = ref<string | null>(null);

  // 按会话 key（真实 conversationId 或临时 draftKey）独立保存消息与流式控制器，切换会话不中断后台生成
  const messagesByKey = ref<Record<string, ChatUiMessage[]>>({});
  const activeStreams = ref<Record<string, ActiveStreamEntry>>({});
  const loadingMessages = ref(false);
  const chatError = ref<string | null>(null);
  const quota = ref<QuotaStatus | null>(null);

  let loadMessagesToken = 0;
  let tempIdSeed = -1;

  const currentViewKey = computed<string | null>(
    () => activeConversationId.value ?? activeDraftKey.value,
  );

  const messages = computed<ChatUiMessage[]>(() => {
    const key = currentViewKey.value;
    return key ? (messagesByKey.value[key] ?? []) : [];
  });

  const streaming = computed<boolean>(() => {
    const key = currentViewKey.value;
    return key ? Boolean(activeStreams.value[key]) : false;
  });

  const streamingConversationIds = computed<Set<string>>(() => {
    const ids = new Set<string>();
    for (const key of Object.keys(activeStreams.value)) {
      if (!key.startsWith('__draft_')) {
        ids.add(key);
      }
    }
    return ids;
  });

  function dismissError(): void {
    chatError.value = null;
  }

  async function loadConversations(): Promise<void> {
    try {
      conversations.value = await fetchConversations();
    } catch {
      // 静默容错，顶部健康检查已有断连提示
    }
  }

  async function loadQuota(): Promise<void> {
    try {
      quota.value = await fetchQuota();
    } catch {
      // 静默容错
    }
  }

  function abortStreamByKey(key: string): void {
    const entry = activeStreams.value[key];
    if (!entry) {
      return;
    }
    delete activeStreams.value[key];
    entry.controller.abort();
    entry.assistantMsg.streaming = false;
    entry.assistantMsg.stopped = true;
  }

  function stopStreaming(): void {
    const key = currentViewKey.value;
    if (key) {
      abortStreamByKey(key);
    }
  }

  async function selectConversation(conversationId: string): Promise<void> {
    if (
      activeConversationId.value === conversationId &&
      !loadingMessages.value
    ) {
      return;
    }

    // 切换会话时不中断其他会话的后台生成，仅切换当前视图指针
    chatError.value = null;
    activeDraftKey.value = null;
    activeConversationId.value = conversationId;

    // 若目标会话正在后台流式生成中，直接展示内存中的实时流式消息，不用库里尚未落完的旧记录覆盖
    if (activeStreams.value[conversationId] && messagesByKey.value[conversationId]) {
      loadingMessages.value = false;
      return;
    }

    loadingMessages.value = true;
    const token = ++loadMessagesToken;

    try {
      const history = await fetchConversationMessages(conversationId);
      if (token !== loadMessagesToken) {
        return;
      }
      // 再次确认期间没有新启动流，避免覆盖实时消息
      if (!activeStreams.value[conversationId]) {
        messagesByKey.value[conversationId] = history.map((msg) => ({
          ...msg,
          localKey: `db_${msg.id}`,
        }));
      }
    } catch (err) {
      if (token !== loadMessagesToken) {
        return;
      }
      chatError.value =
        err instanceof Error && err.message ? err.message : '加载历史消息失败';
    } finally {
      if (token === loadMessagesToken) {
        loadingMessages.value = false;
      }
    }
  }

  function startNewConversation(): void {
    // 不中断正在后台生成的会话，仅切换到全新空白草稿视图
    loadMessagesToken++;
    activeConversationId.value = null;
    activeDraftKey.value = null;
    loadingMessages.value = false;
    chatError.value = null;
  }

  async function removeConversation(conversationId: string): Promise<void> {
    abortStreamByKey(conversationId);

    try {
      await deleteConversation(conversationId);
      delete messagesByKey.value[conversationId];
      if (activeConversationId.value === conversationId) {
        activeConversationId.value = null;
      }
      await loadConversations();
    } catch (err) {
      chatError.value =
        err instanceof Error && err.message ? err.message : '删除会话失败';
    }
  }

  async function sendQuestion(
    rawQuestion: string,
    documentId: string | null,
  ): Promise<void> {
    const question = rawQuestion.trim();
    if (!question || streaming.value) {
      return;
    }

    chatError.value = null;
    const nowIso = new Date().toISOString();

    let streamKey: string;
    if (activeConversationId.value) {
      streamKey = activeConversationId.value;
    } else {
      streamKey = `__draft_${Date.now()}_${Math.abs(tempIdSeed--)}`;
      activeDraftKey.value = streamKey;
    }

    const list = messagesByKey.value[streamKey] ?? [];
    messagesByKey.value[streamKey] = list;

    const userTempId = tempIdSeed--;
    const assistantTempId = tempIdSeed--;

    const userMsg: ChatUiMessage = {
      id: userTempId,
      localKey: `local_${Date.now()}_${Math.abs(userTempId)}`,
      conversationId: activeConversationId.value ?? '',
      role: 'user',
      content: question,
      sources: [],
      createdAt: nowIso,
    };

    const assistantMsg: ChatUiMessage = {
      id: assistantTempId,
      localKey: `local_${Date.now()}_${Math.abs(assistantTempId)}`,
      conversationId: activeConversationId.value ?? '',
      role: 'assistant',
      content: '',
      sources: [],
      createdAt: nowIso,
      streaming: true,
    };

    list.push(userMsg, assistantMsg);

    const controller = new AbortController();
    activeStreams.value[streamKey] = { controller, assistantMsg };

    try {
      await streamChatRequest(
        {
          conversationId: activeConversationId.value ?? undefined,
          documentId,
          question,
        },
        {
          onConversation: ({ conversationId }) => {
            userMsg.conversationId = conversationId;
            assistantMsg.conversationId = conversationId;

            if (streamKey !== conversationId) {
              const oldKey = streamKey;
              streamKey = conversationId;

              if (messagesByKey.value[oldKey]) {
                messagesByKey.value[conversationId] =
                  messagesByKey.value[oldKey];
                delete messagesByKey.value[oldKey];
              }
              if (activeStreams.value[oldKey]) {
                activeStreams.value[conversationId] =
                  activeStreams.value[oldKey];
                delete activeStreams.value[oldKey];
              }

              // 仅当用户仍停留在当前新建草稿视图时，才自动绑定到新会话 ID；若已切走则不抢焦点
              if (
                activeConversationId.value === null &&
                activeDraftKey.value === oldKey
              ) {
                activeConversationId.value = conversationId;
                activeDraftKey.value = null;
              }
            }

            void loadConversations();
          },
          onSources: (sources) => {
            assistantMsg.sources = sources;
          },
          onDelta: ({ text }) => {
            assistantMsg.content += text;
          },
          onDone: ({ messageId, cached }) => {
            assistantMsg.id = messageId;
            assistantMsg.cached = cached;
            assistantMsg.streaming = false;
            void loadConversations();
            void loadQuota();
          },
          onError: ({ message }) => {
            if (currentViewKey.value === streamKey) {
              chatError.value = message;
            }
            assistantMsg.streaming = false;
          },
        },
        controller.signal,
      );
    } catch (err) {
      if (isAbortError(err)) {
        assistantMsg.streaming = false;
        assistantMsg.stopped = true;
        if (!assistantMsg.content.trim()) {
          assistantMsg.content = '（已停止生成）';
        }
        return;
      }

      if (currentViewKey.value === streamKey) {
        chatError.value =
          err instanceof Error && err.message
            ? err.message
            : '问答请求失败，请稍后重试';
      }
      assistantMsg.streaming = false;

      if (!assistantMsg.content.trim() && assistantMsg.sources.length === 0) {
        const targetList = messagesByKey.value[streamKey];
        if (targetList) {
          const idx = targetList.indexOf(assistantMsg);
          if (idx !== -1) {
            targetList.splice(idx, 1);
          }
        }
      }
      void loadQuota();
    } finally {
      if (activeStreams.value[streamKey]?.controller === controller) {
        delete activeStreams.value[streamKey];
      }
      assistantMsg.streaming = false;
    }
  }

  onUnmounted(() => {
    for (const key of Object.keys(activeStreams.value)) {
      abortStreamByKey(key);
    }
  });

  return {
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
  };
}
