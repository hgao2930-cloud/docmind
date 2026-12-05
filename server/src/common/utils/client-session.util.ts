import type { Request } from 'express';

const SESSION_ID_PATTERN = /^[a-zA-Z0-9_-]{8,64}$/;

/**
 * 提取前端匿名访客会话标识（X-Session-Id），用于零登录下的多访客会话列表隔离
 */
export function extractClientSessionId(req: Request): string {
  const raw = req.headers['x-session-id'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (SESSION_ID_PATTERN.test(trimmed)) {
      return trimmed;
    }
  }
  return '';
}
