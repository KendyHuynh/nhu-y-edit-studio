/**
 * Pure copyright pre-check rules, prompt IP guard, and strict SVG sanitizer
 * for Như Ý Edit Studio (YouTube & TikTok copyright safety).
 */

export const ASPECT_DIMENSIONS = {
  '16:9': { w: 1280, h: 720, label: '16:9 Ngang (YouTube)' },
  '9:16': { w: 720, h: 1280, label: '9:16 Dọc (TikTok / Reels / Shorts)' },
  '1:1': { w: 1080, h: 1080, label: '1:1 Vuông (Facebook)' },
  '4:5': { w: 1080, h: 1350, label: '4:5 Đứng (Instagram)' },
};

export const ALLOWED_STYLES = ['anime', 'cartoon2d', 'lofi', 'manga'];

export function getAspectDimensions(aspect) {
  return ASPECT_DIMENSIONS[aspect] || ASPECT_DIMENSIONS['16:9'];
}

const COPYRIGHTED_IP_PATTERNS = [
  { re: /\b(doraemon|nobita|shizuka)\b/i, label: 'Doraemon (bản quyền Fujiko Pro / TV Asahi)' },
  { re: /\b(naruto|sasuke|boruto|akatsuki)\b/i, label: 'Naruto (bản quyền Pierrot / Shueisha)' },
  { re: /\b(one\s*piece|luffy|zoro|nami)\b/i, label: 'One Piece (bản quyền Toei / Shueisha)' },
  { re: /\b(dragon\s*ball|goku|vegeta)\b/i, label: 'Dragon Ball (bản quyền Bird Studio / Toei)' },
  { re: /\b(pokemon|pokémon|pikachu)\b/i, label: 'Pokémon (bản quyền Nintendo / The Pokémon Company)' },
  { re: /\b(conan|detective\s*conan)\b/i, label: 'Thám tử lừng danh Conan (bản quyền Gosho Aoyama)' },
  { re: /\b(demon\s*slayer|kimetsu|tanjiro|nezuko)\b/i, label: 'Kimetsu no Yaiba (bản quyền Ufotable / Shueisha)' },
  { re: /\b(jujutsu\s*kaisen|gojo|sukuna)\b/i, label: 'Jujutsu Kaisen (bản quyền MAPPA / Shueisha)' },
  { re: /\b(attack\s*on\s*titan|shingeki|eren)\b/i, label: 'Attack on Titan (bản quyền Kodansha)' },
  { re: /\b(totoro|spirited\s*away|ghibli|chihiro|howl)\b/i, label: 'Studio Ghibli (bản quyền Studio Ghibli)' },
  { re: /\b(disney|mickey|elsa|frozen|pixar|toy\s*story|minion|despicable\s*me)\b/i, label: 'Disney / Pixar / Illumination' },
  { re: /\b(marvel|avengers|spider[-\s]*man|iron\s*man|batman|superman|dc\s*comics)\b/i, label: 'Marvel / DC Comics' },
  { re: /\b(peppa\s*pig|cocomelon|shin\s*chan|crayon\s*shin|hello\s*kitty|kuromi|sanrio|tom\s*and\s*jerry|spongebob)\b/i, label: 'Nhân vật hoạt hình thương mại có bản quyền' },
];

const WATERMARK_REUPLOAD_PATTERNS = [
  { re: /\b(tiktok|douyin|snaptik|ssstik|tikmate|musically)\b/i, label: 'Dấu hiệu tải lại từ TikTok/Douyin (dễ bị dính watermark & bản quyền)' },
  { re: /\b(getty|shutterstock|istock|alamy|depositphotos|123rf|dreamstime|adobe[\s_-]*stock)\b/i, label: 'Tài nguyên stock có bản quyền / watermark trả phí' },
  { re: /\b(vtv|htv|vtc|thvl|netflix|hbo|disney\+|hulu|crunchyroll|bilibili)\b/i, label: 'Nguồn truyền hình / nền tảng phim bản quyền' },
  { re: /\b(reup|vietsub|thuyet[\s_-]*minh|full[\s_-]*hd[\s_-]*movie|tap[\s_-]*\d+|ep[\s_-]*\d+)\b/i, label: 'Dấu hiệu clip phim/video re-up' },
];

