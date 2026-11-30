import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

interface EmbeddingApiResponse {
    data: Array<{
        index: number;
        embedding: number[];
    }>;
}

@Injectable()
export class AiService {
    private readonly logger = new Logger(AiService.name);
    private readonly baseUrl: string;
    private readonly apiKey: string;
    private readonly embeddingModel: string;
    private readonly dimensions: number;

    constructor(private readonly config: ConfigService) {
        // 优先读 EMBEDDING_*，没配则回退到 LLM_*，并去掉 baseUrl 末尾多余斜杠
        const rawBase =
            this.config.get<string>('EMBEDDING_BASE_URL') ||
            this.config.getOrThrow<string>('LLM_BASE_URL');
        this.baseUrl = rawBase.replace(/\/+$/, '');
        this.apiKey =
            this.config.get<string>('EMBEDDING_API_KEY') ||
            this.config.getOrThrow<string>('LLM_API_KEY');
        this.embeddingModel =
            this.config.get<string>('EMBEDDING_MODEL') || 'BAAI/bge-m3';
        this.dimensions = Number(
            this.config.get<string>('EMBEDDING_DIMENSIONS') || 1024,
        );
        if (!Number.isInteger(this.dimensions) || this.dimensions <= 0) {
            throw new Error('EMBEDDING_DIMENSIONS 配置必须为正整数');
        }
    }
    async embedTexts(texts: string[]): Promise<number[][]> {
        if (texts.length === 0) return []
        const BATCH_SIZE = 16
        const results: number[][] = []
        for (let i = 0; i < texts.length; i += BATCH_SIZE) {
            const batch = texts.slice(i, i + BATCH_SIZE)
            const batchVector = await this.embedBatch(batch)
            results.push(...batchVector)
        }
        return results
    }
    async embedQuery(text: string): Promise<number[]> {
        const trimmed = text.trim()
        if (!trimmed) throw new Error('embedQuery: 查询文本不能为空')
        const [vector] = await this.embedTexts([trimmed])
        return vector
    }
    private async embedBatch(batch: string[]): Promise<number[][]> {
        const res = await fetch(`${this.baseUrl}/embeddings`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${this.apiKey}`,
            },
            body: JSON.stringify({
                model: this.embeddingModel,
                input: batch,
            }),
            signal: AbortSignal.timeout(30_000), // 30 秒超时保护，Node 内置
        });
        if (!res.ok) {
            const text = await res.text();
            const msg = `Embedding 请求失败 (${res.status}): ${text.slice(0, 300)}`;
            this.logger.error(msg);
            throw new Error(msg);
        }
        const json = (await res.json()) as Partial<EmbeddingApiResponse>;
        if (!Array.isArray(json?.data)) {
            throw new Error('Embedding 响应格式异常：缺少 data 数组');
        }
        const vectors = [...json.data]
            .sort((a, b) => a.index - b.index)
            .map((item) => item.embedding);
        if (vectors.length !== batch.length) {
            throw new Error(`Embedding 返回数量不匹配：期望 ${batch.length}，实际 ${vectors.length}`);
        }
        for (const vector of vectors) {
            if (!Array.isArray(vector) || vector.length !== this.dimensions) {
                throw new Error(
                    `向量维度不匹配：期望 ${this.dimensions}，实际 ${Array.isArray(vector) ? vector.length : '非数组'}`,
                );
            }
        }
        return vectors
    }
}