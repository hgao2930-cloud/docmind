import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_MAX_FILE_BYTES,
  MIN_PDF_TEXT_LENGTH,
  TextExtractionError,
  extractTextFromBuffer,
  extractTextFromFile,
} from './text-extractor.util.js';

function escapePdfLiteral(text: string): string {
  return text
    .replaceAll('\\', '\\\\')
    .replaceAll('(', '\\(')
    .replaceAll(')', '\\)');
}

function createMinimalPdf(text: string): Buffer {
  const stream = text
    ? `BT /F1 12 Tf 72 720 Td (${escapePdfLiteral(text)}) Tj ET`
    : '';
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }

  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n`;
  pdf += `startxref\n${xrefPos}\n%%EOF`;

  return Buffer.from(pdf, 'utf8');
}

describe('text-extractor.util', () => {
  it('提取 .txt 与 .md（含大写扩展名与纯扩展名），去除 BOM 与控制字符并保留制表符和换行', async () => {
    const raw = '\uFEFF第一行\t内容\u0000\u0007\u000c\u007f\r\n\r\n第二行\r第三行  ';
    const buf = Buffer.from(raw, 'utf8');

    await expect(extractTextFromBuffer(buf, 'notes.MD')).resolves.toBe(
      '第一行\t内容\n\n第二行\n第三行',
    );
    await expect(extractTextFromBuffer(buf, '.txt')).resolves.toBe(
      '第一行\t内容\n\n第二行\n第三行',
    );
  });

  it('兼容 GBK/GB18030 中文文本与 UTF-16LE BOM 文本文件', async () => {
    const gbkBuf = Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0xb2, 0xe2, 0xca, 0xd4]);
    await expect(extractTextFromBuffer(gbkBuf, 'gbk.txt')).resolves.toBe(
      '中文测试',
    );

    const utf16LeBuf = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from('你好', 'utf16le'),
    ]);
    await expect(extractTextFromBuffer(utf16LeBuf, 'utf16.md')).resolves.toBe(
      '你好',
    );
  });

  it('空内容或纯空白的 .txt / .md 抛出 TextExtractionError', async () => {
    await expect(
      extractTextFromBuffer(Buffer.from('\uFEFF\u0000\u0007  \r\n\t '), 'empty.md'),
    ).rejects.toThrow(TextExtractionError);

    await expect(
      extractTextFromBuffer(Buffer.alloc(0), 'empty.txt'),
    ).rejects.toThrow(TextExtractionError);
  });

  it('不支持的文件格式或无扩展名抛出 TextExtractionError', async () => {
    await expect(
      extractTextFromBuffer(Buffer.from('content'), 'report.docx'),
    ).rejects.toThrow(TextExtractionError);

    await expect(
      extractTextFromBuffer(Buffer.from('content'), 'README'),
    ).rejects.toThrow(TextExtractionError);
  });

  it('从文本型 PDF 中提取正文且不包含页码拼接标记', async () => {
    const sample = 'Hello DocMind RAG Pipeline PDF Extraction Test';
    const pdfBuf = createMinimalPdf(sample);

    const text = await extractTextFromBuffer(pdfBuf, 'resume.pdf');
    expect(text).toContain(sample);
    expect(text).not.toContain('-- 1 of 1 --');
  });

  it('空白扫描件或过短 PDF 抛出包含扫描件提示的 TextExtractionError', async () => {
    const blankPdf = createMinimalPdf('');
    const shortPdf = createMinimalPdf('short');

    await expect(extractTextFromBuffer(blankPdf, 'scan.pdf')).rejects.toThrow(
      TextExtractionError,
    );
    await expect(extractTextFromBuffer(blankPdf, 'scan.pdf')).rejects.toThrow(
      /扫描件/,
    );

    await expect(extractTextFromBuffer(shortPdf, 'short.pdf')).rejects.toThrow(
      /扫描件/,
    );
    expect(MIN_PDF_TEXT_LENGTH).toBe(20);
  });

  it('空 PDF Buffer 或损坏 PDF 抛出 TextExtractionError', async () => {
    await expect(
      extractTextFromBuffer(Buffer.alloc(0), 'empty.pdf'),
    ).rejects.toThrow(TextExtractionError);

    await expect(
      extractTextFromBuffer(Buffer.from('not a real pdf'), 'broken.pdf'),
    ).rejects.toThrow(TextExtractionError);
  });

  it('超出 maxFileBytes 限制时在 Buffer 与文件读取路径均抛出 TextExtractionError', async () => {
    expect(DEFAULT_MAX_FILE_BYTES).toBe(20 * 1024 * 1024);

    await expect(
      extractTextFromBuffer(Buffer.from('0123456789abcdef', 'utf8'), 'big.txt', {
        maxFileBytes: 10,
      }),
    ).rejects.toThrow(/文件过大/);

    const dir = await mkdtemp(join(tmpdir(), 'docmind-size-'));
    try {
      const filePath = join(dir, 'big.md');
      await writeFile(filePath, '0123456789abcdef', 'utf8');
      await expect(
        extractTextFromFile(filePath, undefined, { maxFileBytes: 10 }),
      ).rejects.toThrow(TextExtractionError);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('extractTextFromFile 支持带扩展名路径、UUID 覆写，且文件不存在时不泄露服务端路径', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'docmind-extract-'));
    try {
      const mdPath = join(dir, 'sample.md');
      await writeFile(mdPath, '# 标题\r\n正文内容', 'utf8');
      await expect(extractTextFromFile(mdPath)).resolves.toBe(
        '# 标题\n正文内容',
      );

      const uuidPath = join(dir, 'b9f5c2d1-uuid-without-ext');
      const pdfBuf = createMinimalPdf(
        'DocMind Upload Saved Without Extension PDF Test',
      );
      await writeFile(uuidPath, pdfBuf);

      await expect(extractTextFromFile(uuidPath)).rejects.toThrow(
        TextExtractionError,
      );
      await expect(
        extractTextFromFile(uuidPath, 'architecture.pdf'),
      ).resolves.toContain('DocMind Upload Saved Without Extension PDF Test');

      const missingPath = join(dir, 'secret-missing-file.txt');
      let caughtError: unknown;
      try {
        await extractTextFromFile(missingPath);
      } catch (err) {
        caughtError = err;
      }
      expect(caughtError).toBeInstanceOf(TextExtractionError);
      expect((caughtError as Error).message).not.toContain(missingPath);
      expect((caughtError as Error).message).not.toContain(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
