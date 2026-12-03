/**
 * Như Ý Edit Studio CLI — Cấu hình mặc định, giới hạn an toàn & trình phân tích tham số dòng lệnh.
 */
import path from 'node:path';

export const ASPECT_PRESETS = {
  '16:9': { w: 1280, h: 720, label: 'YouTube Ngang 16:9' },
  '9:16': { w: 720, h: 1280, label: 'TikTok / Reels Dọc 9:16' },
  '1:1':  { w: 720, h: 720, label: 'Facebook Vuông 1:1' },
  '4:5':  { w: 720, h: 900, label: 'Instagram Đứng 4:5' },
};

export const ALLOWED_STYLES = ['anime', 'lofi', 'cartoon2d', 'manga', 'cinematic'];

export const SAFETY_DEFAULTS = {
  maxParts: 6,
  maxScenesPerPart: 5,
  maxTotalScenes: 24,
  minSceneDurationSec: 2,
  maxSceneDurationSec: 12,
  defaultTargetDurationSec: 28,
  defaultFps: 30,
  defaultTransitionSec: 0.5,
  defaultOutDir: './jobs',
};

export function createJobId() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const h = String(now.getHours()).padStart(2, '0');
  const min = String(now.getMinutes()).padStart(2, '0');
  const s = String(now.getSeconds()).padStart(2, '0');
  const rand = Math.random().toString(36).slice(2, 6);
  return `job_${y}${m}${d}_${h}${min}${s}_${rand}`;
}

/**
 * Phân tích tham số CLI không phụ thuộc thư viện ngoài.
 * Hỗ trợ: --flag value, --flag=value, và boolean flags (--background, --detach, --plan-only, --resume, --json, --follow, --watch)
 */
export function parseCliArgs(argv) {
  const args = argv.slice(2);
  let command = 'help';
  let startIdx = 0;

  if (args.length > 0 && !args[0].startsWith('-')) {
    command = args[0].toLowerCase();
    startIdx = 1;
  }

  const opts = {
    idea: '',
    script: '',
    jobId: '',
    outDir: SAFETY_DEFAULTS.defaultOutDir,
    aspect: '16:9',
    style: 'anime',
    targetDuration: SAFETY_DEFAULTS.defaultTargetDurationSec,
    parts: 0, // 0 = auto based on targetDuration
    maxParts: SAFETY_DEFAULTS.maxParts,
    maxScenesPerPart: SAFETY_DEFAULTS.maxScenesPerPart,
    maxTotalScenes: SAFETY_DEFAULTS.maxTotalScenes,
    fps: SAFETY_DEFAULTS.defaultFps,
    apiKey: process.env.GEMINI_API_KEY || '',
    model: (process.env.GEMINI_MODEL || 'gemini-3.8-flash').trim(),
    videoModel: (process.env.GEMINI_VIDEO_MODEL || 'gemini-omni-1.2-flash').trim(),
    maxRetries: Math.max(0, Math.min(20, Math.floor(Number(process.env.AI_MAX_RETRIES ?? 5)))),
    retryDelays: (process.env.AI_RETRY_DELAYS_SEC || '5,10,20,30,45').trim(),
    useVideoModel: false,
    voice: 'none', // 'none' | 'gemini-tts'
    geminiVoice: 'Aoede',
    music: 'ambient', // 'ambient' | 'none' | '/path/to/audio.mp3'
    webhookUrl: process.env.NHUY_WEBHOOK_URL || '',
    background: false,
    planOnly: false,
    resume: false,
    json: false,
    watch: false,
    follow: false,
    lines: 40,
    internalWorker: false,
  };

  const boolFlags = new Set([
    'background', 'detach', 'plan-only', 'resume', 'json',
    'watch', 'follow', 'use-video-model', 'internal-worker', 'help',
  ]);

  for (let i = startIdx; i < args.length; i++) {
    const token = args[i];
    if (!token.startsWith('-')) continue;

    if (token === '-h' || token === '--help') {
      command = 'help';
      continue;
    }

    let key = token.replace(/^--?/, '');
    let val = null;
    const eqIdx = key.indexOf('=');
    if (eqIdx !== -1) {
      val = key.slice(eqIdx + 1);
      key = key.slice(0, eqIdx);
    } else if (boolFlags.has(key)) {
      val = true;
    } else if (i + 1 < args.length) {
      val = args[++i];
    }

    switch (key) {
      case 'idea': opts.idea = String(val || '').trim(); break;
      case 'script': opts.script = String(val || '').trim(); break;
      case 'job-id':
      case 'job': opts.jobId = String(val || '').trim(); break;
      case 'out-dir':
      case 'output': opts.outDir = String(val || SAFETY_DEFAULTS.defaultOutDir).trim(); break;
      case 'aspect': opts.aspect = ASPECT_PRESETS[val] ? val : '16:9'; break;
      case 'style': opts.style = ALLOWED_STYLES.includes(val) ? val : 'anime'; break;
      case 'target-duration':
      case 'duration': opts.targetDuration = Math.max(6, Math.min(600, Number(val) || SAFETY_DEFAULTS.defaultTargetDurationSec)); break;
      case 'parts': opts.parts = Math.max(0, Math.floor(Number(val) || 0)); break;
      case 'max-parts': opts.maxParts = Math.max(1, Math.min(20, Math.floor(Number(val) || SAFETY_DEFAULTS.maxParts))); break;
      case 'max-scenes-per-part': opts.maxScenesPerPart = Math.max(1, Math.min(12, Math.floor(Number(val) || SAFETY_DEFAULTS.maxScenesPerPart))); break;
      case 'max-total-scenes': opts.maxTotalScenes = Math.max(1, Math.min(60, Math.floor(Number(val) || SAFETY_DEFAULTS.maxTotalScenes))); break;
      case 'fps': opts.fps = Math.max(15, Math.min(60, Math.floor(Number(val) || 30))); break;
      case 'api-key': opts.apiKey = String(val || '').trim(); break;
      case 'model': opts.model = String(val || 'gemini-3.8-flash').trim(); break;
      case 'video-model': opts.videoModel = String(val || 'gemini-omni-1.2-flash').trim(); break;
      case 'max-retries': opts.maxRetries = Math.max(0, Math.min(20, Math.floor(Number(val ?? 5)))); break;
      case 'retry-delays': opts.retryDelays = String(val || '5,10,20,30,45').trim(); break;
      case 'use-video-model': opts.useVideoModel = true; break;
      case 'voice': opts.voice = String(val || 'none').trim(); break;
      case 'gemini-voice': opts.geminiVoice = String(val || 'Aoede').trim(); break;
      case 'music': opts.music = String(val || 'ambient').trim(); break;
      case 'webhook-url':
      case 'webhook': opts.webhookUrl = String(val || '').trim(); break;
      case 'background':
      case 'detach': opts.background = true; break;
      case 'plan-only': opts.planOnly = true; break;
      case 'resume': opts.resume = true; break;
      case 'json': opts.json = true; break;
      case 'watch': opts.watch = true; break;
      case 'follow':
      case 'f': opts.follow = true; break;
      case 'lines':
      case 'n': opts.lines = Math.max(5, Math.min(500, Math.floor(Number(val) || 40))); break;
      case 'internal-worker': opts.internalWorker = true; break;
      default: break;
    }
  }

  opts.resolvedOutDir = path.resolve(process.cwd(), opts.outDir);
  return { command, opts };
}