const COMMERCIAL_AUDIO_PATTERNS = [
  { re: /\b(official[\s_-]*(mv|audio|video|lyric)|vevo|records|entertainment|sony\s*music|universal\s*music|warner\s*music)\b/i, label: 'Nhạc phát hành thương mại (rất dễ dính YouTube Content ID)' },
  { re: /\b(remix|vinahouse|mashup|nightcore|sped[\s_-]*up|slowed|cover|karaoke)\b/i, label: 'Bản phối/remix/cover thường vẫn thuộc bản quyền tác giả & hãng thu âm' },
  { re: /\b(son\s*tung|sơn\s*tùng|blackpink|bts|taylor\s*swift|ed\s*sheeran|billie\s*eilish|alan\s*walker|charlie\s*puth|justin\s*bieber|j97|jack|hieuthuhai|đen\s*vâu|den\s*vau|mỹ\s*tâm|my\s*tam|hoàng\s*thùy\s*linh)\b/i, label: 'Tên ca sĩ/nghệ sĩ thương mại (nguy cơ cao bị tắt tiếng hoặc đánh gậy)' },
];

const SAFE_AUDIO_HINTS = /\b(royalty[\s_-]*free|no[\s_-]*copyright|cc0|creative[\s_-]*commons|public[\s_-]*domain|free[\s_-]*bgm|original[\s_-]*voice|thu[\s_-]*am|giong[\s_-]*doc|voiceover)\b/i;

function normalizeForTokenMatch(str) {
  return String(str || '').replace(/[_\-.]+/g, ' ').trim();
}

/**
 * Inspects a user prompt for copyrighted franchises before generating anime/cartoon art.
 */
export function sanitizeUserPromptForCopyright(prompt) {
  const raw = String(prompt || '').trim();
  const normalized = normalizeForTokenMatch(raw);
  const matchedIps = [];
  for (const item of COPYRIGHTED_IP_PATTERNS) {
    if (item.re.test(normalized)) {
      matchedIps.push(item.label);
    }
  }
  return {
    originalPrompt: raw,
    hasCopyrightedIpMention: matchedIps.length > 0,
    matchedIps,
    safetyDirective: matchedIps.length > 0
      ? 'CRITICAL COPYRIGHT RULE: The user mentioned existing copyrighted franchises. DO NOT depict any copyrighted characters, exact costumes, logos, or trademarks. Create a 100% original inspired anime/cartoon character (OC) with distinct hair, outfit, and setting so it is completely copyright-safe for YouTube and TikTok.'
      : 'CRITICAL COPYRIGHT RULE: Create 100% original anime/cartoon characters and scenery with zero copyrighted logos, zero brand marks, zero watermarks, and zero recognizable franchise characters.',
  };
}

/**
 * Runs deterministic local copyright pre-check on filename, media type, and source.
 */
