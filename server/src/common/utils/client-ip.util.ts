import type { Request } from 'express';

/**
 * 提取客户端真实 IP：
 * 在单层 Nginx 反代架构下优先信任由 Nginx 用 $remote_addr 覆写的 X-Real-IP，
 * 避免读取可被客户端任意伪造的 X-Forwarded-For 首项而绕过单 IP 限流与日配额。
 */
export function extractClientIp(req: Request): string {
  const realIpHeader = req.headers['x-real-ip'];
  let rawIp = '';

  if (typeof realIpHeader === 'string' && realIpHeader.trim()) {
    rawIp = realIpHeader.trim();
  } else if (Array.isArray(realIpHeader) && realIpHeader[0]?.trim()) {
    rawIp = realIpHeader[0].trim();
  } else {
    rawIp = req.ip || req.socket?.remoteAddress || '';
  }

  if (!rawIp) {
    return 'unknown';
  }
  if (rawIp === '::1') {
    return '127.0.0.1';
  }
  if (rawIp.startsWith('::ffff:')) {
    return rawIp.slice(7);
  }
  return rawIp;
}
