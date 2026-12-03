import { GoogleGenAI, Type } from '@google/genai';
import {
  ALLOWED_STYLES,
  getAspectDimensions,
  mergeCopyrightVerdict,
  runLocalCopyrightPrecheck,
  sanitizeSvgMarkup,
  sanitizeUserPromptForCopyright,
} from './copyright-rules.js';
import {
  DEFAULT_MAX_RETRIES,
  DEFAULT_RETRY_DELAYS_SEC,
  executePinnedModelWithRetry,
  ModelOverloadPausedError,
} from '../cli/retry-policy.mjs';

const PRIMARY_MODEL = (process.env.GEMINI_MODEL || 'gemini-3.8-flash').trim();
const SERVER_MAX_RETRIES = Number.isFinite(Number(process.env.AI_MAX_RETRIES))
  ? Math.max(0, Number(process.env.AI_MAX_RETRIES))
  : DEFAULT_MAX_RETRIES;
const SERVER_RETRY_DELAYS = process.env.AI_RETRY_DELAYS_SEC || DEFAULT_RETRY_DELAYS_SEC;

function getGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || !apiKey.trim()) {
    const err = new Error('Chưa cấu hình GEMINI_API_KEY trên máy chủ. Bạn có thể nhập Gemini API Key miễn phí trực tiếp ngay trên giao diện web.');
    err.statusCode = 503;
    err.code = 'MISSING_API_KEY';
    throw err;
  }
  return new GoogleGenAI({
    apiKey: apiKey.trim(),
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

/**
 * Luôn giữ cố định đúng 1 model đang cấu hình (`PRIMARY_MODEL`).
 * Khi gặp quá tải tạm thời (high demand / 429 / 503), KHÔNG tự ý đổi sang model khác
 * mà chờ theo backoff giãn cách rồi thử lại trên chính model đó.
 */
async function generateWithPinnedModel(ai, requestBuilder) {
  const model = PRIMARY_MODEL;
  const response = await executePinnedModelWithRetry({
    model,
    maxRetries: SERVER_MAX_RETRIES,
    retryDelaysSec: SERVER_RETRY_DELAYS,
    fn: async () => ai.models.generateContent({
      model,
      ...requestBuilder(),
    }),
  });
  return { response, usedModel: model };
}

function mapGeminiError(err) {
  const msg = String(err?.message || err || 'Lỗi gọi Gemini AI');
  const status = Number(err?.status || err?.statusCode || 500);
  if (err?.code === 'MISSING_API_KEY') {
    return { status: 503, error: msg, code: 'MISSING_API_KEY' };
  }
  if (err instanceof ModelOverloadPausedError || err?.code === 'MODEL_OVERLOAD_PAUSED') {
    return {
      status: 503,
      error: msg,
      code: 'MODEL_OVERLOAD_PAUSED',
      canResume: true,
      model: err.model || PRIMARY_MODEL,
      attempts: err.attempts || SERVER_MAX_RETRIES,
    };
  }
  if (status === 403 || /PERMISSION_DENIED|API_KEY_INVALID/i.test(msg)) {
    return {
      status: 403,
      error: 'API key Gemini không hợp lệ hoặc chưa được cấp quyền. Hãy kiểm tra lại trong Settings > Secrets.',
      code: 'API_KEY_INVALID',
    };
  }
  if (status === 429 || /RESOURCE_EXHAUSTED|quota|high demand/i.test(msg)) {
    return {
      status: 429,
      error: `Model ${PRIMARY_MODEL} đang quá tải tạm thời (${msg.slice(0, 140)}). Vui lòng bấm chạy tiếp sau ít giây.`,
      code: 'RESOURCE_EXHAUSTED',
      canResume: true,
      model: PRIMARY_MODEL,
    };
  }
  return {
    status: status >= 400 && status < 600 ? status : 502,
    error: `Không thể kết nối Gemini AI (${PRIMARY_MODEL}): ${msg.slice(0, 220)}`,
    code: 'UPSTREAM_ERROR',
  };
}

const STYLE_PROMPTS = {
  anime: 'Modern Japanese cel-shaded anime illustration with expressive anime character (luminous layered eyes, dynamic shaded hair highlights, crisp dark ink outlines, atmospheric sky/room lighting, subtle rim light and bokeh).',
  cartoon2d: 'Vibrant clean 2D vector cartoon / Chibi animation style with bold expressive outlines, playful proportions, warm bright colors, clear storytelling silhouette suited for YouTube/TikTok explainers.',
  lofi: 'Cozy Lofi Anime aesthetic with warm sunset/twilight gradients, soft window light, nostalgic pastel palette, calm detailed environment and peaceful original anime character.',
  manga: 'Full-color modern Webtoon / Manga illustration with dramatic cel shading, subtle speed-line energy accents, vibrant high-contrast palette, dynamic camera framing.',
};

/**
 * Generates 1 to 4 copyright-free original anime/cartoon SVG illustrations
 * using the free-tier gemini-4-hydrogen model.
 */
export async function generateAnimeCartoonScenes({
  prompt,
  style = 'anime',
  aspect = '16:9',
  sceneCount = 1,
  brandColors = null,
}) {
  const safeStyle = ALLOWED_STYLES.includes(style) ? style : 'anime';
  const count = Math.max(1, Math.min(4, Math.floor(Number(sceneCount) || 1)));
  const dims = getAspectDimensions(aspect);
  const ipGuard = sanitizeUserPromptForCopyright(prompt);

  const ai = getGeminiClient();

  const paletteNote = brandColors && brandColors.bg && brandColors.accent
    ? `Optionally harmonize ambient accents with user Brand Kit palette (bg: ${brandColors.bg}, accent: ${brandColors.accent}).`
    : 'Use a cohesive, cinematic anime color palette with strong foreground/background contrast.';

  const systemInstruction = [
    'You are a master Japanese anime & 2D cartoon vector illustrator for a Vietnamese video editor (Như Ý Edit Studio).',
    'Your job is to create 100% ORIGINAL, COPYRIGHT-FREE anime/cartoon scene illustrations as rich, high-craft standalone SVG markup so creators can publish safely on YouTube & TikTok without copyright strikes.',
    ipGuard.safetyDirective,
    'Visual Craft Rules for every svgMarkup:',
    `- Must be a complete valid <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dims.w} ${dims.h}" width="${dims.w}" height="${dims.h}">...</svg>.`,
    '- Use rich artistic vector layers: <defs> with multi-stop <linearGradient> and <radialGradient>, full-bleed scenic background, architectural/nature midground, well-proportioned original anime/cartoon subject/character with expressive face/eyes/hair/clothing folds and cel-shading shadows, plus foreground lighting/sparkles/clouds/depth elements.',
    '- NEVER include <script>, <foreignObject>, external image links, watermarks, brand logos, or cluttered paragraph text inside the SVG.',
    '- Keep visual storytelling crisp and readable even on mobile screens.',
    '- All titles, captions, styleNote, and originalityNote must be written in natural, friendly Vietnamese.',
  ].join('\n');

  const userMessage = [
    `Yêu cầu của người dùng: "${ipGuard.originalPrompt}"`,
    `Phong cách nghệ thuật: ${STYLE_PROMPTS[safeStyle]}`,
    `Tỉ lệ khung hình: ${aspect} (${dims.w}x${dims.h}).`,
    `Số cảnh cần tạo: ${count} cảnh (nếu > 1 cảnh hãy dựng thành mạch kể chuyện liền mạch từ mở đầu -> cao trào -> kết thúc cho video YouTube/TikTok).`,
    paletteNote,
    'Hãy trả về JSON chuẩn theo schema, mỗi cảnh có svgMarkup thật đẹp, nhiều lớp chi tiết chuẩn tranh minh họa anime/hoạt hình chuyên nghiệp.',
  ].join('\n');

  const { response, usedModel } = await generateWithPinnedModel(ai, () => ({
    contents: userMessage,
    config: {
      systemInstruction,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          copyrightNotice: {
            type: Type.STRING,
            description: 'Short Vietnamese reassurance explaining why these original anime/cartoon scenes are safe for YouTube & TikTok.',
          },
          scenes: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING, description: 'Short Vietnamese scene title (3-6 words).' },
                caption: { type: Type.STRING, description: 'Punchy short Vietnamese subtitle/caption for this scene (8-16 words).' },
                color: { type: Type.STRING, description: 'Hex tag color from #ef4444, #f97316, #eab308, #22c55e, #3b82f6, #64748b.' },
                durationBeats: { type: Type.INTEGER, description: 'Recommended scene length in beats (4, 6, or 8).' },
                styleNote: { type: Type.STRING, description: 'Brief Vietnamese description of the anime/cartoon visual composition.' },
                originalityNote: { type: Type.STRING, description: 'Brief Vietnamese copyright-safety note confirming original OC design.' },
                svgMarkup: { type: Type.STRING, description: `Complete detailed SVG artwork with viewBox="0 0 ${dims.w} ${dims.h}".` },
              },
              required: ['title', 'caption', 'color', 'durationBeats', 'svgMarkup'],
            },
          },
        },
        required: ['copyrightNotice', 'scenes'],
      },
    },
  }));

  const parsed = JSON.parse((response.text || '{}').trim());
  const rawScenes = Array.isArray(parsed.scenes) ? parsed.scenes : [];
  const validColors = new Set(['#ef4444', '#f97316', '#eab308', '#22c55e', '#3b82f6', '#64748b']);

  const scenes = rawScenes.slice(0, count).map((sc, idx) => {
    const cleanSvg = sanitizeSvgMarkup(sc.svgMarkup, dims.w, dims.h);
    if (!cleanSvg) return null;
    const beats = [4, 6, 8].includes(Number(sc.durationBeats)) ? Number(sc.durationBeats) : 6;
    return {
      title: String(sc.title || `Cảnh Anime ${idx + 1}`).slice(0, 60),
      caption: String(sc.caption || '').slice(0, 140),
      color: validColors.has(sc.color) ? sc.color : '#3b82f6',
      durationBeats: beats,
      styleNote: String(sc.styleNote || 'Minh họa Anime/Hoạt hình gốc').slice(0, 160),
      originalityNote: String(sc.originalityNote || 'Nhân vật & bối cảnh sáng tác 100% gốc — không dính IP bản quyền').slice(0, 180),
      svgMarkup: cleanSvg,
      width: dims.w,
      height: dims.h,
      copyright: runLocalCopyrightPrecheck({
        filename: sc.title || `anime_${idx + 1}.png`,
        mediaType: 'image',
        source: 'ai-anime-original',
      }),
    };
  }).filter(Boolean);

  if (scenes.length === 0) {
    const err = new Error('AI không trả về khung hình SVG hợp lệ. Vui lòng thử mô tả cụ thể hơn.');
    err.statusCode = 502;
    throw err;
  }

  return {
    model: usedModel,
    style: safeStyle,
    aspect,
    promptAdjustedForIp: ipGuard.hasCopyrightedIpMention,
    matchedCopyrightedIps: ipGuard.matchedIps,
    copyrightNotice: String(parsed.copyrightNotice || 'Toàn bộ hình ảnh Anime/Hoạt hình do AI tự sáng tác 100% gốc, không dùng logo/watermark hay nhân vật bản quyền.'),
    scenes,
  };
}