export function runLocalCopyrightPrecheck({
  filename = '',
  mediaType = 'image',
  mimeType = '',
  durationSec = 0,
  source = 'upload',
} = {}) {
  const safeName = normalizeForTokenMatch(filename);

  if (source === 'ai-anime-original' || source === 'builtin-synth' || source === 'studio-slide' || source === 'studio-demo') {
    return {
      verdict: 'safe',
      score: 98,
      youtubeRisk: 'Thấp',
      tiktokRisk: 'Thấp',
      issues: [],
      recommendations: [
        source === 'ai-anime-original'
          ? 'Ảnh Anime/Hoạt hình AI tự sáng tác 100% gốc — an toàn đăng YouTube & TikTok.'
          : 'Tài nguyên gốc do Như Ý Edit Studio tự tổng hợp — không dính bản quyền bên thứ ba.',
      ],
      needsAiScan: false,
      sourceLabel: source === 'ai-anime-original' ? 'AI Anime Gốc' : 'Tài nguyên Studio gốc',
    };
  }

  const issues = [];
  const recommendations = [];
  let riskScore = 88;

  for (const p of COPYRIGHTED_IP_PATTERNS) {
    if (p.re.test(safeName)) {
      issues.push(`Tên file nhắc tới IP có bản quyền: ${p.label}`);
      riskScore = Math.min(riskScore, 22);
    }
  }

  for (const p of WATERMARK_REUPLOAD_PATTERNS) {
    if (p.re.test(safeName)) {
      issues.push(p.label);
      riskScore = Math.min(riskScore, 30);
    }
  }

  if (mediaType === 'audio' || mediaType === 'video') {
    for (const p of COMMERCIAL_AUDIO_PATTERNS) {
      if (p.re.test(safeName)) {
        issues.push(p.label);
        riskScore = Math.min(riskScore, 20);
      }
    }
  }

  if (mediaType === 'audio') {
    if (SAFE_AUDIO_HINTS.test(safeName) && issues.length === 0) {
      recommendations.push('Tên file có dấu hiệu miễn phí bản quyền/giọng đọc gốc — vẫn nên kiểm tra giấy phép CC0/YouTube Audio Library.');
    } else if (issues.length === 0) {
      riskScore = Math.min(riskScore, 68);
      issues.push('File âm thanh tải ngoài chưa rõ giấy phép phát hành (YouTube Content ID & TikTok quét nhạc rất gắt).');
      recommendations.push('Chỉ dùng nhạc tự sáng tác, giọng đọc gốc, YouTube Audio Library, hoặc dùng thư viện nhạc tổng hợp sẵn trong Studio.');
    }
  }

  if (mediaType === 'video' && durationSec > 180 && issues.length === 0) {
    riskScore = Math.min(riskScore, 72);
    recommendations.push('Video dài hơn 3 phút: hãy kiểm tra kỹ nhạc nền trong video gốc (có thể tắt Tiếng gốc và dùng nhạc Studio).');
  }

  if (issues.length > 0 && mediaType !== 'audio') {
    recommendations.push('Khuyên dùng nút "Tạo ảnh Anime/Hoạt hình AI thay thế" để tránh bị đánh gậy bản quyền trên YouTube & TikTok.');
  }

  let verdict = 'safe';
  if (riskScore < 45) verdict = 'high';
  else if (riskScore < 78) verdict = 'warning';

  return {
    verdict,
    score: riskScore,
    youtubeRisk: verdict === 'high' ? 'Cao' : (verdict === 'warning' ? 'Trung bình' : 'Thấp'),
    tiktokRisk: verdict === 'high' ? 'Cao' : (verdict === 'warning' ? 'Trung bình' : 'Thấp'),
    issues,
    recommendations,
    needsAiScan: true,
    mimeType: String(mimeType || ''),
    sourceLabel: 'Tải từ máy người dùng',
  };
}

const VERDICT_RANK = { safe: 0, warning: 1, high: 2 };

/**
 * Merges deterministic local precheck with Gemini multimodal AI copyright analysis.
 * Keeps the stricter verdict when a clear local copyright marker is present.
 */
