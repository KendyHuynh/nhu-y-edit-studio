/**
 * Như Ý Edit Studio CLI — Auto Multi-Part Story Planner & Scene Expander
 *
 * Từ 1 câu --idea duy nhất:
 * - Tự động xây dựng `style_bible` (phong cách, bảng màu, ánh sáng) + hồ sơ nhân vật & bối cảnh cố định.
 * - Tự động chia thành nhiều phần (`part_1`, `part_2`, ...) và phân rã từng phần thành nhiều cảnh (`p1_s1`, `p1_s2`, `p2_s1`...).
 * - Áp dụng giới hạn an toàn (`maxParts`, `maxScenesPerPart`, `maxTotalScenes`).
 * - Hỗ trợ gọi Google Gemini API (tự dò model sống qua /v1beta/models) hoặc tự tạo kịch bản ngoại tuyến thông minh khi không có API key.
 * - Hỗ trợ nạp trực tiếp file kịch bản JSON có sẵn (`--script`).
 */
import fs from 'node:fs';
import { ASPECT_PRESETS, SAFETY_DEFAULTS } from './config.mjs';
import { writeJsonAtomic } from './tracker.mjs';

const STYLE_PALETTES = {
  anime:     { primary: '#1e3a8a', secondary: '#38bdf8', accent: '#f97316', mood_bg: '#0f172a', lighting: 'ánh sáng cel-shading tương phản rõ, viền sáng ấm' },
  lofi:      { primary: '#3b241c', secondary: '#d97706', accent: '#fbbf24', mood_bg: '#1c1411', lighting: 'ánh đèn hoàng hôn ấm áp, bóng đổ dịu nhẹ' },
  cartoon2d: { primary: '#0f766e', secondary: '#2dd4bf', accent: '#f43f5e', mood_bg: '#0b2226', lighting: 'ánh sáng ban ngày tươi sáng, mảng màu phẳng sạch' },
  manga:     { primary: '#18181b', secondary: '#ef4444', accent: '#facc15', mood_bg: '#09090b', lighting: 'ánh sáng kịch tính cao, đường nét đậm sắc nét' },
  cinematic: { primary: '#111827', secondary: '#2563eb', accent: '#fa520f', mood_bg: '#0b0e14', lighting: 'ánh sáng điện ảnh keynote mềm, chiều sâu rõ ràng' },
};

const CAMERA_MOTIONS = ['zoom-in', 'pan-right', 'zoom-out', 'pan-left'];
const TRANSITIONS = ['fade', 'slideleft', 'fade', 'wipeleft'];

function extractJson(text) {
  const cleaned = String(text || '').trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try { return JSON.parse(cleaned); } catch {
    const s = cleaned.indexOf('{');
    const e = cleaned.lastIndexOf('}');
    if (s !== -1 && e > s) return JSON.parse(cleaned.slice(s, e + 1));
    throw new Error('Không phân tích được JSON từ Gemini Story Planner.');
  }
}

