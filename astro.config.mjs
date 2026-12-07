import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';
import { remarkSidenotes } from './src/lib/sidenotes-remark.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = __dirname;

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ALLOWED_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'avif', 'gif', 'svg']);
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_UPLOAD_BYTES + 2 * 1024 * 1024) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.end(JSON.stringify(data));
}

function isLocalhostRequest(req) {
  const host = String(req.headers.host || '').toLowerCase();
  const remote = String(req.socket?.remoteAddress || '').toLowerCase();
  const hostOk = host.startsWith('127.0.0.1') || host.startsWith('localhost') || host.startsWith('[::1]');
  const remoteOk =
    !remote || remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
  return hostOk && remoteOk && !process.env.GITHUB_TOKEN;
}

function safeResolveInside(baseDir, relPath) {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(baseDir, relPath);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    return null;
  }
  return resolvedTarget;
}

function localStudioDevPlugin() {
  return {
    name: 'kraftwerk-local-studio-api',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = (req.url || '').split('?')[0];
        if (!url.startsWith('/api/')) {
          return next();
        }

        if (!isLocalhostRequest(req)) {
          return sendJson(res, 403, {
            ok: false,
            error: 'Local direct-write mode is restricted to localhost without GITHUB_TOKEN.',
          });
        }

        if (req.method === 'POST' && url === '/api/feedback') {
          try {
            const raw = await readRawBody(req);
            const payload = JSON.parse(raw.toString('utf8') || '{}');
            const honeypot = String(payload.website || '').trim();
            if (honeypot) {
              return sendJson(res, 200, {
                ok: true,
                mode: 'local-dev',
                message: '意见已发送，感谢反馈。',
              });
            }
            const message = String(payload.message || '').trim();
            const email = String(payload.email || '').trim();
            if (message.length < 5 || message.length > 4000) {
              return sendJson(res, 400, {
                ok: false,
                error: '反馈内容长度需在 5–4000 个字符之间。',
              });
            }
            if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
              return sendJson(res, 400, {
                ok: false,
                error: '联系邮箱格式不正确。',
              });
            }
            return sendJson(res, 200, {
              ok: true,
              mode: 'local-dev',
              status: 'delivered',
              channel: 'local-mock',
              message: '本地开发模式：意见校验通过，已模拟投递至 zoggieliu@gmail.com。',
            });
          } catch (err) {
            return sendJson(res, 400, {
              ok: false,
              error: err instanceof Error ? err.message : 'Invalid feedback payload.',
            });
          }
        }

        if (req.method === 'GET' && url === '/api/guestbook/notes') {
          return sendJson(res, 200, { ok: true, notes: [] });
        }

        if (req.method === 'POST' && url === '/api/guestbook/register') {
          return sendJson(res, 200, {
            ok: true,
            status: 'pending',
            message: '本地开发模式：已模拟提交注册审核至站长邮箱。',
          });
        }

        if (req.method === 'POST' && url === '/api/guestbook/notes') {
          return sendJson(res, 403, {
            ok: false,
            code: 'UNREGISTERED',
            error: '本地开发模式：该邮箱尚未通过审核，请先提交注册审核。',
          });
        }

        if (req.method === 'POST' && url === '/api/pick-feedback') {
          try {
            const raw = await readRawBody(req);
            const payload = JSON.parse(raw.toString('utf8') || '{}');
            const id = String(payload.id || '').trim();
            if (!id) {
              return sendJson(res, 400, { ok: false, error: '缺少文章标识 id。' });
            }
            return sendJson(res, 200, {
              ok: true,
              id,
              count: 1,
              savedToKv: false,
              message: '本地开发模式：已记录反馈。',
            });
          } catch {
            return sendJson(res, 400, { ok: false, error: 'Invalid payload.' });
          }
        }

        if (req.method === 'GET' && url === '/api/studio/moderation') {
          return sendJson(res, 200, {
            ok: true,
            kvBound: false,
            pendingNotes: [],
            approvedCount: 0,
            approvedNotes: [],
            feedbacks: [],
            pickFeedbacks: [],
            curatorTelemetry: { lastRun: null, history: [], lastAlert: null },
          });
        }

        if (req.method === 'GET' && url === '/api/studio-mode') {
          return sendJson(res, 200, {
            mode: 'local-dev',
            authRequired: false,
            localOnly: true,
            writeTarget: 'src/content/writing/',
            uploadTarget: 'public/uploads/',
          });
        }

        if (url === '/api/auth') {
          return sendJson(res, 200, {
            ok: true,
            authenticated: true,
            mode: 'local-dev',
          });
        }

        if (req.method === 'POST' && url === '/api/publish') {
          try {
            const raw = await readRawBody(req);
            const payload = JSON.parse(raw.toString('utf8'));
            const slug = String(payload.slug || '').trim();
            if (
              !slug ||
              slug.includes('..') ||
              slug.includes('/') ||
              slug.includes('\\') ||
              !SLUG_RE.test(slug)
            ) {
              return sendJson(res, 400, {
                ok: false,
                error: 'Invalid slug: lowercase alphanumeric and hyphens only.',
              });
            }
            const title = String(payload.title || '').trim();
            const summary = String(payload.summary || '').trim();
            const category = String(payload.category || '随笔').trim() || '随笔';
            const body = String(payload.body || '').trim();
            if (!title || !summary || !body) {
              return sendJson(res, 400, {
                ok: false,
                error: 'Title, summary, and Markdown body are required.',
              });
            }

            const dateStr =
              payload.date && /^\d{4}-\d{2}-\d{2}$/.test(String(payload.date).trim())
                ? String(payload.date).trim()
                : new Date().toISOString().slice(0, 10);

            const tags = (
              Array.isArray(payload.tags)
                ? payload.tags
                : String(payload.tags || '').split(/[,，]/)
            )
              .map((t) => String(t).trim())
              .filter(Boolean);

            const frontmatter = [
              '---',
              `title: ${JSON.stringify(title)}`,
              `date: ${dateStr}`,
              `category: ${JSON.stringify(category)}`,
              `tags: [${tags.map((t) => JSON.stringify(t)).join(', ')}]`,
              `summary: ${JSON.stringify(summary)}`,
              `draft: ${Boolean(payload.draft)}`,
              '---',
              '',
            ].join('\n');

            const writingDir = path.join(ROOT, 'src', 'content', 'writing');
            const targetPath = safeResolveInside(writingDir, `${slug}.md`);
            if (!targetPath) {
              return sendJson(res, 400, { ok: false, error: 'Path traversal rejected.' });
            }

            fs.mkdirSync(writingDir, { recursive: true });
            fs.writeFileSync(targetPath, `${frontmatter}${body}\n`, 'utf8');

            return sendJson(res, 200, {
              ok: true,
              mode: 'local-dev',
              slug,
              path: `src/content/writing/${slug}.md`,
              url: `/writing/${slug}`,
            });
          } catch (err) {
            return sendJson(res, 500, {
              ok: false,
              error: err instanceof Error ? err.message : 'Local publish failed.',
            });
          }
        }

        if (req.method === 'POST' && url === '/api/upload-image') {
          try {
            const raw = await readRawBody(req);
            const payload = JSON.parse(raw.toString('utf8'));
            const filename = String(payload.filename || '').trim();
            const contentBase64 = String(payload.contentBase64 || '').trim();
            if (
              !filename ||
              filename.includes('..') ||
              filename.includes('/') ||
              filename.includes('\\') ||
              filename.includes('\0')
            ) {
              return sendJson(res, 400, { ok: false, error: 'Unsafe filename rejected.' });
            }
            const dot = filename.lastIndexOf('.');
            const ext = dot > 0 ? filename.slice(dot + 1).toLowerCase() : '';
            if (!ALLOWED_EXTS.has(ext)) {
              return sendJson(res, 400, { ok: false, error: `Unsupported extension: .${ext}` });
            }
            const bytes = Buffer.from(contentBase64, 'base64');
            if (bytes.length === 0 || bytes.length > MAX_UPLOAD_BYTES) {
              return sendJson(res, 413, { ok: false, error: 'Image size must be 1B - 8MB.' });
            }
            const base =
              (dot > 0 ? filename.slice(0, dot) : filename)
                .toLowerCase()
                .replace(/[^a-z0-9-_]+/g, '-')
                .replace(/^-+|-+$/g, '')
                .slice(0, 48) || 'image';
            const now = new Date();
            const yyyy = String(now.getUTCFullYear());
            const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
            const safeName = `${base}-${now.getTime().toString(36)}.${ext}`;
            const uploadsDir = path.join(ROOT, 'public', 'uploads');
            const targetPath = safeResolveInside(uploadsDir, path.join(yyyy, mm, safeName));
            if (!targetPath) {
              return sendJson(res, 400, { ok: false, error: 'Path traversal rejected.' });
            }
            fs.mkdirSync(path.dirname(targetPath), { recursive: true });
            fs.writeFileSync(targetPath, bytes);
            return sendJson(res, 200, {
              ok: true,
              mode: 'local-dev',
              path: `public/uploads/${yyyy}/${mm}/${safeName}`,
              url: `/uploads/${yyyy}/${mm}/${safeName}`,
            });
          } catch (err) {
            return sendJson(res, 500, {
              ok: false,
              error: err instanceof Error ? err.message : 'Local upload failed.',
            });
          }
        }

        next();
      });
    },
  };
}

