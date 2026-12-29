import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import ipaddr from 'ipaddr.js';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'metadata.google.internal',
  'metadata',
]);

export interface SafeResolvedUrl {
  url: URL;
  resolvedIp: string;
  family: 4 | 6;
  hostname: string;
}

export interface PinnedHttpResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  bodyText: string;
  truncated: boolean;
}

/**
 * Normalizes dotted, compressed, hex-expanded, and IPv4-mapped IPv6 addresses
 * and blocks all non-unicast (loopback, private, link-local, CGNAT, multicast, etc.) ranges.
 */
export function isIpBlocked(rawIp: string): boolean {
  const cleaned = rawIp.trim().replace(/^\[|\]$/g, '');
  if (!cleaned) return true;
  if (!ipaddr.isValid(cleaned)) return true;

  let addr: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    addr = ipaddr.parse(cleaned);
  } catch {
    return true;
  }

  if (addr.kind() === 'ipv6') {
    const v6 = addr as ipaddr.IPv6;
    if (v6.isIPv4MappedAddress()) {
      const mappedV4 = v6.toIPv4Address();
      return mappedV4.range() !== 'unicast';
    }
    const range = v6.range();
    return range !== 'unicast';
  }

  const v4 = addr as ipaddr.IPv4;
  return v4.range() !== 'unicast';
}

function assertHostnameAllowed(rawHostname: string): string {
  const hostname = rawHostname.trim().replace(/^\[|\]$/g, '').toLowerCase();
  if (
    !hostname ||
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new Error('禁止访问内网、本地或元数据地址');
  }
  return hostname;
}

export async function resolveSafeExternalHost(
  rawHost: string,
): Promise<{ resolvedIp: string; family: 4 | 6; servername: string }> {
  const hostname = assertHostnameAllowed(rawHost);

  if (net.isIP(hostname) !== 0 || ipaddr.isValid(hostname)) {
    if (isIpBlocked(hostname)) {
      throw new Error('禁止访问受限 IP 网段（回环、私有、链路本地或保留地址）');
    }
    const parsed = ipaddr.parse(hostname);
    const normalized =
      parsed.kind() === 'ipv6' && (parsed as ipaddr.IPv6).isIPv4MappedAddress()
        ? (parsed as ipaddr.IPv6).toIPv4Address()
        : parsed;
    return {
      resolvedIp: normalized.toString(),
      family: normalized.kind() === 'ipv6' ? 6 : 4,
      servername: normalized.toString(),
    };
  }

  const records = await dns.lookup(hostname, { all: true });
  if (records.length === 0) {
    throw new Error('无法解析目标域名');
  }
  for (const rec of records) {
    if (isIpBlocked(rec.address)) {
      throw new Error('目标域名解析至受限内网地址，已拦截');
    }
  }
  const primary = records[0];
  return {
    resolvedIp: primary.address,
    family: primary.family === 6 ? 6 : 4,
    servername: hostname,
  };
}

export async function assertSafeExternalUrl(rawUrl: string): Promise<SafeResolvedUrl> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('无效的目标 URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 http 或 https 协议');
  }
  const resolved = await resolveSafeExternalHost(parsed.hostname);
  return {
    url: parsed,
    resolvedIp: resolved.resolvedIp,
    family: resolved.family,
    hostname: resolved.servername,
  };
}

/**
 * Executes an HTTP/HTTPS request pinned directly to the pre-validated IP address
 * (eliminating DNS rebinding TOCTOU), preserving Host header and TLS SNI,
 * enforcing a single deadline across connect + headers + streaming body read,
 * and aborting immediately if the body exceeds maxBytes.
 */
export async function pinnedHttpRequest(params: {
  target: SafeResolvedUrl;
  method: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: Buffer;
  timeoutMs: number;
  maxBytes: number;
  allowTruncate?: boolean;
}): Promise<PinnedHttpResult> {
  const { target, method, headers = {}, body, timeoutMs, maxBytes, allowTruncate = false } = params;
  const isHttps = target.url.protocol === 'https:';
  const defaultPort = isHttps ? 443 : 80;
  const port = target.url.port ? Number(target.url.port) : defaultPort;
  const reqPath = `${target.url.pathname || '/'}${target.url.search || ''}`;

  const requestHeaders: Record<string, string | number> = {
    ...headers,
    Host: target.url.host,
  };
  if (body && requestHeaders['Content-Length'] === undefined) {
    requestHeaders['Content-Length'] = body.length;
  }

  return new Promise<PinnedHttpResult>((resolve, reject) => {
    let settled = false;
    const finishError = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    };
    const finishOk = (res: PinnedHttpResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(res);
    };

    const transport = isHttps ? https : http;
    const req = transport.request(
      {
        hostname: target.resolvedIp,
        port,
        path: reqPath,
        method,
        headers: requestHeaders,
        family: target.family,
        // Keep exact IP binding; skip secondary DNS resolution entirely.
        lookup: (_host, opts, cb) => {
          if (opts && opts.all) {
            (cb as unknown as (err: NodeJS.ErrnoException | null, addresses: Array<{ address: string; family: number }>) => void)(
              null,
              [{ address: target.resolvedIp, family: target.family }],
            );
            return;
          }
          cb(null, target.resolvedIp, target.family);
        },
        ...(isHttps && !ipaddr.isValid(target.hostname)
          ? { servername: target.hostname }
          : {}),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const contentLengthHeader = res.headers['content-length'];
        const declaredLen =
          typeof contentLengthHeader === 'string' ? Number(contentLengthHeader) : Number.NaN;
        if (!allowTruncate && Number.isFinite(declaredLen) && declaredLen > maxBytes) {
          req.destroy();
          finishError(new Error(`目标响应体积超出上限（>${Math.round(maxBytes / 1024)}KB）`));
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;
        let truncated = false;

        res.on('data', (chunk: Buffer) => {
          if (settled) return;
          const remaining = maxBytes - total;
          if (chunk.length > remaining) {
            if (allowTruncate) {
              if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
              total = maxBytes;
              truncated = true;
              res.destroy();
              req.destroy();
              finishOk({
                status,
                headers: res.headers,
                bodyText: Buffer.concat(chunks).toString('utf8'),
                truncated: true,
              });
              return;
            }
            res.destroy();
            req.destroy();
            finishError(new Error(`目标响应体积超出上限（>${Math.round(maxBytes / 1024)}KB）`));
            return;
          }
          chunks.push(chunk);
          total += chunk.length;
        });

        res.on('end', () => {
          finishOk({
            status,
            headers: res.headers,
            bodyText: Buffer.concat(chunks).toString('utf8'),
            truncated,
          });
        });

        res.on('error', (err) => {
          finishError(err instanceof Error ? err : new Error('读取目标响应失败'));
        });
      },
    );

    const timer = setTimeout(() => {
      req.destroy(new Error('目标请求超时'));
    }, timeoutMs);

    req.on('error', (err) => {
      finishError(err instanceof Error ? err : new Error('目标请求失败'));
    });

    if (body && body.length > 0) {
      req.write(body);
    }
    req.end();
  });
}
