import { chunkText } from './chunker.util.js';
import { sha256 } from './hash.util.js';

describe('chunkText', () => {
  it('空字符串或纯空格测试', () => {
    expect(chunkText('')).toEqual([]);
    expect(chunkText('   \n\t  ')).toEqual([]);
  });

  it('100字短文本测试', () => {
    const shortText = '这是一段短文本测试。'.repeat(10);
    const result = chunkText(shortText);
    expect(result.length).toBe(1);
    expect(result[0].index).toBe(0);
  });

  it('多段长文本测试', () => {
    const longText =
      '第一段讲述人工智能的发展历程。近年来大模型技术取得了突破性进展。\n\n' +
      '第二段讨论向量检索的核心原理。合理的文本切片能显著提升召回率。\n\n' +
      '第三段总结工程落地的最佳实践。边界条件和单元测试同样不可或缺。';
    const result = chunkText(longText, { maxChars: 50, overlap: 10 });
    expect(result.length).toBeGreaterThan(1);
    for (const chunk of result) {
      expect(chunk.content.length).toBeLessThanOrEqual(50);
    }
    expect(result[1].content.slice(0, 10)).toContain(result[0].content.slice(-5));
  });

  it('无空行的超长单段', () => {
    const singleLineText = 'a'.repeat(1200);
    const result = chunkText(singleLineText);
    expect(result.length).toBeGreaterThan(1);
  });

  it('Windows 换行符与多余空行归一化', () => {
    const raw = '  第一句！\r\n\r\n\r\n\r\n第二句？  ';
    const result = chunkText(raw);
    expect(result).toHaveLength(1);
    expect(result[0].content).toBe('第一句！\n\n第二句？');
  });

  it('非法参数（含空文本场景）', () => {
    const sampleText = '这是一段用于测试参数校验的文本。';
    expect(() => chunkText(sampleText, { maxChars: 100, overlap: 60 })).toThrow();
    expect(() => chunkText('', { maxChars: -10 })).toThrow();
  });
});

describe('sha256', () => {
  it('对字符串和 Buffer 返回相同的 64 位十六进制哈希', () => {
    const fromStr = sha256('hello');
    const fromBuf = sha256(Buffer.from('hello'));
    expect(fromStr).toHaveLength(64);
    expect(fromStr).toBe(fromBuf);
    expect(fromStr).toBe('2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824');
  });
});
