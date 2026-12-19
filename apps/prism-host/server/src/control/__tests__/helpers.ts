import { request as httpRequest } from 'node:http';

/** Sends one loopback HTTP request to `127.0.0.1:<port>` for control-server unit tests. */
export function sendControlHttp(options: {
  body?: string;
  headers?: Record<string, string>;
  method: string;
  path: string;
  port: number;
  token?: string;
}): Promise<{ body: string; json: unknown; status: number }> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { ...options.headers };
    if (options.token !== undefined) {
      headers.authorization = `Bearer ${options.token}`;
    }
    if (options.body !== undefined) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = String(Buffer.byteLength(options.body));
    }

    const req = httpRequest(
      {
        headers,
        host: '127.0.0.1',
        method: options.method,
        path: options.path,
        port: options.port,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => {
          chunks.push(chunk);
        });
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json: unknown = null;
          try {
            json = JSON.parse(text);
          } catch {
            // Non-JSON response body.
          }
          resolve({ body: text, json, status: res.statusCode ?? 0 });
        });
      },
    );
    req.on('error', reject);
    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}
