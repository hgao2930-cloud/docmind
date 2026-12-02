import { computed, onUnmounted, ref, watch } from 'vue';
import {
  deleteDocument,
  fetchDocuments,
  retryDocument,
  uploadDocument,
  type DocumentRecord,
  type DocumentStatus,
} from '@/api/documents';

export interface DocumentNotice {
  type: 'success' | 'info' | 'error';
  text: string;
}

const PROCESSING_STATUSES = new Set<DocumentStatus>([
  'queued',
  'parsing',
  'embedding',
]);
const ALLOWED_EXT_PATTERN = /\.(pdf|md|txt)$/i;
const MAX_CLIENT_FILE_BYTES = 10 * 1024 * 1024;
const POLL_INTERVAL_MS = 1500;
const NOTICE_DURATION_MS = 4000;

function formatErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message;
  }
  return fallback;
}

export function useDocuments() {
  const documents = ref<DocumentRecord[]>([]);
  const loading = ref(false);
  const uploading = ref(false);
  const retryingIds = ref<Set<string>>(new Set());
  const deletingIds = ref<Set<string>>(new Set());
  const selectedScopeId = ref<string | null>(null);
  const notice = ref<DocumentNotice | null>(null);

  let pollTimer: number | null = null;
  let noticeTimer: number | null = null;
  let pollingInFlight = false;
  let disposed = false;

  const processingCount = computed(
    () =>
      documents.value.filter((doc) => PROCESSING_STATUSES.has(doc.status))
        .length,
  );

  const readyDocuments = computed(() =>
    documents.value.filter((doc) => doc.status === 'ready'),
  );

  const totalChunks = computed(() =>
    readyDocuments.value.reduce((sum, doc) => sum + doc.chunkCount, 0),
  );

  const selectedDocument = computed(
    () =>
      documents.value.find((doc) => doc.id === selectedScopeId.value) ?? null,
  );

  function dismissNotice(): void {
    if (noticeTimer !== null) {
      window.clearTimeout(noticeTimer);
      noticeTimer = null;
    }
    notice.value = null;
  }

  function showNotice(type: DocumentNotice['type'], text: string): void {
    dismissNotice();
    notice.value = { type, text };
    noticeTimer = window.setTimeout(() => {
      notice.value = null;
      noticeTimer = null;
    }, NOTICE_DURATION_MS);
  }

  function syncSelectedScope(): void {
    if (!selectedScopeId.value) {
      return;
    }
    const target = documents.value.find(
      (doc) => doc.id === selectedScopeId.value,
    );
    if (!target || target.status !== 'ready') {
      selectedScopeId.value = null;
    }
  }

  async function loadDocuments(silent = false): Promise<void> {
    if (!silent) {
      loading.value = true;
    }

    try {
      const list = await fetchDocuments();
      if (disposed) {
        return;
      }
      documents.value = list;
      syncSelectedScope();
    } catch (err) {
      if (!silent && !disposed) {
        showNotice('error', formatErrorMessage(err, '加载文档列表失败'));
      }
    } finally {
      if (!silent && !disposed) {
        loading.value = false;
      }
    }
  }

  function startPolling(): void {
    if (pollTimer !== null || disposed) {
      return;
    }

    pollTimer = window.setInterval(() => {
      if (pollingInFlight || disposed) {
        return;
      }
      pollingInFlight = true;
      void loadDocuments(true).finally(() => {
        pollingInFlight = false;
      });
    }, POLL_INTERVAL_MS);
  }

  function stopPolling(): void {
    if (pollTimer !== null) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  watch(processingCount, (count) => {
    if (count > 0) {
      startPolling();
    } else {
      stopPolling();
    }
  });

  async function handleUpload(file: File): Promise<void> {
    if (!ALLOWED_EXT_PATTERN.test(file.name)) {
      showNotice('error', '仅支持上传 PDF、Markdown (.md) 或 TXT 文件');
      return;
    }
    if (file.size === 0) {
      showNotice('error', '不能上传空文件');
      return;
    }
    if (file.size > MAX_CLIENT_FILE_BYTES) {
      showNotice('error', '文件体积超出 10 MB 上限');
      return;
    }

    uploading.value = true;
    try {
      const result = await uploadDocument(file);
      if (disposed) {
        return;
      }
      await loadDocuments(true);
      if (result.duplicated) {
        showNotice(
          'info',
          `「${result.document.filename}」已存在于知识库，已秒级去重复用`,
        );
      } else {
        showNotice('success', '上传成功，正在后台排队解析与向量化...');
      }
    } catch (err) {
      if (!disposed) {
        showNotice('error', formatErrorMessage(err, '上传失败，请稍后重试'));
      }
    } finally {
      if (!disposed) {
        uploading.value = false;
      }
    }
  }

  async function handleRetry(doc: DocumentRecord): Promise<void> {
    if (retryingIds.value.has(doc.id)) {
      return;
    }

    const next = new Set(retryingIds.value);
    next.add(doc.id);
    retryingIds.value = next;

    try {
      await retryDocument(doc.id);
      if (disposed) {
        return;
      }
      await loadDocuments(true);
      showNotice('info', `「${doc.title}」已重新加入处理队列`);
    } catch (err) {
      if (!disposed) {
        showNotice('error', formatErrorMessage(err, '重试失败，请稍后重试'));
      }
    } finally {
      if (!disposed) {
        const cleaned = new Set(retryingIds.value);
        cleaned.delete(doc.id);
        retryingIds.value = cleaned;
      }
    }
  }

  async function handleDelete(doc: DocumentRecord): Promise<void> {
    if (deletingIds.value.has(doc.id)) {
      return;
    }

    const next = new Set(deletingIds.value);
    next.add(doc.id);
    deletingIds.value = next;

    try {
      await deleteDocument(doc.id);
      if (disposed) {
        return;
      }
      if (selectedScopeId.value === doc.id) {
        selectedScopeId.value = null;
      }
      await loadDocuments(true);
      showNotice('info', '文档已删除，知识库缓存版本已更新');
    } catch (err) {
      if (!disposed) {
        showNotice('error', formatErrorMessage(err, '删除失败，请稍后重试'));
      }
    } finally {
      if (!disposed) {
        const cleaned = new Set(deletingIds.value);
        cleaned.delete(doc.id);
        deletingIds.value = cleaned;
      }
    }
  }

  function selectScope(docId: string | null): void {
    selectedScopeId.value = docId;
  }

  onUnmounted(() => {
    disposed = true;
    stopPolling();
    dismissNotice();
  });

  return {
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
  };
}
