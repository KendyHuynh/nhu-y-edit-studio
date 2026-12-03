import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  ALLOWED_STYLES,
  ASPECT_DIMENSIONS,
  runLocalCopyrightPrecheck,
} from './lib/copyright-rules.js';
import {
  checkAssetCopyright,
  generateAnimeCartoonScenes,
  mapGeminiError,
} from './lib/gemini-service.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ALLOWED_MEDIA_TYPES = new Set(['image', 'video', 'audio']);
const MAX_FRAME_BASE64_LEN = 2_000_000;
const MAX_AUDIO_BASE64_LEN = 3_500_000;

export function createApp(rootDir = __dirname, deps = {}) {
  const app = express();
  app.disable('x-powered-by');

  const aiGenerate = deps.generateAnimeCartoonScenes || generateAnimeCartoonScenes;
  const aiCheckCopyright = deps.checkAssetCopyright || checkAssetCopyright;

  // JSON body parser scoped exclusively to /api routes with bounded limit
  app.use('/api', express.json({ limit: '8mb' }));

  // Health/status check for AI capabilities (never exposes secrets)
  app.get('/api/ai/status', (_req, res) => {
    res.json({
      ok: true,
      freeTierModel: (process.env.GEMINI_MODEL || 'gemini-2.5-flash').trim(),
      configured: Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim()),
    });
  });

  // Real-time CLI background job progress tracking endpoints
  app.get('/api/jobs', (_req, res) => {
    const jobsRoot = path.join(rootDir, 'jobs');
    if (!fs.existsSync(jobsRoot)) return res.json([]);
    const list = fs.readdirSync(jobsRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => {
        try {
          const p = path.join(jobsRoot, d.name, 'progress.json');
          if (!fs.existsSync(p)) return null;
          return JSON.parse(fs.readFileSync(p, 'utf8'));
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
    res.json(list);
  });

  app.get('/api/jobs/:jobId/progress', (req, res) => {
    const safeId = String(req.params.jobId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safeId) return res.status(400).json({ error: 'jobId không hợp lệ' });
    const progressPath = path.join(rootDir, 'jobs', safeId, 'progress.json');
    if (!fs.existsSync(progressPath)) return res.status(404).json({ error: 'Không tìm thấy job' });
    try {
      res.json(JSON.parse(fs.readFileSync(progressPath, 'utf8')));
    } catch {
      res.status(500).json({ error: 'Không đọc được progress.json' });
    }
  });

  // 1. Free-tier AI Anime / Cartoon original scene generator
  app.post('/api/ai/generate-anime', async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    const style = typeof body.style === 'string' ? body.style.trim() : 'anime';
    const aspect = typeof body.aspect === 'string' ? body.aspect.trim() : '16:9';
    const sceneCount = Number.isInteger(Number(body.sceneCount)) ? Number(body.sceneCount) : 1;

    if (!prompt || prompt.length < 3 || prompt.length > 600) {
      return res.status(400).json({
        error: 'Vui lòng nhập mô tả hình ảnh anime/hoạt hình từ 3 đến 600 ký tự.',
      });
    }
    if (!ALLOWED_STYLES.includes(style)) {
      return res.status(400).json({ error: 'Phong cách minh họa không hợp lệ.' });
    }
    if (!Object.prototype.hasOwnProperty.call(ASPECT_DIMENSIONS, aspect)) {
      return res.status(400).json({ error: 'Tỉ lệ khung hình không hợp lệ.' });
    }
    if (sceneCount < 1 || sceneCount > 4) {
      return res.status(400).json({ error: 'Số cảnh tạo mỗi lượt chỉ từ 1 đến 4 cảnh.' });
    }

    const brandColors = body.brandColors && typeof body.brandColors === 'object'
      ? {
          bg: typeof body.brandColors.bg === 'string' ? body.brandColors.bg.slice(0, 20) : '',
          accent: typeof body.brandColors.accent === 'string' ? body.brandColors.accent.slice(0, 20) : '',
        }
      : null;

    try {
      const result = await aiGenerate({ prompt, style, aspect, sceneCount, brandColors });
      return res.json(result);
    } catch (err) {
      const mapped = mapGeminiError(err);
      return res.status(mapped.status).json({ error: mapped.error, code: mapped.code });
    }
  });

  // 2. Always-on Copyright Checker for Images, Videos, and Audio (YT Content ID & TikTok)
  app.post('/api/ai/check-copyright', async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const mediaType = typeof body.mediaType === 'string' ? body.mediaType.trim() : '';
    const filename = typeof body.filename === 'string' ? body.filename.trim().slice(0, 255) : '';
    const mimeType = typeof body.mimeType === 'string' ? body.mimeType.trim().slice(0, 80) : '';
    const durationSec = Number.isFinite(Number(body.durationSec)) ? Math.max(0, Number(body.durationSec)) : 0;

    if (!ALLOWED_MEDIA_TYPES.has(mediaType)) {
      return res.status(400).json({ error: 'Loại tài nguyên phải là image, video hoặc audio.' });
    }
    if (!filename) {
      return res.status(400).json({ error: 'Thiếu tên file để kiểm tra bản quyền.' });
    }

    const imageFrames = [];
    if (Array.isArray(body.imageFrames)) {
      for (const f of body.imageFrames.slice(0, 2)) {
        if (f && typeof f.data === 'string' && f.data.length > 0 && f.data.length <= MAX_FRAME_BASE64_LEN) {
          imageFrames.push({
            mimeType: typeof f.mimeType === 'string' ? f.mimeType.slice(0, 40) : 'image/jpeg',
            data: f.data,
          });
        }
      }
    }

    let audioSample = null;
    if (
      body.audioSample &&
      typeof body.audioSample === 'object' &&
      typeof body.audioSample.data === 'string' &&
      body.audioSample.data.length > 0 &&
      body.audioSample.data.length <= MAX_AUDIO_BASE64_LEN
    ) {
      audioSample = {
        mimeType: typeof body.audioSample.mimeType === 'string' ? body.audioSample.mimeType.slice(0, 40) : 'audio/wav',
        data: body.audioSample.data,
      };
    }

    const localCheck = runLocalCopyrightPrecheck({ filename, mediaType, mimeType, durationSec, source: 'upload' });

    try {
      const verdict = await aiCheckCopyright({
        mediaType,
        filename,
        mimeType,
        durationSec,
        imageFrames,
        audioSample,
      });
      return res.json({ ...verdict, localPrecheck: localCheck });
    } catch (err) {
      const mapped = mapGeminiError(err);
      return res.status(mapped.status).json({
        error: mapped.error,
        code: mapped.code,
        localPrecheck: localCheck,
      });
    }
  });

  // Serve browser JS modules
  app.use('/js', express.static(path.join(rootDir, 'js'), { dotfiles: 'deny' }));

  // Serve only JSON sample catalogs under /data (block CLI scripts like seed-firestore.mjs)
  app.use('/data', (req, res, next) => {
    if (!req.path.endsWith('.json')) {
      return res.status(404).end();
    }
    res.setHeader('Cache-Control', 'public, max-age=300');
    next();
  }, express.static(path.join(rootDir, 'data'), { dotfiles: 'deny' }));

  // Serve Firebase client config
  app.get('/firebase-config.js', (_req, res) => {
    res.sendFile(path.join(rootDir, 'firebase-config.js'));
  });

  // Serve main app HTML
  app.get(['/', '/index.html'], (_req, res) => {
    res.sendFile(path.join(rootDir, 'index.html'));
  });

  // Return 404 for dotfiles, source files, API misses, or missing assets
  app.use((req, res) => {
    if (req.path.startsWith('/api/')) {
      return res.status(404).json({ error: 'API endpoint not found' });
    }
    if (req.method === 'GET' && !path.extname(req.path) && !req.path.startsWith('/.')) {
      return res.sendFile(path.join(rootDir, 'index.html'));
    }
    res.status(404).end();
  });

  return app;
}

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  const PORT = Number(process.env.PORT) || 3000;
  const HOST = '0.0.0.0';
  const app = createApp();

  app.listen(PORT, HOST, () => {
    console.log(`Như Ý Edit Studio listening on http://${HOST}:${PORT}`);
  });
}