function minifyInlineScriptsIntegration() {
  function walkHtml(dir, out = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walkHtml(full, out);
      else if (entry.name.endsWith('.html')) out.push(full);
    }
    return out;
  }

  return {
    name: 'kraftwerk-minify-inline-scripts',
    hooks: {
      'astro:build:done': ({ dir }) => {
        const distDir = fileURLToPath(dir);
        for (const htmlFile of walkHtml(distDir)) {
          const html = fs.readFileSync(htmlFile, 'utf8');
          const next = html.replace(
            /(<script(?![^>]*\bsrc=)[^>]*>)([\s\S]*?)(<\/script>)/gi,
            (full, open, body, close) => {
              if (body.length < 4000) return full;
              try {
                const res = transformSync(body, {
                  loader: 'js',
                  minify: true,
                  target: 'es2020',
                  charset: 'utf8',
                });
                return `${open}${res.code.trim()}${close}`;
              } catch {
                return full;
              }
            }
          );
          if (next !== html) fs.writeFileSync(htmlFile, next, 'utf8');
        }
      },
    },
  };
}

export default defineConfig({
  site: 'https://kraftwerk.site',
  output: 'static',
  integrations: [
    sitemap({
      filter: (page) => !page.endsWith('/studio/') && !page.endsWith('/studio'),
    }),
    minifyInlineScriptsIntegration(),
  ],
  markdown: {
    remarkPlugins: [remarkSidenotes],
    shikiConfig: {
      themes: {
        light: 'github-light',
        dark: 'github-dark',
      },
      wrap: true,
    },
  },
  vite: {
    plugins: [localStudioDevPlugin()],
  },
});