export function mergeCopyrightVerdict(localCheck, aiResult) {
  const local = localCheck || { verdict: 'warning', score: 70, issues: [], recommendations: [] };
  if (!aiResult) {
    return {
      ...local,
      aiVerified: false,
      summary: local.verdict === 'high'
        ? 'Phát hiện dấu hiệu bản quyền rủi ro cao từ thông tin file.'
        : (local.verdict === 'warning' ? 'Cần lưu ý kiểm tra nguồn bản quyền trước khi đăng YouTube/TikTok.' : 'Chưa phát hiện dấu hiệu vi phạm cơ bản.'),
      safeAnimePrompt: '',
    };
  }

  const aiVerdict = ['safe', 'warning', 'high'].includes(aiResult.verdict) ? aiResult.verdict : 'warning';
  const finalVerdict = VERDICT_RANK[local.verdict] >= VERDICT_RANK[aiVerdict] ? local.verdict : aiVerdict;
  const aiScore = Number.isFinite(Number(aiResult.score)) ? Math.max(0, Math.min(100, Math.round(Number(aiResult.score)))) : local.score;
  const finalScore = Math.min(local.score, aiScore);

  const issues = Array.from(new Set([...(local.issues || []), ...(Array.isArray(aiResult.issues) ? aiResult.issues : [])])).filter(Boolean);
  const recommendations = Array.from(new Set([...(Array.isArray(aiResult.recommendations) ? aiResult.recommendations : []), ...(local.recommendations || [])])).filter(Boolean);

  return {
    verdict: finalVerdict,
    score: finalScore,
    youtubeRisk: finalVerdict === 'high' ? 'Cao' : (aiResult.youtubeRisk || local.youtubeRisk || 'Trung bình'),
    tiktokRisk: finalVerdict === 'high' ? 'Cao' : (aiResult.tiktokRisk || local.tiktokRisk || 'Trung bình'),
    summary: String(aiResult.summary || '').trim() || (
      finalVerdict === 'safe'
        ? 'Tài nguyên đạt mức an toàn bản quyền cơ bản cho YouTube & TikTok.'
        : finalVerdict === 'warning'
          ? 'Có yếu tố cần lưu ý về bản quyền trước khi đăng công khai.'
          : 'Nguy cơ cao bị đánh bản quyền / tắt tiếng trên YouTube & TikTok.'
    ),
    issues,
    recommendations,
    safeAnimePrompt: String(aiResult.safeAnimePrompt || '').trim(),
    aiVerified: true,
    model: aiResult.model || 'gemini-4-hydrogen',
  };
}

/**
 * Strictly sanitizes SVG markup produced by AI so it contains zero executable scripts,
 * event handlers, foreignObjects, or external network references.
 */
export function sanitizeSvgMarkup(rawMarkup, width = 1280, height = 720) {
  if (typeof rawMarkup !== 'string') return null;
  const match = rawMarkup.match(/<svg\b[\s\S]*?<\/svg>/i);
  if (!match) return null;

  let svg = match[0];

  // Remove dangerous elements completely (including content)
  svg = svg.replace(/<(script|foreignObject|iframe|object|embed|audio|video|style|link|meta)\b[\s\S]*?<\/\1>/gi, '');
  svg = svg.replace(/<(script|foreignObject|iframe|object|embed|link|meta)\b[^>]*\/?>/gi, '');

  // Strip inline event handlers (onload=, onclick=, onerror=, etc.)
  svg = svg.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');

  // Strip javascript:, vbscript:, data:text/html, and external http(s)/protocol-relative href/xlink:href/src
  svg = svg.replace(/\s+(?:xlink:)?(?:href|src)\s*=\s*(?:"\s*(?:javascript:|vbscript:|data:|https?:|\/\/)[^"]*"|'\s*(?:javascript:|vbscript:|data:|https?:|\/\/)[^']*')/gi, '');
  svg = svg.replace(/url\(\s*(?:"|')?\s*(?:https?:|\/\/|javascript:|data:)[^)]*\)/gi, 'none');

  // Ensure root <svg> has safe xmlns, viewBox, width, height
  const openTagMatch = svg.match(/^<svg\b([^>]*)>/i);
  if (!openTagMatch) return null;
  let attrs = openTagMatch[1];

  if (!/\bxmlns\s*=/.test(attrs)) {
    attrs += ' xmlns="http://www.w3.org/2000/svg"';
  }
  if (!/\bviewBox\s*=/.test(attrs)) {
    attrs += ` viewBox="0 0 ${width} ${height}"`;
  }
  if (!/\bwidth\s*=/.test(attrs)) {
    attrs += ` width="${width}"`;
  }
  if (!/\bheight\s*=/.test(attrs)) {
    attrs += ` height="${height}"`;
  }

  svg = svg.replace(/^<svg\b[^>]*>/i, `<svg${attrs}>`);
  return svg;
}
