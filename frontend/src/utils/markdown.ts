function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderInline(escaped: string): string {
  const inlineCodeTokens: string[] = [];

  // 先提取行内代码，避免内部字符被粗体/斜体/引用规则误替换
  let text = escaped.replace(/`([^`\n]+)`/g, (_m, code: string) => {
    const idx = inlineCodeTokens.push(`<code class="md-inline-code">${code}</code>`) - 1;
    return `\u0000CODE_${idx}\u0000`;
  });

  // 仅允许 http/https 链接，天然阻断 javascript: 协议 XSS
  text = text.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    '<a class="md-link" href="$2" target="_blank" rel="noopener noreferrer">$1</a>',
  );

  // 高亮 RAG 引用角标 [1]、[2]
  text = text.replace(
    /\[(\d{1,2})\]/g,
    '<span class="citation-badge">[$1]</span>',
  );

  // 粗体与斜体
  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/\*([^*]+)\*/g, '<em>$1</em>');

  return text.replace(/\u0000CODE_(\d+)\u0000/g, (_m, idx: string) => {
    return inlineCodeTokens[Number(idx)] ?? '';
  });
}

/**
 * 零依赖 XSS 安全 Markdown 渲染器：
 * 先对全量原文做 HTML 实体转义（天然阻断任意脚本注入），再解析常见 Markdown 块与行内语法。
 */
export function renderSafeMarkdown(raw: string): string {
  if (!raw) {
    return '';
  }

  const normalized = raw.replace(/\r\n?/g, '\n');
  const codeBlockTokens: string[] = [];

  // 提取围栏代码块 ```lang ... ```
  const withPlaceholders = normalized.replace(
    /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g,
    (_m, lang: string, code: string) => {
      const safeLang = escapeHtml(lang.trim());
      const safeCode = escapeHtml(code.replace(/\n$/, ''));
      const header = safeLang
        ? `<div class="md-code-lang">${safeLang}</div>`
        : '';
      const html = `<div class="md-code-block">${header}<pre><code>${safeCode}</code></pre></div>`;
      const idx = codeBlockTokens.push(html) - 1;
      return `\n\n\u0000BLOCK_${idx}\u0000\n\n`;
    },
  );

  const lines = withPlaceholders.split('\n');
  const htmlParts: string[] = [];
  let inUl = false;
  let inOl = false;
  let paragraphLines: string[] = [];

  const flushParagraph = (): void => {
    if (paragraphLines.length === 0) {
      return;
    }
    const content = paragraphLines
      .map((line) => renderInline(escapeHtml(line)))
      .join('<br />');
    htmlParts.push(`<p>${content}</p>`);
    paragraphLines = [];
  };

  const closeLists = (): void => {
    if (inUl) {
      htmlParts.push('</ul>');
      inUl = false;
    }
    if (inOl) {
      htmlParts.push('</ol>');
      inOl = false;
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();

    if (!trimmed) {
      flushParagraph();
      closeLists();
      continue;
    }

    const blockMatch = /^\u0000BLOCK_(\d+)\u0000$/.exec(trimmed);
    if (blockMatch) {
      flushParagraph();
      closeLists();
      htmlParts.push(codeBlockTokens[Number(blockMatch[1])] ?? '');
      continue;
    }

    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      flushParagraph();
      closeLists();
      const level = headingMatch[1].length;
      htmlParts.push(
        `<h${level + 2} class="md-h">${renderInline(escapeHtml(headingMatch[2]))}</h${level + 2}>`,
      );
      continue;
    }

    const quoteMatch = /^>\s?(.*)$/.exec(trimmed);
    if (quoteMatch) {
      flushParagraph();
      closeLists();
      htmlParts.push(
        `<blockquote class="md-quote">${renderInline(escapeHtml(quoteMatch[1]))}</blockquote>`,
      );
      continue;
    }

    const ulMatch = /^[-*•]\s+(.+)$/.exec(trimmed);
    if (ulMatch) {
      flushParagraph();
      if (inOl) {
        htmlParts.push('</ol>');
        inOl = false;
      }
      if (!inUl) {
        htmlParts.push('<ul class="md-list">');
        inUl = true;
      }
      htmlParts.push(`<li>${renderInline(escapeHtml(ulMatch[1]))}</li>`);
      continue;
    }

    const olMatch = /^\d+\.\s+(.+)$/.exec(trimmed);
    if (olMatch) {
      flushParagraph();
      if (inUl) {
        htmlParts.push('</ul>');
        inUl = false;
      }
      if (!inOl) {
        htmlParts.push('<ol class="md-list">');
        inOl = true;
      }
      htmlParts.push(`<li>${renderInline(escapeHtml(olMatch[1]))}</li>`);
      continue;
    }

    closeLists();
    paragraphLines.push(line);
  }

  flushParagraph();
  closeLists();

  return htmlParts.join('');
}