export async function discoverLiveGeminiModels(apiKey) {
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}&pageSize=100`);
    if (!res.ok) return [];
    const data = await res.json();
    const excluded = /(embedding|aqa|tts|live|native-audio|imagen|veo|robotics|computer-use|deep-research)/i;
    const list = (data.models || [])
      .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map((m) => String(m.name || '').replace(/^models\//, ''))
      .filter((name) => /^gemini-/i.test(name) && !excluded.test(name));

    list.sort((a, b) => {
      const va = parseFloat((a.match(/gemini-(\d+(?:\.\d+)?)/) || [, '1'])[1]);
      const vb = parseFloat((b.match(/gemini-(\d+(?:\.\d+)?)/) || [, '1'])[1]);
      const sa = va * 100 + (a.includes('flash') ? 35 : 10) + (a.includes('preview') ? 0 : 12);
      const sb = vb * 100 + (b.includes('flash') ? 35 : 10) + (b.includes('preview') ? 0 : 12);
      return sb - sa;
    });
    return list;
  } catch {
    return [];
  }
}

export async function callGeminiJsonNode(apiKey, promptText, systemInstruction = '', temperature = 0.7) {
  const live = await discoverLiveGeminiModels(apiKey);
  const queue = Array.from(new Set([...live, 'gemini-3.8-flash', 'gemini-3.0-flash', 'gemini-2.5-flash']));
  const tried = new Set();
  let lastErr = null;

  for (let i = 0; i < queue.length && tried.size < 6; i++) {
    const model = queue[i];
    if (!model || tried.has(model)) continue;
    tried.add(model);

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const body = {
      contents: [{ role: 'user', parts: [{ text: promptText }] }],
      generationConfig: { temperature, responseMimeType: 'application/json' },
    };
    if (systemInstruction) body.systemInstruction = { parts: [{ text: systemInstruction }] };

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data?.error?.message || `HTTP ${res.status}`;
      const sug = msg.match(/use\s+models\/([a-z0-9._-]+)/i);
      if (sug && sug[1] && !tried.has(sug[1])) queue.splice(i + 1, 0, sug[1]);
      if (res.status === 404 || /NOT_FOUND|not found|no longer available|deprecated/i.test(msg)) {
        lastErr = new Error(msg);
        continue;
      }
      throw new Error(`Gemini API lỗi (${res.status}): ${msg}`);
    }
    const txt = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
    return { parsed: extractJson(txt), model };
  }
  throw lastErr || new Error('Không tìm thấy model Gemini khả dụng.');
}

/**
 * Chuẩn hóa & áp dụng giới hạn an toàn cho storyboard (từ Gemini, offline, hoặc --script JSON).
 */
export function normalizeAndClampStoryboard(raw, opts) {
  const palette = STYLE_PALETTES[opts.style] || STYLE_PALETTES.anime;
  const maxParts = opts.maxParts || SAFETY_DEFAULTS.maxParts;
  const maxScenesPerPart = opts.maxScenesPerPart || SAFETY_DEFAULTS.maxScenesPerPart;
  const maxTotalScenes = opts.maxTotalScenes || SAFETY_DEFAULTS.maxTotalScenes;
  const dims = ASPECT_PRESETS[opts.aspect] || ASPECT_PRESETS['16:9'];

  // Hỗ trợ cả định dạng phẳng `scenes: []` lẫn định dạng đa phần `parts: [{ scenes: [] }]`
  let rawParts = Array.isArray(raw.parts) && raw.parts.length > 0
    ? raw.parts
    : [{ part_id: 'part_1', title: raw.title || 'Phần 1', goal: 'Nội dung chính', scenes: raw.scenes || [] }];

  const clampedWarnings = [];
  if (rawParts.length > maxParts) {
    clampedWarnings.push(`Đã giới hạn số phần từ ${rawParts.length} xuống ${maxParts} (--max-parts).`);
    rawParts = rawParts.slice(0, maxParts);
  }

  let totalScenesCount = 0;
  const parts = [];

  for (let pIdx = 0; pIdx < rawParts.length; pIdx++) {
    const rp = rawParts[pIdx];
    const partId = `part_${pIdx + 1}`;
    let rpScenes = Array.isArray(rp.scenes) ? rp.scenes : [];
    if (rpScenes.length > maxScenesPerPart) {
      clampedWarnings.push(`Phần ${partId} vượt ${maxScenesPerPart} cảnh, đã tự rút gọn (--max-scenes-per-part).`);
      rpScenes = rpScenes.slice(0, maxScenesPerPart);
    }

    const cleanScenes = [];
    for (let sIdx = 0; sIdx < rpScenes.length; sIdx++) {
      if (totalScenesCount >= maxTotalScenes) {
        clampedWarnings.push(`Đã chạm trần tổng ${maxTotalScenes} cảnh (--max-total-scenes).`);
        break;
      }
      const rs = rpScenes[sIdx];
      const sceneId = rs.scene_id && /^p\d+_s\d+$/.test(rs.scene_id)
        ? rs.scene_id
        : `p${pIdx + 1}_s${sIdx + 1}`;
      const dur = Math.max(
        SAFETY_DEFAULTS.minSceneDurationSec,
        Math.min(SAFETY_DEFAULTS.maxSceneDurationSec, Number(rs.duration_sec || rs.durationSec || 4.5))
      );

      cleanScenes.push({
        scene_id: sceneId,
        part_id: partId,
        global_index: totalScenesCount + 1,
        title: String(rs.title || `Cảnh ${totalScenesCount + 1}`).slice(0, 72),
        duration_sec: Number(dur.toFixed(1)),
        narration: String(rs.narration || rs.subtitle || rs.caption || '').trim(),
        subtitle: String(rs.subtitle || rs.caption || rs.narration || '').slice(0, 88).trim(),
        visual_prompt: String(rs.visual_prompt || rs.videoPrompt || `${opts.style} scene: ${rs.title || opts.idea}`).trim(),
        camera_motion: CAMERA_MOTIONS.includes(rs.camera_motion)
          ? rs.camera_motion
          : CAMERA_MOTIONS[totalScenesCount % CAMERA_MOTIONS.length],
        transition_to_next: TRANSITIONS.includes(rs.transition_to_next)
          ? rs.transition_to_next
          : TRANSITIONS[totalScenesCount % TRANSITIONS.length],
        asset_path: rs.asset_path || null,
      });
      totalScenesCount++;
    }

    if (cleanScenes.length > 0) {
      parts.push({
        part_id: partId,
        title: String(rp.title || `Phần ${pIdx + 1}`).slice(0, 80),
        goal: String(rp.goal || '').slice(0, 160),
        scenes: cleanScenes,
      });
    }
  }

  return {
    job_id: opts.jobId,
    title: String(raw.title || opts.idea || 'Video Như Ý Studio').slice(0, 80),
    idea: opts.idea || raw.idea || '',
    aspect: opts.aspect,
    resolution: { width: dims.w, height: dims.h },
    style: opts.style,
    target_duration_sec: opts.targetDuration,
    actual_duration_sec: Number(parts.flatMap((p) => p.scenes).reduce((a, s) => a + s.duration_sec, 0).toFixed(1)),
    planner_model: raw.planner_model || 'offline-planner',
    warnings: clampedWarnings,
    style_bible: {
      visual_style: raw.style_bible?.visual_style || `${opts.style} minh họa sắc nét, bố cục gọn gàng, sạch bản quyền`,
      color_palette: raw.style_bible?.color_palette || {
        primary: palette.primary,
        secondary: palette.secondary,
        accent: palette.accent,
        mood_bg: palette.mood_bg,
      },
      lighting: raw.style_bible?.lighting || palette.lighting,
      pacing: raw.style_bible?.pacing || (opts.aspect === '9:16' ? 'nhanh gọn 3.5-4.5s/cảnh' : 'êm mượt 4.5-6s/cảnh'),
      forbidden_tropes: raw.style_bible?.forbidden_tropes || ['watermark', 'logo bản quyền', 'chữ tràn mép'],
    },
    characters: Array.isArray(raw.characters) && raw.characters.length > 0
      ? raw.characters
      : [{
          id: 'char_main',
          name: 'Nhân vật chính (OC gốc)',
          appearance: 'Tạo hình nguyên bản 100%, biểu cảm thân thiện, đường nét sắc sảo',
          outfit: 'Trang phục gọn gàng đồng nhất bảng màu style_bible',
        }],
    locations: Array.isArray(raw.locations) && raw.locations.length > 0
      ? raw.locations
      : [{ id: 'loc_main', name: 'Bối cảnh chính', description: 'Không gian sạch, chiều sâu rõ ràng, ánh sáng đồng nhất' }],
    parts,
  };
}

/**
 * Bộ lập dàn ý đa phần ngoại tuyến thông minh (chạy ngay không cần API key hoặc làm fallback).
 */
function buildOfflineMultiPartPlan(opts) {
  const targetParts = opts.parts > 0
    ? Math.min(opts.parts, opts.maxParts)
    : Math.max(2, Math.min(opts.maxParts, Math.round(opts.targetDuration / 12)));

  const scenesPerPart = Math.max(
    2,
    Math.min(opts.maxScenesPerPart, Math.round(opts.targetDuration / (targetParts * 4.5)))
  );
  const perSceneDur = Math.max(
    3,
    Math.min(8, Number((opts.targetDuration / (targetParts * scenesPerPart)).toFixed(1)))
  );

  const partBlueprints = [
    { title: 'Phần 1: Mở đầu & Gây chú ý (Hook)', goal: 'Đặt vấn đề và giữ chân người xem trong 5 giây đầu' },
    { title: 'Phần 2: Diễn biến & Khám phá', goal: 'Triển khai nội dung chính với hình ảnh trực quan sinh động' },
    { title: 'Phần 3: Cao trào & Điểm nhấn', goal: 'Đưa ra giá trị cốt lõi hoặc khoảnh khắc đáng nhớ nhất' },
    { title: 'Phần 4: Kết thúc & Kêu gọi hành động', goal: 'Tổng kết thông điệp rõ ràng và lời chào ấn tượng' },
    { title: 'Phần 5: Góc nhìn mở rộng', goal: 'Bổ sung chi tiết thực tế truyền cảm hứng' },
    { title: 'Phần 6: Thông điệp đọng lại', goal: 'Khép lại câu chuyện trọn vẹn' },
  ];

  const cleanIdea = (opts.idea || 'Hành trình sáng tạo video chuyên nghiệp').trim();
  const shortTitle = cleanIdea.length > 48 ? cleanIdea.slice(0, 48) + '...' : cleanIdea;

  const parts = [];
  for (let p = 0; p < targetParts; p++) {
    const bp = partBlueprints[p] || { title: `Phần ${p + 1}: Triển khai nội dung`, goal: 'Mở rộng câu chuyện liền mạch' };
    const scenes = [];
    for (let s = 0; s < scenesPerPart; s++) {
      const globalNum = p * scenesPerPart + s + 1;
      const sceneTitle = s === 0
        ? `${bp.title.split(':')[1]?.trim() || bp.title}`
        : `Chi tiết ${globalNum}: ${shortTitle.slice(0, 26)}`;
      const narration = p === 0 && s === 0
        ? `Chào mừng bạn đến với hành trình: ${shortTitle}.`
        : (p === targetParts - 1 && s === scenesPerPart - 1
          ? `Cảm ơn bạn đã theo dõi! Hãy lưu lại và áp dụng ngay hôm nay.`
          : `${bp.goal} — phân đoạn ${s + 1} của ${shortTitle}.`);

      scenes.push({
        scene_id: `p${p + 1}_s${s + 1}`,
        title: sceneTitle,
        duration_sec: perSceneDur,
        narration,
        subtitle: narration.slice(0, 68),
        visual_prompt: `${opts.style} illustration for "${cleanIdea}", ${bp.title}, shot ${s + 1}, cohesive lighting, original character, no text, no watermark`,
        camera_motion: CAMERA_MOTIONS[(globalNum - 1) % CAMERA_MOTIONS.length],
        transition_to_next: TRANSITIONS[(globalNum - 1) % TRANSITIONS.length],
      });
    }
    parts.push({ part_id: `part_${p + 1}`, title: bp.title, goal: bp.goal, scenes });
  }

  return {
    title: shortTitle,
    idea: cleanIdea,
    planner_model: 'offline-deterministic-planner',
    parts,
  };
}

/**
 * Tạo hoặc nạp Storyboard đa phần và lưu ra `storyboard.json`.
 */
export async function generateOrLoadStoryboard(opts, storyboardPath, tracker) {
  // 1. Nếu người dùng truyền file --script JSON có sẵn
  if (opts.script) {
    if (!fs.existsSync(opts.script)) {
      throw new Error(`Không tìm thấy file kịch bản tại: ${opts.script}`);
    }
    const loaded = JSON.parse(fs.readFileSync(opts.script, 'utf8'));
    const normalized = normalizeAndClampStoryboard(loaded, opts);
    writeJsonAtomic(storyboardPath, normalized);
    tracker?.log('info', `Đã nạp kịch bản từ ${opts.script} (${normalized.parts.length} phần, ${normalized.parts.flatMap((p) => p.scenes).length} cảnh)`);
    return normalized;
  }

  // 2. Nếu có Gemini API Key -> Gọi Gemini lập dàn ý đa phần + style_bible + nhân vật + phân rã cảnh
  if (opts.apiKey && opts.apiKey.length >= 10) {
    const requestedParts = opts.parts > 0
      ? Math.min(opts.parts, opts.maxParts)
      : Math.max(2, Math.min(opts.maxParts, Math.round(opts.targetDuration / 12)));

    const sys = [
      'You are a senior Vietnamese video director & storyboard architect.',
      'Given a single idea, automatically break it down into multiple cohesive parts (part_1, part_2, ...) and expand each part into concrete scenes (p1_s1, p1_s2, p2_s1...).',
      'Always define a consistent style_bible, fixed original character sheet, and fixed locations so visuals stay cohesive across all parts.',
      'NEVER copy copyrighted IP/characters. Return strict JSON.',
    ].join('\n');

    const prompt = `Ý tưởng video: "${opts.idea}"
