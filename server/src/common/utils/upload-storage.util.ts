import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';

/**
 * 将相对或绝对 UPLOAD_DIR 配置归一化为绝对路径，保证 API 与 Worker 访问一致
 */
export function resolveUploadDir(rawDir?: string): string {
  return resolve(process.cwd(), rawDir?.trim() || './uploads');
}

/**
 * 修复 Multer/Busboy 在 HTTP multipart 中将 UTF-8 中文文件名误按 Latin-1 解码导致的乱码
 */
export function decodeUploadFilename(rawName: string): string {
  let hasHighByte = false;

  for (let i = 0; i < rawName.length; i++) {
    const code = rawName.charCodeAt(i);
    if (code > 0xff) {
      return rawName;
    }
    if (code >= 0x80) {
      hasHighByte = true;
    }
  }

  if (!hasHighByte) {
    return rawName;
  }

  try {
    const bytes = Buffer.from(rawName, 'latin1');
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return rawName;
  }
}

/**
 * 将上传文件 Buffer 以随机 UUID 文件名安全落盘并返回完整存储路径
 */
export async function saveUploadedBuffer(
  uploadDir: string,
  originalFilename: string,
  buffer: Buffer,
): Promise<string> {
  await mkdir(uploadDir, { recursive: true });
  const rawExt = extname(originalFilename).toLowerCase();
  const safeExt = /^\.[a-z0-9]{1,10}$/.test(rawExt) ? rawExt : '';
  const filePath = join(uploadDir, `${randomUUID()}${safeExt}`);
  await writeFile(filePath, buffer);
  return filePath;
}

/**
 * 安全删除临时文件；文件不存在（ENOENT）时静默忽略
 */
export async function safeRemoveFile(
  filePath: string | null | undefined,
): Promise<void> {
  if (!filePath) {
    return;
  }

  try {
    await unlink(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err;
    }
  }
}
