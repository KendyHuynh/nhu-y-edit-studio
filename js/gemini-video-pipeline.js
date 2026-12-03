/**
 * Như Ý Edit Studio — Gemini Auto Video Pipeline
 *
 * 1. Lên kịch bản phân cảnh tự động từ Brief (nhân vật nhất quán, cốt truyện liền mạch,
 *    thời lượng từng cảnh, lời dẫn thuyết minh & phụ đề, chuyển động camera Ken Burns).
 * 2. Sinh video clip cho từng cảnh qua model video Gemini (`gemini-omni-1.2-flash` + polling
 *    tác vụ dài hạn) với cơ chế tự động fallback mượt sang Ảnh minh họa AI + Ken Burns Canvas
 *    nếu API key chưa có quyền gọi model video hoặc chạm giới hạn quota.
 */
(function () {
  'use strict';

  const VIDEO_MODEL_PRIMARY = 'gemini-omni-1.2-flash';
  const LS_GEMINI_KEY = 'nhuy_gemini_api_key_v1';
  const LS_GEMINI_MODEL = 'nhuy_gemini_model_v1';

  const ASPECT_DIMS = {
    '16:9': { w: 1280, h: 720 },
    '9:16': { w: 720, h: 1280 },
    '1:1':  { w: 720, h: 720 },
    '4:5':  { w: 720, h: 900 },
  };

  function getApiKey() {
    try { return (localStorage.getItem(LS_GEMINI_KEY) || '').trim(); } catch { return ''; }
  }

  function getPreferredTextModel() {
    try { return (localStorage.getItem(LS_GEMINI_MODEL) || 'auto').trim(); } catch { return 'auto'; }
  }

  function extractJson(text) {
    const cleaned = String(text || '').trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    try { return JSON.parse(cleaned); } catch {
      const s = cleaned.indexOf('{');
      const e = cleaned.lastIndexOf('}');
      if (s !== -1 && e > s) return JSON.parse(cleaned.slice(s, e + 1));
      throw new Error('Không đọc được JSON kịch bản từ Gemini.');
    }
  }

  function sanitizeSvg(rawSvg, w, h) {
    if (typeof rawSvg !== 'string') return '';
    const m = rawSvg.match(/<svg[\s\S]*?<\/svg>/i);
    if (!m) return '';
    let svg = m[0]
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
      .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
      .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/(?:xlink:)?href\s*=\s*(?:"(?:https?:|javascript:|data:)[^"]*"|'(?:https?:|javascript:|data:)[^']*')/gi, '');
    if (!/\bxmlns=/.test(svg)) svg = svg.replace(/<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
    if (!/\bviewBox=/.test(svg)) svg = svg.replace(/<svg/i, `<svg viewBox="0 0 ${w} ${h}"`);
    return svg;
  }

  function rasterizeSvgToPng(svgMarkup, w, h) {
    return new Promise((resolve, reject) => {
      const blob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        try {
          const c = document.createElement('canvas');
          c.width = w; c.height = h;
          const ctx = c.getContext('2d');
          ctx.fillStyle = '#0b0e14';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          const png = c.toDataURL('image/png');
          URL.revokeObjectURL(url);
          resolve(png);
        } catch (err) {
          URL.revokeObjectURL(url);
          reject(err);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('Lỗi chuyển SVG sang PNG.'));
      };
      img.src = url;
    });
  }

  async function discoverTextModels(apiKey) {
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}&pageSize=100`);
      if (!res.ok) return [];
      const data = await res.json();
      const excluded = /(embedding|aqa|tts|live|native-audio|imagen|veo|robotics|computer-use|deep-research)/i;
      const models = (data.models || [])
        .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
        .map((m) => String(m.name || '').replace(/^models\//, ''))
        .filter((name) => /^gemini-/i.test(name) && !excluded.test(name));
      models.sort((a, b) => {
        const va = parseFloat((a.match(/gemini-(\d+(?:\.\d+)?)/) || [, '1'])[1]);
        const vb = parseFloat((b.match(/gemini-(\d+(?:\.\d+)?)/) || [, '1'])[1]);
        const sa = va * 100 + (a.includes('flash') ? 30 : 10) + (a.includes('preview') ? 0 : 10);
        const sb = vb * 100 + (b.includes('flash') ? 30 : 10) + (b.includes('preview') ? 0 : 10);
        return sb - sa;
      });
      return models;
    } catch {
      return [];
    }
  }

  async function callGeminiJson(apiKey, parts, { systemInstruction = '', temperature = 0.7 } = {}) {
    if (!apiKey || apiKey.length < 10) {
      throw new Error('Chưa nhập Google Gemini API Key. Hãy nhập key miễn phí ở nút ✨ AI Anime hoặc ngay trong hộp thoại này.');
    }
    const preferred = getPreferredTextModel();
    const live = await discoverTextModels(apiKey);
    const queue = [];
    if (preferred && preferred !== 'auto') queue.push(preferred);
    live.forEach((m) => { if (!queue.includes(m)) queue.push(m); });
    ['gemini-3.8-flash', 'gemini-3.0-flash', 'gemini-2.5-flash'].forEach((m) => {
      if (!queue.includes(m)) queue.push(m);
    });

    const tried = new Set();
    let lastErr = null;
    for (let i = 0; i < queue.length && tried.size < 6; i++) {
      const model = queue[i];
      if (!model || tried.has(model)) continue;
      tried.add(model);

      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const body = {
        contents: [{ role: 'user', parts }],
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
        throw new Error(msg);
      }
      const txt = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
      return { parsed: extractJson(txt), usedModel: model };
    }
    throw lastErr || new Error('Không tìm thấy model Gemini khả dụng.');
  }

  /**
   * BƯỚC 1: Lên kịch bản phân cảnh tự động có liên kết cốt truyện, nhân vật & lời dẫn
   */
  async function generateCohesiveStoryboard({ prompt, aspect = '16:9', sceneCount = 4, style = 'anime', apiKey }) {
    const key = apiKey || getApiKey();
    const count = Math.max(2, Math.min(6, Number(sceneCount) || 4));
    const sys = [
      'You are an award-winning Vietnamese video director and storyboard artist for "Như Ý Edit Studio".',
      'Turn the user idea into a cohesive multi-scene video storyboard with consistent original character design, visual style continuity, clear storytelling arc (Hook -> Development -> Climax -> Outro CTA), natural Vietnamese voiceover narration, concise on-screen subtitles (<= 60 chars), and detailed English visual prompt for AI video/image generation.',
      'NEVER copy copyrighted characters/logos; always invent 100% original characters.',
      'Return valid JSON matching the exact schema requested.',
    ].join('\n');

    const userText = `Ý tưởng video của người dùng: "${prompt}"
Tỉ lệ khung hình: ${aspect}
Phong cách hình ảnh: ${style}
Số cảnh cần chia: ${count} cảnh.

Trả về ĐÚNG JSON:
{
  "title": "Tên video ngắn gọn tiếng Việt",
  "characterSheet": "Mô tả nhất quán nhân vật chính & màu sắc xuyên suốt để mọi cảnh đồng nhất",
  "visualStyle": "Mô tả phong cách hình ảnh đồng nhất",
  "musicMood": "chill | upbeat | cinematic | piano",
  "scenes": [
    {
      "index": 1,
      "title": "Tên cảnh ngắn tiếng Việt (3-6 từ)",
      "durationSec": 4.5,
      "cameraMotion": "zoom-in | zoom-out | pan-left | pan-right",
      "narration": "Lời thuyết minh tiếng Việt tự nhiên cho cảnh này (10-22 từ)",
      "caption": "Phụ đề ngắn hiển thị cuối màn hình (tối đa 58 ký tự)",
      "videoPrompt": "Detailed visual prompt in English describing consistent character, lighting, action, atmosphere for AI video/illustration generation (no text, no watermark)"
    }
  ]
}`;

    const { parsed, usedModel } = await callGeminiJson(key, [{ text: userText }], { systemInstruction: sys, temperature: 0.72 });
    const scenes = (Array.isArray(parsed.scenes) ? parsed.scenes : []).slice(0, count).map((s, idx) => ({
      index: idx + 1,
      title: String(s.title || `Cảnh ${idx + 1}`).slice(0, 60),
      durationSec: Math.max(3, Math.min(8, Number(s.durationSec) || 4.5)),
      cameraMotion: ['zoom-in', 'zoom-out', 'pan-left', 'pan-right'].includes(s.cameraMotion)
        ? s.cameraMotion
        : (['zoom-in', 'pan-right', 'zoom-out', 'pan-left'][idx % 4]),
      narration: String(s.narration || s.caption || '').trim(),
      caption: String(s.caption || s.narration || '').slice(0, 80).trim(),
      videoPrompt: String(s.videoPrompt || `${parsed.visualStyle || style}, ${s.title}`).trim(),
    }));

    if (!scenes.length) throw new Error('Gemini chưa tạo được danh sách cảnh. Hãy thử mô tả chi tiết hơn.');
    return {
      title: String(parsed.title || prompt.slice(0, 40)),
      characterSheet: String(parsed.characterSheet || ''),
      visualStyle: String(parsed.visualStyle || style),
      musicMood: String(parsed.musicMood || 'chill'),
      textModel: usedModel,
      scenes,
    };
  }

  /**
   * Poll một tác vụ long-running operation trên Google Gemini API (dùng cho model sinh video).
   */
  async function pollGeminiOperation(operationName, apiKey, onStatus, maxWaitMs = 150000) {
    const start = Date.now();
    let attempt = 0;
    while (Date.now() - start < maxWaitMs) {
      attempt++;
      const elapsedSec = Math.round((Date.now() - start) / 1000);
      onStatus?.(`Đang chờ Gemini render clip video (${elapsedSec}s)...`);

      const cleanOp = String(operationName).replace(/^\/+/, '');
      const url = `https://generativelanguage.googleapis.com/v1beta/${cleanOp}?key=${encodeURIComponent(apiKey)}`;
      const res = await fetch(url);
      const opData = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(opData?.error?.message || `Lỗi polling HTTP ${res.status}`);
      }
      if (opData.done) {
        if (opData.error) throw new Error(opData.error.message || 'Tác vụ tạo video thất bại.');
        return opData.response || opData.result || opData;
      }
      await new Promise((r) => setTimeout(r, Math.min(4500, 2000 + attempt * 400)));
    }
    throw new Error('Quá thời gian chờ render video từ API.');
  }

  /**
   * Thử trích xuất video blob URL từ phản hồi Gemini Video (`gemini-omni-1.2-flash` / Veo).
   */
  async function extractVideoBlobUrlFromResponse(respObj, apiKey) {
    // 1. Check inline video bytes (base64 mp4/webm)
    const parts = respObj?.candidates?.[0]?.content?.parts || [];
    for (const p of parts) {
      const inline = p.inlineData || p.inline_data;
      if (inline && inline.data && /^video\//i.test(inline.mimeType || inline.mime_type || '')) {
        const bin = atob(inline.data);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return URL.createObjectURL(new Blob([bytes], { type: inline.mimeType || inline.mime_type }));
      }
    }

    // 2. Check generatedVideos / predictLongRunning URI
    const sample = respObj?.generateVideoResponse?.generatedSamples?.[0]
      || respObj?.generatedVideos?.[0]
      || respObj?.videos?.[0];
    const videoUri = sample?.video?.uri || sample?.uri || sample?.videoUri;
    if (videoUri) {
      const sep = videoUri.includes('?') ? '&' : '?';
      const fetchUrl = videoUri.includes('key=') ? videoUri : `${videoUri}${sep}key=${encodeURIComponent(apiKey)}`;
      const vRes = await fetch(fetchUrl);
      if (!vRes.ok) throw new Error(`Không tải được clip video từ URI (HTTP ${vRes.status})`);
      const blob = await vRes.blob();
      return URL.createObjectURL(blob);
    }

    // 3. Check bytesBase64Encoded inside predictions
    const b64 = respObj?.predictions?.[0]?.bytesBase64Encoded || sample?.video?.bytesBase64Encoded;
    if (b64) {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }));
    }

    return null;
  }

  /**
   * BƯỚC 2A: Gọi model video Gemini (`gemini-omni-1.2-flash`) + polling tác vụ dài hạn.
   */
  async function tryGenerateGeminiVideoClip({ scene, aspect, characterSheet, referenceImageBase64, apiKey, onStatus }) {
    const fullPrompt = [
      scene.videoPrompt,
      characterSheet ? `Consistent character & palette: ${characterSheet}` : '',
      `Aspect ratio: ${aspect}, smooth cinematic motion, high clarity, no watermark, no text overlay.`,
    ].filter(Boolean).join('. ');

    onStatus?.(`Đang gửi cảnh ${scene.index} tới model video ${VIDEO_MODEL_PRIMARY}...`);

    // Path 1: predictLongRunning (standard Gemini/Veo async video generation endpoint)
    const lroUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(VIDEO_MODEL_PRIMARY)}:predictLongRunning?key=${encodeURIComponent(apiKey)}`;
    const instance = { prompt: fullPrompt };
    if (referenceImageBase64) {
      instance.image = { bytesBase64Encoded: referenceImageBase64, mimeType: 'image/png' };
    }

    const lroRes = await fetch(lroUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        instances: [instance],
        parameters: {
          aspectRatio: aspect === '9:16' ? '9:16' : '16:9',
          durationSeconds: Math.round(scene.durationSec || 5),
        },
      }),
    });

    if (lroRes.ok) {
      const lroData = await lroRes.json().catch(() => ({}));
      if (lroData.name) {
        const finalResp = await pollGeminiOperation(lroData.name, apiKey, onStatus);
        const videoUrl = await extractVideoBlobUrlFromResponse(finalResp, apiKey);
        if (videoUrl) {
          return { kind: 'video', videoUrl, model: VIDEO_MODEL_PRIMARY };
        }
      }
    }

    // Path 2: generateContent directly on gemini-omni-1.2-flash (multimodal video output if supported)
    const gcUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(VIDEO_MODEL_PRIMARY)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const parts = [{ text: fullPrompt }];
    if (referenceImageBase64) {
      parts.push({ inline_data: { mime_type: 'image/png', data: referenceImageBase64 } });
    }
    const gcRes = await fetch(gcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
      }),
    });
    if (gcRes.ok) {
      const gcData = await gcRes.json().catch(() => ({}));
      const videoUrl = await extractVideoBlobUrlFromResponse(gcData, apiKey);
      if (videoUrl) {
        return { kind: 'video', videoUrl, model: VIDEO_MODEL_PRIMARY };
      }
    }

    const errData = await gcRes.json().catch(() => ({}));
    throw new Error(errData?.error?.message || `API key hiện chưa bật quyền model video ${VIDEO_MODEL_PRIMARY}`);
  }

  /**
   * BƯỚC 2B (Auto-Fallback): Sinh ảnh minh họa sắc nét gốc (SVG -> PNG HD) cho cảnh để dựng Ken Burns trên Canvas.
   */
  async function generateSceneFallbackImage({ scene, aspect, characterSheet, visualStyle, apiKey, onStatus }) {
    const dims = ASPECT_DIMS[aspect] || ASPECT_DIMS['16:9'];
    onStatus?.(`Đang vẽ minh họa HD gốc cho cảnh ${scene.index}...`);
    const sys = [
      'You are an expert vector anime/editorial scene illustrator.',
      `Create a rich, layered standalone SVG artwork with exact viewBox="0 0 ${dims.w} ${dims.h}" width="${dims.w}" height="${dims.h}".`,
      'Use multi-stop gradients, scenic sky/interior, well-proportioned original subject/character, warm atmospheric lighting, and NO <script>, NO <foreignObject>, NO text labels, NO watermark.',
      'Return JSON: {"svgMarkup": "<svg ...>...</svg>"}',
    ].join('\n');

    const promptText = `Scene ${scene.index}: ${scene.title}
