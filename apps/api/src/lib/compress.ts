// Compresses text responses (app files, JSON) with Node's built-in zlib, so a
// phone on a slow link downloads about a third of the bytes. Brotli when the
// browser accepts it, otherwise gzip. Images, ranges and tiny bodies are left alone.
import { Readable } from 'node:stream';
import { constants, createBrotliCompress, createGzip } from 'node:zlib';
import type { FastifyInstance } from 'fastify';

const TEXT = /^(text\/|application\/(json|javascript|manifest\+json|xml)|image\/svg\+xml)/i;
const MIN_BYTES = 1024;

export function registerCompression(app: FastifyInstance) {
  app.addHook('onSend', async (req, reply, payload) => {
    if (payload == null || reply.getHeader('content-encoding') || req.headers.range) return payload;
    if (reply.statusCode === 204 || reply.statusCode === 304 || req.method === 'HEAD') return payload;
    const type = String(reply.getHeader('content-type') ?? '');
    if (!TEXT.test(type)) return payload;
    const size = Number(reply.getHeader('content-length') ?? (typeof payload === 'string' ? Buffer.byteLength(payload) : Buffer.isBuffer(payload) ? payload.length : MIN_BYTES));
    if (size < MIN_BYTES) return payload;

    const accept = String(req.headers['accept-encoding'] ?? '');
    const enc = /\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : null;
    reply.header('vary', 'accept-encoding');
    if (!enc) return payload;

    const source = typeof payload === 'string' || Buffer.isBuffer(payload) ? Readable.from([payload]) : (payload as Readable);
    if (typeof (source as Readable).pipe !== 'function') return payload;
    const zip = enc === 'br'
      ? createBrotliCompress({ params: { [constants.BROTLI_PARAM_QUALITY]: 5, [constants.BROTLI_PARAM_SIZE_HINT]: size } })
      : createGzip({ level: 6 });
    reply.header('content-encoding', enc);
    reply.removeHeader('content-length');
    return (source as Readable).pipe(zip);
  });
}
