/**
 * Như Ý Edit Studio — Gemini Auto Video Pipeline
 *
 * 1. Lên kịch bản phân cảnh tự động từ Brief (nhân vật nhất quán, cốt truyện liền mạch,
 *    thời lượng từng cảnh, lời dẫn thuyết minh & phụ đề, chuyển động camera Ken Burns).
 * 2. Ghim ĐÚNG 1 model duy nhất cho cả job/cảnh (KHÔNG tự ý chuyển sang model khác khi quá tải).
 * 3. Khi gặp lỗi quá tải tạm thời ("This model is currently experiencing high demand", 429, 503...):
 *    - Đưa cảnh sang trạng thái `waiting` (hiển thị lý do, lần thử, thời gian chờ kế tiếp, mốc thử lại).
 *    - Tự động thử lại theo backoff có giãn cách (5s, 10s, 20s, 30s, 45s — tùy chỉnh được).
 *    - Nếu vượt quá số lần thử tối đa: chuyển sang `paused` (`canResume: true`) và giữ nguyên
 *      toàn bộ các cảnh đã hoàn thành để người dùng bấm Resume chạy tiếp ngay tại cảnh đang dở.
 */
(function () {
  'use strict';

  const VIDEO_MODEL_PRIMARY = 'gemini-omni-1.2-flash';
  const DEFAULT_PINNED_MODEL = 'gemini-3.8-flash';
  const DEFAULT_RETRY_DELAYS_SEC = [5, 10, 20, 30, 45];
  const DEFAULT_MAX_RETRIES = 5;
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

  function parseRetryDelaysSec(input) {
    if (Array.isArray(input) && input.length > 0) {
      const nums = input.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0);
      if (nums.length > 0) return nums;
    }
    if (typeof input === 'string' && input.trim()) {
      const nums = input.split(/[,\s]+/).map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0);
      if (nums.length > 0) return nums;
    }
    return [...DEFAULT_RETRY_DELAYS_SEC];
  }

  /**
   * Nhận diện lỗi quá tải tạm thời từ Google Gemini API (high demand / 429 / 503 / 502 / 504).
   */
  function isTransientOverloadError(errOrStatus, message = '') {
    const status = typeof errOrStatus === 'number'
      ? errOrStatus
      : Number(errOrStatus?.status || errOrStatus?.statusCode || 0);
    const msg = String(message || errOrStatus?.message || errOrStatus || '');

    if ([429, 500, 502, 503, 504].includes(status)) return true;
    return /high demand|currently experiencing high demand|overloaded|temporarily unavailable|service unavailable|resource_exhausted|rate limit|too many requests|quota exceeded|try again later|deadline exceeded|unavailable|failed to fetch|networkerror/i.test(msg);
  }

  /**
   * Lỗi tạm dừng có kiểm soát khi hết số lần retry trên model đang ghim — cho phép Resume ngay tại cảnh dở.
   */
  class ModelOverloadPausedError extends Error {
    constructor({ model, sceneIndex = null, attempts = 0, reason = '' }) {
      super(
        `Model "${model}" vẫn đang quá tải sau ${attempts} lần chờ thử lại` +
        `${sceneIndex ? ` tại cảnh ${sceneIndex}` : ''}. ` +
        `Các cảnh đã hoàn thành vẫn được giữ nguyên — bấm "Chạy tiếp (Resume)" để tiếp tục ngay tại cảnh đang dở. ` +
        `(${reason})`
      );
      this.name = 'ModelOverloadPausedError';
      this.code = 'MODEL_OVERLOAD_PAUSED';
      this.canResume = true;
      this.model = model;
      this.sceneIndex = sceneIndex;
      this.attempts = attempts;
      this.reason = reason;
    }
  }

  function sleepWithSignal(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('Đã hủy tác vụ.'));
        return;
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener?.('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        reject(new Error('Đã hủy tác vụ.'));
      };
      signal?.addEventListener?.('abort', onAbort, { once: true });
    });
  }

  /**
   * Thực thi 1 thao tác gọi model AI cố định duy nhất (`model`):
   * - Gặp lỗi quá tải tạm thời -> gọi `onWaiting` -> ngủ theo backoff giãn cách -> thử lại CHÍNH model đó.
   * - Khi hồi phục -> gọi `onResumed`.
   * - Hết `maxRetries` -> ném `ModelOverloadPausedError` (`canResume: true`), KHÔNG đổi model.
   */
  async function executePinnedModelWithRetry({
    model,
    sceneIndex = null,
    maxRetries = DEFAULT_MAX_RETRIES,
    retryDelaysSec = DEFAULT_RETRY_DELAYS_SEC,
    signal = null,
    onWaiting = null,
    onResumed = null,
    fn,
  }) {
    const delays = parseRetryDelaysSec(retryDelaysSec);
    const limit = Math.max(0, Number.isFinite(Number(maxRetries)) ? Math.floor(Number(maxRetries)) : DEFAULT_MAX_RETRIES);
    let attempt = 0;
    let hadWait = false;

    while (true) {
      if (signal?.aborted) throw new Error('Đã hủy tác vụ.');
      try {
        const result = await fn(attempt);
        if (hadWait) {
          onResumed?.({
            model,
            sceneIndex,
            attempts: attempt,
            resumedAt: new Date().toISOString(),
          });
        }
        return result;
      } catch (err) {
        if (signal?.aborted) throw new Error('Đã hủy tác vụ.');
        if (!isTransientOverloadError(err)) {
          throw err;
        }
        const reason = String(err?.message || err || 'Model quá tải tạm thời').slice(0, 220);
        if (attempt >= limit) {
          throw new ModelOverloadPausedError({
            model,
            sceneIndex,
            attempts: attempt,
            reason,
          });
        }

        const waitSeconds = delays[Math.min(attempt, delays.length - 1)];
        attempt += 1;
        hadWait = true;
        const nextRetryAt = new Date(Date.now() + waitSeconds * 1000).toISOString();

        onWaiting?.({
          model,
          sceneIndex,
          attempt,
          maxRetries: limit,
          waitSeconds,
          nextRetryAt,
          reason,
        });

        await sleepWithSignal(waitSeconds * 1000, signal);
      }
    }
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

  /**
   * Chốt ĐÚNG 1 model text duy nhất ngay đầu job để dùng xuyên suốt (không đổi model giữa chừng).
   */
  async function resolvePinnedTextModel(apiKey, explicitModel = '') {
    if (explicitModel && explicitModel !== 'auto') return String(explicitModel).trim();
    const preferred = getPreferredTextModel();
    if (preferred && preferred !== 'auto') return preferred;
    const live = await discoverTextModels(apiKey);
    return live[0] || DEFAULT_PINNED_MODEL;
  }

  /**
   * Gọi JSON tới ĐÚNG 1 model cố định (`pinnedModel`).
   * Khi quá tải tạm thời -> chờ & thử lại chính model đó, TUYỆT ĐỐI không đổi model.
   */
  async function callGeminiJson(apiKey, parts, {
    systemInstruction = '',
    temperature = 0.7,
    pinnedModel = '',
    sceneIndex = null,
    maxRetries = DEFAULT_MAX_RETRIES,
    retryDelaysSec = DEFAULT_RETRY_DELAYS_SEC,
    signal = null,
    onWaiting = null,
    onResumed = null,
  } = {}) {
    if (!apiKey || apiKey.length < 10) {
      throw new Error('Chưa nhập Google Gemini API Key. Hãy nhập key miễn phí ở nút ✨ AI Anime hoặc ngay trong hộp thoại này.');
    }
    const model = await resolvePinnedTextModel(apiKey, pinnedModel);

    return executePinnedModelWithRetry({
      model,
      sceneIndex,
      maxRetries,
      retryDelaysSec,
      signal,
      onWaiting,
      onResumed,
      fn: async () => {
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
          signal,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const msg = data?.error?.message || `HTTP ${res.status}`;
          const err = new Error(`Model ${model} (${res.status}): ${msg}`);
          err.status = res.status;
          throw err;
        }
        const txt = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
        return { parsed: extractJson(txt), usedModel: model };
      },
    });
  }

  /**
   * BƯỚC 1: Lên kịch bản phân cảnh tự động có liên kết cốt truyện, nhân vật & lời dẫn
   */
  async function generateCohesiveStoryboard({
    prompt,
    aspect = '16:9',
    sceneCount = 4,
    style = 'anime',
    apiKey,
    pinnedModel = '',
    maxRetries = DEFAULT_MAX_RETRIES,
    retryDelaysSec = DEFAULT_RETRY_DELAYS_SEC,
    signal = null,
    onWaiting = null,
    onResumed = null,
  }) {
    const key = apiKey || getApiKey();
    const count = Math.max(2, Math.min(6, Number(sceneCount) || 4));
    const lockedModel = await resolvePinnedTextModel(key, pinnedModel);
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

    const { parsed, usedModel } = await callGeminiJson(key, [{ text: userText }], {
      systemInstruction: sys,
      temperature: 0.72,
      pinnedModel: lockedModel,
      maxRetries,
      retryDelaysSec,
      signal,
      onWaiting,
      onResumed,
    });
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
  async function pollGeminiOperation(operationName, apiKey, onStatus, signal = null, maxWaitMs = 150000) {
    const start = Date.now();
    let attempt = 0;
    while (Date.now() - start < maxWaitMs) {
      if (signal?.aborted) throw new Error('Đã hủy tác vụ.');
      attempt++;
      const elapsedSec = Math.round((Date.now() - start) / 1000);
      onStatus?.(`Đang chờ Gemini render clip video (${elapsedSec}s)...`);

      const cleanOp = String(operationName).replace(/^\/+/, '');
      const url = `https://generativelanguage.googleapis.com/v1beta/${cleanOp}?key=${encodeURIComponent(apiKey)}`;
      const res = await fetch(url, { signal });
      const opData = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err = new Error(opData?.error?.message || `Lỗi polling HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      if (opData.done) {
        if (opData.error) {
          const err = new Error(opData.error.message || 'Tác vụ tạo video thất bại.');
          err.status = opData.error.code || 500;
          throw err;
        }
        return opData.response || opData.result || opData;
      }
      await sleepWithSignal(Math.min(4500, 2000 + attempt * 400), signal);
    }
    const err = new Error('Quá thời gian chờ render video từ API (504).');
    err.status = 504;
    throw err;
  }

  /**
   * Thử trích xuất video blob URL từ phản hồi Gemini Video (`gemini-omni-1.2-flash`).
   */
  async function extractVideoBlobUrlFromResponse(respObj, apiKey) {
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
   * BƯỚC 2A: Gọi model video Gemini (`gemini-omni-1.2-flash`) + waiting/retry giữ nguyên 1 model khi quá tải.
   */
  async function tryGenerateGeminiVideoClip({
    scene,
    aspect,
    characterSheet,
    referenceImageBase64,
    apiKey,
    maxRetries = DEFAULT_MAX_RETRIES,
    retryDelaysSec = DEFAULT_RETRY_DELAYS_SEC,
    signal = null,
    onStatus,
    onWaiting,
    onResumed,
  }) {
    const fullPrompt = [
      scene.videoPrompt,
      characterSheet ? `Consistent character & palette: ${characterSheet}` : '',
      `Aspect ratio: ${aspect}, smooth cinematic motion, high clarity, no watermark, no text overlay.`,
    ].filter(Boolean).join('. ');

    return executePinnedModelWithRetry({
      model: VIDEO_MODEL_PRIMARY,
      sceneIndex: scene.index,
      maxRetries,
      retryDelaysSec,
      signal,
      onWaiting,
      onResumed,
      fn: async () => {
        onStatus?.(`Đang gửi cảnh ${scene.index} tới model video ${VIDEO_MODEL_PRIMARY}...`);

        // Path 1: predictLongRunning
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
          signal,
        });

        if (lroRes.ok) {
          const lroData = await lroRes.json().catch(() => ({}));
          if (lroData.name) {
            const finalResp = await pollGeminiOperation(lroData.name, apiKey, onStatus, signal);
            const videoUrl = await extractVideoBlobUrlFromResponse(finalResp, apiKey);
            if (videoUrl) {
              return { kind: 'video', videoUrl, model: VIDEO_MODEL_PRIMARY };
            }
          }
        } else if (isTransientOverloadError(lroRes.status)) {
          const lroErr = await lroRes.json().catch(() => ({}));
          const err = new Error(lroErr?.error?.message || `HTTP ${lroRes.status} (${VIDEO_MODEL_PRIMARY})`);
          err.status = lroRes.status;
          throw err;
        }

        // Path 2: generateContent directly on gemini-omni-1.2-flash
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
          signal,
        });
        if (gcRes.ok) {
          const gcData = await gcRes.json().catch(() => ({}));
          const videoUrl = await extractVideoBlobUrlFromResponse(gcData, apiKey);
          if (videoUrl) {
            return { kind: 'video', videoUrl, model: VIDEO_MODEL_PRIMARY };
          }
        }

        const errData = await gcRes.json().catch(() => ({}));
        const err = new Error(errData?.error?.message || `API key hiện chưa bật quyền model video ${VIDEO_MODEL_PRIMARY}`);
        err.status = gcRes.status;
        throw err;
      },
    });
  }

  /**
   * BƯỚC 2B: Sinh ảnh minh họa sắc nét gốc (SVG -> PNG HD) trên ĐÚNG model text đang ghim.
   */
  async function generateSceneFallbackImage({
    scene,
    aspect,
    characterSheet,
    visualStyle,
    apiKey,
    pinnedModel = '',
    maxRetries = DEFAULT_MAX_RETRIES,
    retryDelaysSec = DEFAULT_RETRY_DELAYS_SEC,
    signal = null,
    onStatus,
    onWaiting,
    onResumed,
  }) {
    const dims = ASPECT_DIMS[aspect] || ASPECT_DIMS['16:9'];
    const modelLabel = pinnedModel || getPreferredTextModel();
    onStatus?.(`Đang vẽ minh họa HD gốc cho cảnh ${scene.index} (model: ${modelLabel})...`);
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

    const { parsed, usedModel } = await callGeminiJson(apiKey, [{ text: promptText }], {
      systemInstruction: sys,
      temperature: 0.72,
      pinnedModel,
      sceneIndex: scene.index,
      maxRetries,
      retryDelaysSec,
      signal,
      onWaiting,
      onResumed,
    });
    const cleanSvg = sanitizeSvg(parsed.svgMarkup, dims.w, dims.h);
    if (!cleanSvg) throw new Error('Không tạo được khung hình minh họa cho cảnh ' + scene.index);
    const pngDataUrl = await rasterizeSvgToPng(cleanSvg, dims.w, dims.h);
    return { kind: 'image', imageUrl: pngDataUrl, model: usedModel, width: dims.w, height: dims.h };
  }

  /**
   * Sinh media cho 1 cảnh:
   * - Nếu model đang gọi gặp quá tải tạm thời -> chờ & thử lại chính model đó (hoặc ném `ModelOverloadPausedError` để tạm dừng & Resume).
   * - TUYỆT ĐỐI không chuyển sang model khác khi quá tải tạm thời.
   * - Chỉ chuyển sang Ảnh AI + Ken Burns khi API key không có quyền gọi endpoint video (403/404).
   */
  async function generateSceneMedia({
    scene,
    aspect,
    characterSheet,
    visualStyle,
    referenceImageBase64,
    useVideoModel = true,
    apiKey,
    pinnedModel = '',
    maxRetries = DEFAULT_MAX_RETRIES,
    retryDelaysSec = DEFAULT_RETRY_DELAYS_SEC,
    signal = null,
    onStatus,
    onWaiting,
    onResumed,
  }) {
    const key = apiKey || getApiKey();
    if (useVideoModel) {
      try {
        return await tryGenerateGeminiVideoClip({
          scene,
          aspect,
          characterSheet,
          referenceImageBase64,
          apiKey: key,
          maxRetries,
          retryDelaysSec,
          signal,
          onStatus,
          onWaiting,
          onResumed,
        });
      } catch (videoErr) {
        // Nếu bị tạm dừng do quá tải model (hoặc người dùng hủy) -> GIỮ NGUYÊN model, KHÔNG đổi sang model khác!
        if (videoErr instanceof ModelOverloadPausedError || videoErr?.code === 'MODEL_OVERLOAD_PAUSED' || signal?.aborted) {
          throw videoErr;
        }
        onStatus?.(`API key chưa mở quyền model video (${VIDEO_MODEL_PRIMARY}) → Dùng Ảnh AI HD (model ghim: ${pinnedModel || DEFAULT_PINNED_MODEL}) + Ken Burns...`);
        const imgRes = await generateSceneFallbackImage({
          scene,
          aspect,
          characterSheet,
          visualStyle,
          apiKey: key,
          pinnedModel,
          maxRetries,
          retryDelaysSec,
          signal,
          onStatus,
          onWaiting,
          onResumed,
        });
        return { ...imgRes, fallbackReason: videoErr.message };
      }
    }
    return generateSceneFallbackImage({
      scene,
      aspect,
      characterSheet,
      visualStyle,
      apiKey: key,
      pinnedModel,
      maxRetries,
      retryDelaysSec,
      signal,
      onStatus,
      onWaiting,
      onResumed,
    });
  }

  window.nhuYGeminiVideoPipeline = {
    VIDEO_MODEL_PRIMARY,
    DEFAULT_PINNED_MODEL,
    DEFAULT_RETRY_DELAYS_SEC,
    DEFAULT_MAX_RETRIES,
    ASPECT_DIMS,
    ModelOverloadPausedError,
    isTransientOverloadError,
    executePinnedModelWithRetry,
    resolvePinnedTextModel,
    getApiKey,
    generateCohesiveStoryboard,
    generateSceneMedia,
  };
})();