/**
 * Inspects an image, video (via key frames), or audio file (metadata + optional audio snippet)
 * for YouTube Content ID & TikTok copyright risks using free-tier gemini-4-hydrogen.
 */
export async function checkAssetCopyright({
  mediaType = 'image',
  filename = '',
  mimeType = '',
  durationSec = 0,
  imageFrames = [],
  audioSample = null,
}) {
  const localCheck = runLocalCopyrightPrecheck({
    filename,
    mediaType,
    mimeType,
    durationSec,
    source: 'upload',
  });

  const ai = getGeminiClient();

  const parts = [];

  if (Array.isArray(imageFrames)) {
    for (const frame of imageFrames.slice(0, 2)) {
      if (frame && typeof frame.data === 'string' && frame.data.length > 0) {
        const mime = /^image\/(jpeg|jpg|png|webp)$/i.test(frame.mimeType || '') ? frame.mimeType : 'image/jpeg';
        parts.push({
          inlineData: {
            mimeType: mime,
            data: frame.data,
          },
        });
      }
    }
  }

  if (mediaType === 'audio' && audioSample && typeof audioSample.data === 'string' && audioSample.data.length > 0) {
    const allowedAudioMimes = /^audio\/(wav|mpeg|mp3|ogg|webm|mp4|aac|flac)$/i;
    if (allowedAudioMimes.test(audioSample.mimeType || '')) {
      parts.push({
        inlineData: {
          mimeType: audioSample.mimeType,
          data: audioSample.data,
        },
      });
    }
  }

  const inspectionPrompt = [
    'Bạn là chuyên gia kiểm duyệt bản quyền YouTube Content ID và TikTok Copyright cho người sáng tạo nội dung Việt Nam.',
    `Loại tài nguyên: ${mediaType === 'video' ? 'Video (đính kèm ảnh khung hình trích xuất)' : (mediaType === 'audio' ? 'Âm thanh / Nhạc nền' : 'Hình ảnh')}`,
    `Tên file: "${filename}"`,
    `MIME: "${mimeType || 'unknown'}", Thời lượng: ${Number(durationSec || 0).toFixed(1)} giây.`,
    localCheck.issues.length > 0 ? `Cảnh báo sơ bộ từ tên file: ${localCheck.issues.join('; ')}` : 'Không có từ khóa vi phạm rõ ràng trong tên file.',
    'Hãy kiểm tra thật kỹ mọi yếu tố sau:',
    '1. Watermark / Logo nền tảng: TikTok, Douyin, CapCut, Getty Images, Shutterstock, iStock, đài truyền hình (VTV/HTV...), phụ đề phim re-up.',
    '2. Nhân vật / thương hiệu bản quyền: Anime/hoạt hình nổi tiếng (Doraemon, Naruto, One Piece, Dragon Ball, Pokémon, Ghibli, Disney, Marvel, Sanrio...), cảnh phim điện ảnh, logo thương hiệu lớn, hình ảnh người nổi tiếng chưa có quyền sử dụng.',
    '3. Âm thanh / Nhạc bản quyền (với audio hoặc video có tiếng): Nhạc thương mại, ca sĩ nổi tiếng, bản remix/cover dễ bị YouTube Content ID đánh gậy hoặc TikTok tắt tiếng.',
    '4. Hãy luôn đề xuất một câu mô tả ngắn tiếng Việt (`safeAnimePrompt`) để người dùng có thể bấm 1 chạm tạo lại cảnh tương tự bằng phong cách Anime/Hoạt hình AI 100% gốc không dính bản quyền.',
    'Trả lời hoàn toàn bằng tiếng Việt, súc tích, trung thực (không khẳng định pháp lý tuyệt đối, tập trung phòng ngừa rủi ro YT/TikTok).',
  ].join('\n');

  parts.push({ text: inspectionPrompt });

  const { response, usedModel } = await generateWithPinnedModel(ai, () => ({
    contents: { parts },
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          verdict: {
            type: Type.STRING,
            description: 'Must be exactly one of: "safe", "warning", "high".',
          },
          score: {
            type: Type.INTEGER,
            description: 'Copyright safety score from 0 (certain strike) to 100 (very safe original).',
          },
          youtubeRisk: {
            type: Type.STRING,
            description: 'One of: "Thấp", "Trung bình", "Cao".',
          },
          tiktokRisk: {
            type: Type.STRING,
            description: 'One of: "Thấp", "Trung bình", "Cao".',
          },
          summary: {
            type: Type.STRING,
            description: '1-2 sentence Vietnamese summary of the copyright check result.',
          },
          issues: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Concrete detected copyright risks or concerns in Vietnamese.',
          },
          recommendations: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Practical Vietnamese steps to stay copyright-safe on YouTube & TikTok.',
          },
          safeAnimePrompt: {
            type: Type.STRING,
            description: 'A Vietnamese prompt to generate a 100% original copyright-free anime/cartoon visual inspired by the theme without any copyrighted IP.',
          },
        },
        required: ['verdict', 'score', 'youtubeRisk', 'tiktokRisk', 'summary', 'issues', 'recommendations', 'safeAnimePrompt'],
      },
    },
  }));

  const aiResult = JSON.parse((response.text || '{}').trim());
  return mergeCopyrightVerdict(localCheck, { ...aiResult, model: usedModel });
}

export { mapGeminiError };
