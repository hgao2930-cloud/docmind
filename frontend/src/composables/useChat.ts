import { onUnmounted, ref } from 'vue';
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
  cached?: boolean;
  streaming?: boolean;
  stopped?: boolean;
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

export function useChat() {
  const conversations = ref<ConversationRecord[]>([]);
  const activeConversationId = ref<string | null>(null);
  const messages = ref<ChatUiMessage[]>([]);
  const loadingMessages = ref(false);
  const streaming = ref(false);
  const chatError = ref<string | null>(null);
  const quota = ref<QuotaStatus | null>(null);

  let activeAbortController: AbortController | null = null;
  let loadMessagesToken = 0;
  let tempIdSeed = -1;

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

  function stopStreaming(): void {
    if (!activeAbortController) {
      return;
    }
    activeAbortController.abort();
    activeAbortController = null;
    streaming.value = false;

    const last = messages.value[messages.value.length - 1];
    if (last && last.role === 'assistant' && last.streaming) {
      last.streaming = false;
      last.stopped = true;
    }
  }

  async function selectConversation(conversationId: string): Promise<void> {
    if (activeConversationId.value === conversationId && !loadingMessages.value) {
      return;
    }

    stopStreaming();
    chatError.value = null;
    activeConversationId.value = conversationId;
    loadingMessages.value = true;
    const token = ++loadMessagesToken;

    try {
      const history = await fetchConversationMessages(conversationId);
      if (token !== loadMessagesToken) {
        return;
      }
      messages.value = history;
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
    stopStreaming();
    loadMessagesToken++;
    activeConversationId.value = null;
    messages.value = [];
    chatError.value = null;
  }

  async function removeConversation(conversationId: string): Promise<void> {
    if (activeConversationId.value === conversationId) {
      stopStreaming();
    }

    try {
      await deleteConversation(conversationId);
      if (activeConversationId.value === conversationId) {
        activeConversationId.value = null;
        messages.value = [];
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

    const userMsg: ChatUiMessage = {
      id: tempIdSeed--,
      conversationId: activeConversationId.value ?? '',
      role: 'user',
      content: question,
      sources: [],
      createdAt: nowIso,
    };

    const assistantMsg: ChatUiMessage = {
      id: tempIdSeed--,
      conversationId: activeConversationId.value ?? '',
      role: 'assistant',
      content: '',
      sources: [],
      createdAt: nowIso,
      streaming: true,
    };

    messages.value.push(userMsg, assistantMsg);

    const controller = new AbortController();
    activeAbortController = controller;
    streaming.value = true;

    try {
      await streamChatRequest(
        {
          conversationId: activeConversationId.value ?? undefined,
          documentId,
          question,
        },
        {
          onConversation: ({ conversationId }) => {
            activeConversationId.value = conversationId;
            userMsg.conversationId = conversationId;
            assistantMsg.conversationId = conversationId;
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
            chatError.value = message;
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

      chatError.value =
        err instanceof Error && err.message
          ? err.message
          : '问答请求失败，请稍后重试';
      assistantMsg.streaming = false;

      // 若请求在流开始前即被 429 / 400 拒绝，移除空的占位气泡
      if (!assistantMsg.content.trim() && assistantMsg.sources.length === 0) {
        const idx = messages.value.indexOf(assistantMsg);
        if (idx !== -1) {
          messages.value.splice(idx, 1);
        }
      }
      void loadQuota();
    } finally {
      if (activeAbortController === controller) {
        activeAbortController = null;
      }
      streaming.value = false;
      assistantMsg.streaming = false;
    }
  }

  onUnmounted(() => {
    stopStreaming();
  });

  return {
    conversations,
    activeConversationId,
    messages,
    loadingMessages,
    streaming,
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
