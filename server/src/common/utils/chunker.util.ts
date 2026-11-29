export interface TextChunk {
  index: number;
  content: string;
  tokenCount: number;
}

export interface ChunkOptions {
  maxChars?: number;
  overlap?: number;
}

export function chunkText(text: string, options?: ChunkOptions): TextChunk[] {
  const maxChars = options?.maxChars ?? 500;
  const overlap = options?.overlap ?? 80;

  if (maxChars <= 0 || overlap < 0 || overlap >= maxChars / 2) {
    throw new Error('请调大 maxChars 或调小 overlap（需满足 maxChars > 0 且 0 <= overlap < maxChars / 2）');
  }

  const normalized = text
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!normalized) return [];

  const stopChars = ['。', '.', '！', '!', '？', '?', '；', ';', '\n'];
  const commaChars = ['，', ','];
  const chunks: TextChunk[] = [];
  let index = 0;
  let chunkStart = 0;

  while (chunkStart < normalized.length) {
    let chunkEnd = chunkStart + maxChars;
    if (chunkEnd >= normalized.length) {
      const content = normalized.slice(chunkStart).trim();
      if (content) {
        chunks.push({ index, content, tokenCount: content.length });
      }
      break;
    }

    let commaEnd = -1;
    const minEnd = Math.max(chunkStart + 1, Math.ceil(chunkStart + maxChars / 2));
    while (!stopChars.includes(normalized[chunkEnd - 1])) {
      if (commaEnd === -1 && commaChars.includes(normalized[chunkEnd - 1])) {
        commaEnd = chunkEnd;
      }
      if (chunkEnd <= minEnd) {
        chunkEnd = commaEnd !== -1 ? commaEnd : chunkStart + maxChars;
        break;
      }
      chunkEnd--;
    }

    const content = normalized.slice(chunkStart, chunkEnd).trim();
    if (content) {
      chunks.push({ index, content, tokenCount: content.length });
      index++;
    }
    chunkStart = Math.max(chunkStart + 1, chunkEnd - overlap);
  }

  return chunks;
}
