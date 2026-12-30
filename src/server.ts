import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import type { Readable } from 'node:stream';
import Fastify, { type FastifyInstance } from 'fastify';
import { DiskFullError } from './disk.ts';
import { UserError } from './exec.ts';
import type { Jobs } from './jobs.ts';
import { Phone } from './phone.ts';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
};
const PAGE = { '/': 'index.html', '/style.css': 'style.css', '/app.js': 'app.js', '/icon.svg': 'icon.svg' };

interface NewJobQuery {
  id: string;
  name: string;
  limitMb: number;
  longestSide: number;
}
type ById = { Params: { id: string } };

export function buildServer(jobs: Jobs, findAddress?: () => string | undefined): FastifyInstance {
  const app = Fastify({ bodyLimit: Number.MAX_SAFE_INTEGER, forceCloseConnections: true });
  const phone = new Phone((req, res) => app.routing(req, res), findAddress);
  app.addHook('onClose', () => phone.close());

  // Any website open in the browser can send requests to this Mac, so only answer our own page.
  app.addHook('onRequest', async (request, reply) => {
    const host = request.headers.host ?? '';
    const ours = ['localhost', '127.0.0.1', phone.host].includes(host.replace(/:\d+$/, ''));
    const { origin } = request.headers;
    if (!ours || (origin !== undefined && origin !== `http://${host}`)) {
      return reply.code(403).send({ message: 'Not allowed.' });
    }
    reply.headers({
      'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cache-control': 'no-store',
    });
  });

  app.setErrorHandler<Error & { statusCode?: number }>((error, request, reply) => {
    if (error instanceof DiskFullError) return reply.code(507).send({ message: error.message });
    if (error instanceof UserError) return reply.code(409).send({ message: error.message });
    if (error.statusCode && error.statusCode < 500) return reply.code(error.statusCode).send({ message: error.message });
    if (request.raw.destroyed && !request.raw.complete) return reply.code(400).send({ message: 'The upload was interrupted.' });
    console.error(error);
    return reply.code(500).send({ message: 'Something went wrong. The terminal has the details.' });
  });

  // Hand uploads over as a stream, so a large video never has to fit in memory.
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('application/octet-stream', (_request, payload, done) => done(null, payload));

  for (const [path, file] of Object.entries(PAGE)) {
    app.get(path, async (_request, reply) => {
      reply.type(TYPES[extname(file)]!);
      return readFile(new URL(`../public/${file}`, import.meta.url));
    });
  }

  app.get('/api/jobs', async () => jobs.list());

  app.post<{ Querystring: NewJobQuery; Body: Readable }>('/api/jobs', {
    schema: {
      querystring: {
        type: 'object',
        required: ['id', 'name', 'limitMb', 'longestSide'],
        properties: {
          id: { type: 'string', pattern: '^[0-9a-f-]{36}$' },
          name: { type: 'string' },
          limitMb: { type: 'number', minimum: 1, maximum: 4000 },
          longestSide: { type: 'integer', minimum: 16, maximum: 10_000 },
        },
      },
    },
  }, async (request, reply) => {
    const { id, name, limitMb, longestSide } = request.query;
    if (!request.body) return reply.code(400).send({ message: 'No file was sent.' });
    reply.code(201);
    return jobs.create({
      id, name, limitBytes: limitMb * 1_000_000, longestSide,
      body: request.body, expectedBytes: Number(request.headers['content-length']) || 0,
    });
  });

  app.post<ById>('/api/jobs/:id/continue', async (request, reply) => {
    if (!jobs.confirm(request.params.id)) return reply.code(404).send({ message: 'That file is no longer waiting.' });
    return jobs.get(request.params.id);
  });

  app.delete<ById>('/api/jobs/:id', async (request, reply) => {
    await jobs.remove(request.params.id);
    return reply.code(204).send();
  });

  app.get<ById>('/api/jobs/:id/file', async (request, reply) => {
    const file = jobs.file(request.params.id);
    if (!file) return reply.code(404).send({ message: 'That file is no longer here.' });
    return reply
      .type(TYPES[extname(file.path)]!)
      .header('content-length', file.view.outputBytes)
      .header('content-disposition', `attachment; filename*=UTF-8''${encodeName(file.view.outputName!)}`)
      .send(createReadStream(file.path));
  });

  app.post('/api/phone', async () => phone.open());
  app.delete('/api/phone', async (_request, reply) => {
    // Answer first: this request may itself have come from a phone.
    setImmediate(() => void phone.close());
    return reply.code(204).send();
  });

  return app;
}

/** Percent-encodes a name for a download header (RFC 8187). */
function encodeName(name: string): string {
  return encodeURIComponent(name.toWellFormed()).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}
