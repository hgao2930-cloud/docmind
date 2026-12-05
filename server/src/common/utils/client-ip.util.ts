import type { Request } from 'express';

/**
 * 提取客户端真实 IP（兼容 Nginx X-Forwarded-For / X-Real-IP 与本地 IPv6 映射地址）
 */
export function extractClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  let rawIp = '';

  if (typeof forwarded === 'string' && forwarded.trim()) {
    rawIp = forwarded.split(',')[0].trim();
  } else if (Array.isArray(forwarded) && forwarded[0]) {
    rawIp = forwarded[0].split(',')[0].trim();
  } else if (typeof req.headers['x-real-ip'] === 'string') {
    rawIp = req.headers['x-real-ip'].trim();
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