Yêu cầu:
- Tỉ lệ khung hình: ${opts.aspect}
- Phong cách hình ảnh: ${opts.style}
- Tổng thời lượng mục tiêu: ~${opts.targetDuration} giây
- Số phần: ${requestedParts} phần (tối đa ${opts.maxParts} phần, tối đa ${opts.maxScenesPerPart} cảnh/phần, tổng tối đa ${opts.maxTotalScenes} cảnh)

Trả về ĐÚNG JSON:
{
  "title": "Tiêu đề video tiếng Việt ngắn gọn",
  "style_bible": {
    "visual_style": "Mô tả phong cách hình ảnh xuyên suốt",
    "color_palette": { "primary": "#1e3a8a", "secondary": "#38bdf8", "accent": "#f97316", "mood_bg": "#0f172a" },
    "lighting": "Mô tả ánh sáng đồng nhất",
    "pacing": "Nhịp dựng tổng thể"
  },
  "characters": [
    { "id": "char_1", "name": "Tên nhân vật gốc", "appearance": "Ngoại hình cố định", "outfit": "Trang phục cố định" }
  ],
  "locations": [
    { "id": "loc_1", "name": "Tên bối cảnh", "description": "Mô tả không gian cố định" }
  ],
  "parts": [
    {
      "part_id": "part_1",
      "title": "Phần 1: ...",
      "goal": "Mục tiêu nội dung của phần này",
      "scenes": [
        {
          "scene_id": "p1_s1",
          "title": "Tên cảnh ngắn",
          "duration_sec": 4.5,
          "narration": "Lời dẫn tiếng Việt tự nhiên (10-20 từ)",
          "subtitle": "Phụ đề ngắn hiển thị cuối màn hình (<= 65 ký tự)",
          "visual_prompt": "Detailed English visual prompt keeping consistent character, outfit, lighting, no text, no watermark",
          "camera_motion": "zoom-in | zoom-out | pan-left | pan-right",
          "transition_to_next": "fade | slideleft | wipeleft"
        }
      ]
    }
  ]
}`;

    try {
      tracker?.log('info', 'Đang gọi Google Gemini API để lập dàn ý đa phần & phân rã cảnh...');
      const { parsed, model } = await callGeminiJsonNode(opts.apiKey, prompt, sys, 0.72);
      const normalized = normalizeAndClampStoryboard({ ...parsed, planner_model: model }, opts);
      writeJsonAtomic(storyboardPath, normalized);
      return normalized;
    } catch (err) {
      tracker?.log('warn', `Không gọi được Gemini Story Planner (${err.message}) -> Chuyển sang bộ lập dàn ý offline.`);
    }
  }

  // 3. Fallback ngoại tuyến deterministic
  const offlineRaw = buildOfflineMultiPartPlan(opts);
  const normalized = normalizeAndClampStoryboard(offlineRaw, opts);
  writeJsonAtomic(storyboardPath, normalized);
  return normalized;
}
