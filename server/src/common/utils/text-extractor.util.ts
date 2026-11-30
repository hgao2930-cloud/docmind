import { readFile, stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { PDFParse } from 'pdf-parse';

export const SUPPORTED_EXTENSIONS = new Set(['.pdf', '.md', '.txt']);
export const MIN_PDF_TEXT_LENGTH = 20;
export const DEFAULT_MAX_FILE_BYTES = 20 * 1024 * 1024;

export interface ExtractTextOptions {
  /** PDF 有效非空白字符最小长度，低于该阈值判定为扫描件或空白 PDF */
  minPdfTextLength?: number;
  /** 最大允许读取的文件字节数，防止超大文件导致 OOM */
  maxFileBytes?: number;
}

export class TextExtractionError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'TextExtractionError';
  }
}

function normalizeExtension(filenameOrExt: string): string {
  const trimmed = filenameOrExt.trim().toLowerCase();
  // 处理直接传入 '.pdf' 等纯扩展名的情况（Node path.extname('.pdf') 会返回空字符串）
  if (
    trimmed.startsWith('.') &&
    !trimmed.includes('/') &&
    !trimmed.includes('\\') &&
    trimmed.indexOf('.', 1) === -1
  ) {
    return trimmed;
  }
  return extname(trimmed);
}

function stripControlChars(input: string): string {
  let result = '';
  let lastSlice = 0;

  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    // 剔除 0x00-0x1F 与 0x7F 不可见控制字符，保留制表符(\t)与换行(\n/\r)
    const isDisallowedControl =
      (code <= 0x1f && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
      code === 0x7f;

    if (isDisallowedControl) {
      if (lastSlice < i) {
        result += input.slice(lastSlice, i);
      }
      lastSlice = i + 1;
    }
  }

  if (lastSlice === 0) {
    return input;
  }
  return lastSlice < input.length ? result + input.slice(lastSlice) : result;
}

function sanitizeExtractedText(raw: string): string {
  return stripControlChars(raw.replace(/^\uFEFF/, ''))
    .replace(/\r\n?/g, '\n')
    .trim();
}

function countNonWhitespace(text: string): number {
  return text.replace(/\s+/g, '').length;
}

function decodeTextBuffer(buffer: Buffer): string {
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xef &&
    buffer[1] === 0xbb &&
    buffer[2] === 0xbf
  ) {
    return new TextDecoder('utf-8').decode(buffer.subarray(3));
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(buffer.subarray(2));
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(buffer.subarray(2));
  }

  // 先用严格模式试解 UTF-8；若含 Windows 常见的 GBK/GB18030 字节序列再按 GB18030 解码
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(buffer);
    } catch {
      return buffer.toString('utf8');
    }
  }
}

function resolveMaxFileBytes(maxFileBytes?: number): number {
  const limit = maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  if (!Number.isFinite(limit) || limit <= 0) {
    throw new RangeError('maxFileBytes 必须为大于 0 的有限数字');
  }
  return limit;
}

function assertFileSizeWithinLimit(size: number, maxFileBytes: number): void {
  if (size > maxFileBytes) {
    throw new TextExtractionError(
      `文件过大（${(size / (1024 * 1024)).toFixed(1)} MB），超出上限 ${(maxFileBytes / (1024 * 1024)).toFixed(1)} MB`,
    );
  }
}

async function extractPdfText(
  buffer: Buffer,
  minPdfTextLength: number,
): Promise<string> {
  if (!Number.isFinite(minPdfTextLength) || minPdfTextLength < 0) {
    throw new RangeError('minPdfTextLength 必须为大于等于 0 的有限数字');
  }
  if (buffer.length === 0) {
    throw new TextExtractionError('PDF 文件为空');
  }

  const parser = new PDFParse({ data: buffer });
  let rawText: string;

  try {
    // pdf-parse v2 传 pageJoiner: '' 时走默认每页末尾补 "\n\n"，同时避免插入 "-- 1 of N --" 页码垃圾文本
    const result = await parser.getText({ pageJoiner: '' });
    rawText = result.text ?? '';
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new TextExtractionError(`PDF 解析失败: ${reason}`, { cause: err });
  } finally {
    await parser.destroy();
  }

  const cleaned = sanitizeExtractedText(rawText);
  const effectiveLen = countNonWhitespace(cleaned);

  if (effectiveLen < minPdfTextLength) {
    throw new TextExtractionError(
      `PDF 提取的有效文本过少（仅 ${effectiveLen} 字，需至少 ${minPdfTextLength} 字），暂不支持扫描件或纯图片 PDF，请上传文本型 PDF`,
    );
  }

  return cleaned;
}

/**
 * 从内存 Buffer 中按文件扩展名提取并清洗纯文本（支持 PDF / MD / TXT，兼容 UTF-8 / GB18030 / UTF-16 BOM）
 */
export async function extractTextFromBuffer(
  buffer: Buffer,
  filenameOrExt: string,
  options?: ExtractTextOptions,
): Promise<string> {
  const maxFileBytes = resolveMaxFileBytes(options?.maxFileBytes);
  assertFileSizeWithinLimit(buffer.length, maxFileBytes);

  const ext = normalizeExtension(filenameOrExt);
  if (!SUPPORTED_EXTENSIONS.has(ext)) {
    throw new TextExtractionError(
      `不支持的文件格式: ${ext || '(无扩展名)'}，仅支持 PDF / MD / TXT`,
    );
  }

  if (ext === '.pdf') {
    const minLen = options?.minPdfTextLength ?? MIN_PDF_TEXT_LENGTH;
    return extractPdfText(buffer, minLen);
  }

  const cleaned = sanitizeExtractedText(decodeTextBuffer(buffer));
  if (countNonWhitespace(cleaned) === 0) {
    throw new TextExtractionError('文档内容为空，无法建立索引');
  }

  return cleaned;
}

/**
 * 从磁盘文件提取并清洗纯文本；先检查文件大小防 OOM，当落盘文件名无扩展名（如 UUID）时可传入 originalFilename
 */
export async function extractTextFromFile(
  filePath: string,
  originalFilename?: string,
  options?: ExtractTextOptions,
): Promise<string> {
  const maxFileBytes = resolveMaxFileBytes(options?.maxFileBytes);

  let fileSize: number;
  try {
    const fileStat = await stat(filePath);
    fileSize = fileStat.size;
  } catch (err) {
    throw new TextExtractionError('读取文件失败，文件不存在或无访问权限', {
      cause: err,
    });
  }

  assertFileSizeWithinLimit(fileSize, maxFileBytes);

  let buffer: Buffer;
  try {
    buffer = await readFile(filePath);
  } catch (err) {
    throw new TextExtractionError('读取文件失败，文件不存在或无访问权限', {
      cause: err,
    });
  }

  return extractTextFromBuffer(buffer, originalFilename ?? filePath, options);
}