Visual details: ${scene.videoPrompt}
Character consistency: ${characterSheet || 'original expressive character'}
Art style: ${visualStyle || 'modern cel-shaded anime illustration'}
Aspect: ${aspect} (${dims.w}x${dims.h}).`;

    const { parsed, usedModel } = await callGeminiJson(apiKey, [{ text: promptText }], { systemInstruction: sys, temperature: 0.72 });
    const cleanSvg = sanitizeSvg(parsed.svgMarkup, dims.w, dims.h);
    if (!cleanSvg) throw new Error('Không tạo được khung hình minh họa cho cảnh ' + scene.index);
    const pngDataUrl = await rasterizeSvgToPng(cleanSvg, dims.w, dims.h);
    return { kind: 'image', imageUrl: pngDataUrl, model: usedModel, width: dims.w, height: dims.h };
  }

  /**
   * Sinh media cho 1 cảnh: ưu tiên Video AI (nếu bật useVideoModel) và tự động fallback sang Ảnh AI + Ken Burns.
   */
  async function generateSceneMedia({ scene, aspect, characterSheet, visualStyle, referenceImageBase64, useVideoModel = true, apiKey, onStatus }) {
    const key = apiKey || getApiKey();
    if (useVideoModel) {
      try {
        return await tryGenerateGeminiVideoClip({
          scene, aspect, characterSheet, referenceImageBase64, apiKey: key, onStatus,
        });
      } catch (videoErr) {
        onStatus?.(`Model video (${VIDEO_MODEL_PRIMARY}) chưa khả dụng (${String(videoErr.message || '').slice(0, 70)}) → Tự chuyển sang Ảnh AI + Ken Burns...`);
        const imgRes = await generateSceneFallbackImage({
          scene, aspect, characterSheet, visualStyle, apiKey: key, onStatus,
        });
        return { ...imgRes, fallbackReason: videoErr.message };
      }
    }
    return generateSceneFallbackImage({
      scene, aspect, characterSheet, visualStyle, apiKey: key, onStatus,
    });
  }

  window.nhuYGeminiVideoPipeline = {
    VIDEO_MODEL_PRIMARY,
    ASPECT_DIMS,
    getApiKey,
    generateCohesiveStoryboard,
    generateSceneMedia,
  };
})();
