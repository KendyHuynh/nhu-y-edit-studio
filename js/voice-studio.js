/**
 * Như Ý Edit Studio — Voice Studio & Downloadable Offline Voice Model Manager
 *
 * Hỗ trợ 3 nguồn giọng đọc thuyết minh tiếng Việt:
 * 1. Google Gemini AI Voice (TTS gốc qua Gemini API -> tạo AudioBuffer thật, ghi thẳng vào file video xuất)
 * 2. Model Voice Offline tải về trình duyệt (`Xenova/mms-tts-vie` — VITS tiếng Việt ONNX qua Transformers.js,
 *    lưu cache trình duyệt dùng lại offline & tạo AudioBuffer thật ghi thẳng vào file video xuất)
 * 3. Giọng trình duyệt Web Speech API (vi-VN) miễn phí tức thì để nghe thử
 */
(function () {
  'use strict';

  const LS_VOICE_ENGINE = 'nhuy_voice_engine_v1';
  const LS_GEMINI_VOICE = 'nhuy_gemini_voice_name_v1';
  const LS_OFFLINE_MODEL_READY = 'nhuy_offline_voice_ready_v1';

  const OFFLINE_MODEL_ID = 'Xenova/mms-tts-vie';

  const GEMINI_VOICES = [
    { id: 'Aoede',  label: 'Aoede — Nữ dịu dàng, truyền cảm (Khuyên dùng)' },
    { id: 'Kore',   label: 'Kore — Nữ rõ ràng, tự nhiên' },
    { id: 'Leda',   label: 'Leda — Nữ trẻ trung, năng động' },
    { id: 'Puck',   label: 'Puck — Nam thân thiện, kể chuyện' },
    { id: 'Charon', label: 'Charon — Nam trầm ấm, chuyên nghiệp' },
    { id: 'Fenrir', label: 'Fenrir — Nam mạnh mẽ, nổi bật' },
  ];

  let offlineSynthesizer = null;
  let offlineDownloading = false;

  function getVoiceSettings() {
    try {
      return {
        engine: localStorage.getItem(LS_VOICE_ENGINE) || 'gemini-tts', // 'gemini-tts' | 'offline-mms' | 'webspeech' | 'none'
        geminiVoice: localStorage.getItem(LS_GEMINI_VOICE) || 'Aoede',
        offlineReady: localStorage.getItem(LS_OFFLINE_MODEL_READY) === 'true',
      };
    } catch {
      return { engine: 'gemini-tts', geminiVoice: 'Aoede', offlineReady: false };
    }
  }

  function saveVoiceSettings({ engine, geminiVoice }) {
    try {
      if (engine) localStorage.setItem(LS_VOICE_ENGINE, engine);
      if (geminiVoice) localStorage.setItem(LS_GEMINI_VOICE, geminiVoice);
    } catch {}
  }

  /**
   * Convert base64 raw 16-bit signed PCM (24kHz mono from Gemini TTS) into an AudioBuffer.
   */
  function pcm16Base64ToAudioBuffer(audioCtx, base64Data, sampleRate = 24000) {
    const bin = atob(base64Data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);

    const sampleCount = Math.floor(bytes.byteLength / 2);
    const view = new DataView(bytes.buffer);
    const audioBuf = audioCtx.createBuffer(1, Math.max(1, sampleCount), sampleRate);
    const channel = audioBuf.getChannelData(0);
    for (let i = 0; i < sampleCount; i++) {
      channel[i] = view.getInt16(i * 2, true) / 32768;
    }
    return audioBuf;
  }

  /**
   * Convert Float32 waveform array (from offline VITS/MMS-TTS model) into an AudioBuffer.
   */
  function float32ToAudioBuffer(audioCtx, float32Array, sampleRate = 16000) {
    const audioBuf = audioCtx.createBuffer(1, Math.max(1, float32Array.length), sampleRate);
    audioBuf.copyToChannel(float32Array, 0);
    return audioBuf;
  }

  /**
   * 1. Tải model giọng đọc tiếng Việt Offline (Xenova/mms-tts-vie ONNX) về Cache trình duyệt.
   */
  async function downloadOfflineVoiceModel(onProgress) {
    if (offlineSynthesizer) {
      onProgress?.({ status: 'ready', pct: 100, text: `Model ${OFFLINE_MODEL_ID} đã sẵn sàng trong bộ nhớ!` });
      return offlineSynthesizer;
    }
    if (offlineDownloading) {
      throw new Error('Model giọng đọc đang được tải xuống, vui lòng đợi hoàn tất.');
    }

    offlineDownloading = true;
    try {
      onProgress?.({ status: 'loading', pct: 5, text: 'Đang nạp thư viện AI Voice (Transformers.js)...' });
      const transformers = await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.4.0/+esm');
      if (transformers.env) {
        transformers.env.allowLocalModels = false;
        transformers.env.useBrowserCache = true;
      }

      onProgress?.({ status: 'downloading', pct: 12, text: `Đang tải model giọng tiếng Việt (${OFFLINE_MODEL_ID}) về trình duyệt...` });
      const fileProgress = new Map();

      offlineSynthesizer = await transformers.pipeline('text-to-speech', OFFLINE_MODEL_ID, {
        dtype: 'q8',
        progress_callback: (ev) => {
          if (!ev) return;
          if (ev.file && typeof ev.progress === 'number') {
            fileProgress.set(ev.file, ev.progress);
            let sum = 0;
            fileProgress.forEach((v) => { sum += v; });
            const avgPct = Math.min(98, Math.max(12, Math.round(sum / Math.max(1, fileProgress.size))));
            onProgress?.({
              status: 'downloading',
              pct: avgPct,
              text: `Đang tải ${ev.file} (${Math.round(ev.progress)}%)...`,
            });
          } else if (ev.status === 'ready') {
            onProgress?.({ status: 'ready', pct: 100, text: 'Đã tải & lưu cache model giọng tiếng Việt thành công!' });
          }
        },
      });

      try { localStorage.setItem(LS_OFFLINE_MODEL_READY, 'true'); } catch {}
      onProgress?.({ status: 'ready', pct: 100, text: `✓ Đã tải xong model ${OFFLINE_MODEL_ID} (lưu sẵn trong trình duyệt)!` });
      return offlineSynthesizer;
    } catch (err) {
      offlineSynthesizer = null;
      throw new Error(`Không thể tải model voice offline (${err.message || err}). Bạn vẫn có thể dùng Gemini AI Voice hoặc Giọng trình duyệt.`);
    } finally {
      offlineDownloading = false;
    }
  }

  async function clearOfflineVoiceCache() {
    offlineSynthesizer = null;
    try { localStorage.removeItem(LS_OFFLINE_MODEL_READY); } catch {}
    if ('caches' in window) {
      try {
        const keys = await caches.keys();
        for (const k of keys) {
          if (/transformers|huggingface|mms-tts/i.test(k)) {
            await caches.delete(k);
          }
        }
      } catch {}
    }
  }

  /**
   * 2. Tạo giọng đọc tiếng Việt bằng Google Gemini Native TTS API (trả về AudioBuffer thật).
   */
  async function synthesizeWithGeminiTTS(audioCtx, text, { apiKey, voiceName = 'Aoede' }) {
    if (!apiKey || apiKey.length < 10) {
      throw new Error('Cần Google Gemini API Key để dùng Gemini AI Voice.');
    }
    const ttsCandidates = [
      'gemini-2.5-flash-preview-tts',
      'gemini-2.5-pro-preview-tts',
      'gemini-3.0-flash-tts',
    ];
    let lastErr = null;

    for (const model of ttsCandidates) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const payload = {
        contents: [{
          role: 'user',
          parts: [{ text: `Đọc tự nhiên, rõ ràng bằng tiếng Việt câu thuyết minh video sau (chỉ đọc đúng nội dung, không thêm lời bình): ${text}` }],
        }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName },
            },
          },
        },
      };

      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data?.error?.message || `HTTP ${res.status}`;
        if (res.status === 404 || /NOT_FOUND|not found|no longer available|not supported/i.test(msg)) {
          lastErr = new Error(msg);
          continue;
        }
        throw new Error('Lỗi Gemini TTS: ' + msg);
      }

      const inline = data?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData || p.inline_data);
      const audioPart = inline?.inlineData || inline?.inline_data;
      if (!audioPart || !audioPart.data) {
        lastErr = new Error('Gemini TTS không trả về dữ liệu âm thanh.');
        continue;
      }

      const mime = String(audioPart.mimeType || audioPart.mime_type || 'audio/L16;rate=24000');
      if (/audio\/(L16|pcm)/i.test(mime)) {
        const rateMatch = mime.match(/rate=(\d+)/i);
        const rate = rateMatch ? Number(rateMatch[1]) : 24000;
        return { buffer: pcm16Base64ToAudioBuffer(audioCtx, audioPart.data, rate), model };
      }
      // Encoded WAV / MP3 / OGG
      const bin = atob(audioPart.data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const decoded = await audioCtx.decodeAudioData(bytes.buffer);
      return { buffer: decoded, model };
    }

    throw lastErr || new Error('API Key chưa hỗ trợ model Gemini TTS trực tiếp.');
  }

  /**
   * 3. Tạo giọng đọc tiếng Việt bằng Model Offline đã tải (Xenova/mms-tts-vie).
   */
  async function synthesizeWithOfflineModel(audioCtx, text, onProgress) {
    const synth = await downloadOfflineVoiceModel(onProgress);
    const cleanText = String(text || '').trim();
    if (!cleanText) return null;
    const output = await synth(cleanText);
    if (!output || !output.audio) {
      throw new Error('Model voice offline không sinh được sóng âm.');
    }
    const sampleRate = output.sampling_rate || 16000;
    return {
      buffer: float32ToAudioBuffer(audioCtx, output.audio, sampleRate),
      model: OFFLINE_MODEL_ID,
    };
  }

  /**
   * Unified Voice Synthesizer: tự động chọn engine người dùng yêu cầu và fallback mượt nếu cần.
   */
  async function synthesizeVoiceBuffer(audioCtx, text, { engine, apiKey, geminiVoice, onProgress } = {}) {
    const clean = String(text || '').trim();
    if (!clean || engine === 'none' || engine === 'webspeech') return null;

    if (engine === 'offline-mms') {
      return synthesizeWithOfflineModel(audioCtx, clean, onProgress);
    }

    if (engine === 'gemini-tts') {
      try {
        return await synthesizeWithGeminiTTS(audioCtx, clean, { apiKey, voiceName: geminiVoice || 'Aoede' });
      } catch (err) {
        // Nếu đã tải sẵn model offline trong trình duyệt, tự fallback sang offline model!
        if (offlineSynthesizer) {
          onProgress?.({ status: 'fallback', text: 'Chuyển sang model voice offline đã tải...' });
          return synthesizeWithOfflineModel(audioCtx, clean, onProgress);
        }
        throw err;
      }
    }
    return null;
  }

  /**
   * Nghe thử giọng đọc ngay lập tức.
   */
  async function previewVoiceSample(text, { engine, apiKey, geminiVoice, onProgress } = {}) {
    const sample = (text || 'Xin chào, đây là giọng thuyết minh tự động của Như Ý Edit Studio.').trim();
    if (engine === 'none') return { ok: true, mode: 'none' };

    if (engine === 'webspeech') {
      if (!('speechSynthesis' in window)) throw new Error('Trình duyệt không hỗ trợ Web Speech API.');
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(sample);
      u.lang = 'vi-VN';
      u.rate = 1.0;
      window.speechSynthesis.speak(u);
      return { ok: true, mode: 'webspeech' };
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtx();
    if (ctx.state === 'suspended') await ctx.resume();
    const res = await synthesizeVoiceBuffer(ctx, sample, { engine, apiKey, geminiVoice, onProgress });
    if (!res?.buffer) {
      await ctx.close();
      return { ok: false };
    }
    const src = ctx.createBufferSource();
    src.buffer = res.buffer;
    src.connect(ctx.destination);
    src.onended = () => { ctx.close().catch(() => {}); };
    src.start(0);
    return { ok: true, mode: engine, model: res.model, duration: res.buffer.duration };
  }

  function speakWebSpeechFallback(text) {
    if (!text || !('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'vi-VN';
      u.rate = 1.02;
      window.speechSynthesis.speak(u);
    } catch {}
  }

  window.nhuYVoiceStudio = {
    GEMINI_VOICES,
    OFFLINE_MODEL_ID,
    getVoiceSettings,
    saveVoiceSettings,
    isOfflineLoadedInMemory: () => Boolean(offlineSynthesizer),
    downloadOfflineVoiceModel,
    clearOfflineVoiceCache,
    synthesizeVoiceBuffer,
    previewVoiceSample,
    speakWebSpeechFallback,
  };
})();
