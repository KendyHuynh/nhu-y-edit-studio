/**
 * Như Ý Edit Studio CLI — Scene Assets Generator
 *
 * Sinh hoặc nạp tài nguyên cho từng cảnh (hỗ trợ resume bỏ qua cảnh đã xong):
 * - Ảnh/Clip từng cảnh:
 *   1) Dùng sẵn `asset_path` nếu truyền trong kịch bản
 *   2) Nếu bật `--use-video-model` + API key -> gọi model video Gemini (`gemini-omni-1.2-flash`) kèm polling, tự fallback nếu chưa bật quyền
 *   3) Tự sinh hình nền HD PPM (100% FFmpeg đọc được trên mọi HĐH, không cần librsvg/sharp/canvas!) + lưu file `.svg` minh họa đi kèm
 * - Phụ đề SRT (`subtitles.srt`) đồng bộ chính xác mốc giây từng cảnh
 * - Âm thanh:
 *   - Nhạc nền Ambient/Chill 16-bit PCM WAV tự tổng hợp bằng toán học thuần Node.js (không cần thư viện ngoài)
 *   - Giọng đọc thuyết minh WAV từng cảnh qua Gemini TTS nếu bật `--voice gemini-tts`
 */
import fs from 'node:fs';
import path from 'node:path';
import { callGeminiJsonNode } from './story-planner.mjs';
import { executePinnedModelWithRetry, ModelOverloadPausedError } from './retry-policy.mjs';

function hexToRgb(hex, fallback = [20, 30, 50]) {
  const m = String(hex || '').trim().match(/^#?([0-9a-f]{6})$/i);
  if (!m) return fallback;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * Tạo ảnh nền nghệ thuật HD định dạng PPM (P6 binary) thuần Node.js — 100% FFmpeg hỗ trợ gốc!
 */
export function writeProceduralScenePpm(filePath, width, height, palette, sceneIdx) {
  const cTop = hexToRgb(palette?.mood_bg, [14, 22, 38]);
  const cMid = hexToRgb(palette?.primary, [30, 58, 138]);
  const cAcc = hexToRgb(palette?.accent, [249, 115, 22]);
  const cSec = hexToRgb(palette?.secondary, [56, 189, 248]);

  const header = Buffer.from(`P6\n${width} ${height}\n255\n`, 'ascii');
  const pixels = Buffer.allocUnsafe(width * height * 3);

  const sunX = width * (0.28 + ((sceneIdx * 0.17) % 0.48));
  const sunY = height * (0.30 + ((sceneIdx % 3) * 0.08));
  const sunRadius = Math.min(width, height) * 0.24;
  const horizonY = Math.floor(height * 0.64);

  let offset = 0;
  for (let y = 0; y < height; y++) {
    const ty = y / height;
    const isBelowHorizon = y >= horizonY;
    const waveOffset = Math.sin((y - horizonY) * 0.06 + sceneIdx) * 14;

    for (let x = 0; x < width; x++) {
      let r, g, b;
      if (!isBelowHorizon) {
        const k = y / horizonY;
        r = cTop[0] + (cMid[0] - cTop[0]) * k;
        g = cTop[1] + (cMid[1] - cTop[1]) * k;
        b = cTop[2] + (cMid[2] - cTop[2]) * k;

        const dx = x - sunX;
        const dy = y - sunY;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist < sunRadius * 2.2) {
          const glow = Math.pow(Math.max(0, 1 - dist / (sunRadius * 2.2)), 2.2);
          r = r + (cAcc[0] - r) * glow * 0.85;
          g = g + (cAcc[1] - g) * glow * 0.85;
          b = b + (cAcc[2] - b) * glow * 0.85;
        }
      } else {
        const k = (y - horizonY) / Math.max(1, height - horizonY);
        const shimmer = 0.5 + 0.5 * Math.sin((x + waveOffset) * 0.015 + sceneIdx * 1.3);
        r = cTop[0] * (1 - k * 0.45) + cSec[0] * shimmer * 0.16;
        g = cTop[1] * (1 - k * 0.45) + cSec[1] * shimmer * 0.16;
        b = cTop[2] * (1 - k * 0.45) + cSec[2] * shimmer * 0.16;
      }

      const vx = (x / width - 0.5) * 1.6;
      const vy = (ty - 0.5) * 1.6;
      const vig = Math.max(0.58, 1 - (vx * vx + vy * vy) * 0.25);

      pixels[offset++] = Math.max(0, Math.min(255, Math.round(r * vig)));
      pixels[offset++] = Math.max(0, Math.min(255, Math.round(g * vig)));
      pixels[offset++] = Math.max(0, Math.min(255, Math.round(b * vig)));
    }
  }

  fs.writeFileSync(filePath, Buffer.concat([header, pixels]));
}

export function generateAmbientWavFile(filePath, durationSec, sampleRate = 22050) {
  const numSamples = Math.max(sampleRate, Math.ceil((durationSec + 0.5) * sampleRate));
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);

  const chords = [
    [261.63, 329.63, 392.00],
    [220.00, 261.63, 329.63],
    [174.61, 220.00, 261.63],
    [196.00, 246.94, 293.66],
  ];
  const barSec = 3.2;

  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const barIdx = Math.floor(t / barSec) % chords.length;
    const barLocal = t % barSec;
    const chord = chords[barIdx];

    const env = Math.min(1, barLocal / 0.25) * Math.exp(-barLocal * 0.45);
    let sample = 0;
    for (const freq of chord) {
      sample += Math.sin(2 * Math.PI * freq * t) * 0.12;
      sample += Math.sin(2 * Math.PI * (freq * 0.5) * t) * 0.06;
    }
    const fadeIn = Math.min(1, t / 0.6);
    const fadeOut = Math.min(1, Math.max(0, (durationSec - t) / 1.0));
    const val = Math.max(-0.95, Math.min(0.95, sample * env * fadeIn * fadeOut));
    buf.writeInt16LE(Math.round(val * 32767), 44 + i * 2);
  }

  fs.writeFileSync(filePath, buf);
  return filePath;
}

function formatSrtTime(sec) {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const rem = ms % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(rem).padStart(3, '0')}`;
}

export function writeSrtSubtitles(filePath, scenes) {
  let cursor = 0;
  const blocks = [];
  scenes.forEach((sc, idx) => {
    const start = cursor + 0.15;
    const end = cursor + Math.max(0.8, sc.duration_sec - 0.15);
    const text = (sc.subtitle || sc.narration || sc.title || '').trim();
    if (text) {
      blocks.push(`${idx + 1}\n${formatSrtTime(start)} --> ${formatSrtTime(end)}\n${text}\n`);
    }
    cursor += sc.duration_sec;
  });
  fs.writeFileSync(filePath, blocks.join('\n'), 'utf8');
  return filePath;
}

/**
 * Gọi đúng 1 model video duy nhất (`videoModel`) với cơ chế chờ `waiting` + backoff có kiểm soát.
 * KHÔNG đổi sang model khác khi quá tải tạm thời (429 / 503 / high demand).
 */
async function tryGenerateGeminiVideoCli({ scene, aspect, videoModel, apiKey, outMp4Path, opts, tracker }) {
  return executePinnedModelWithRetry({
    model: videoModel,
    sceneId: scene.scene_id,
    maxRetries: opts.maxRetries,
    retryDelaysSec: opts.retryDelays,
    sleepFn: opts.sleepFn || null,
    onWaiting: (info) => tracker?.markWaiting(info),
    onResumed: (info) => tracker?.markResumedFromWait(info),
    fn: async () => {
      const fetchFn = opts.fetchFn || fetch;
      const lroUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(videoModel)}:predictLongRunning?key=${encodeURIComponent(apiKey)}`;
      const res = await fetchFn(lroUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instances: [{ prompt: `${scene.visual_prompt}. Aspect ${aspect}, smooth motion, no watermark.` }],
          parameters: { aspectRatio: aspect === '9:16' ? '9:16' : '16:9', durationSeconds: Math.round(scene.duration_sec) },
        }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        const err = new Error(d?.error?.message || `HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      const op = await res.json();
      if (!op.name) throw new Error('API không trả về operation name.');

      const start = Date.now();
      while (Date.now() - start < 120000) {
        const pollRes = await fetchFn(`https://generativelanguage.googleapis.com/v1beta/${op.name.replace(/^\/+/, '')}?key=${encodeURIComponent(apiKey)}`);
        const pollData = await pollRes.json().catch(() => ({}));
        if (!pollRes.ok) {
          const pErr = new Error(pollData?.error?.message || `Polling HTTP ${pollRes.status}`);
          pErr.status = pollRes.status;
          throw pErr;
        }
        if (pollData.done) {
          if (pollData.error) {
            const opErr = new Error(pollData.error.message || 'Video job failed');
            opErr.status = pollData.error.code || 503;
            throw opErr;
          }
          const sample = pollData.response?.generateVideoResponse?.generatedSamples?.[0] || pollData.response?.generatedVideos?.[0];
          const uri = sample?.video?.uri || sample?.uri;
          if (!uri) throw new Error('Không tìm thấy URI video trong kết quả.');
          const sep = uri.includes('?') ? '&' : '?';
          const dl = await fetchFn(uri.includes('key=') ? uri : `${uri}${sep}key=${encodeURIComponent(apiKey)}`);
          const arr = Buffer.from(await dl.arrayBuffer());
          fs.writeFileSync(outMp4Path, arr);
          return outMp4Path;
        }
        tracker?.log('info', `Đang polling video AI cho ${scene.scene_id} (${Math.round((Date.now() - start) / 1000)}s)...`);
        await new Promise((r) => setTimeout(r, 3000));
      }
      const tErr = new Error('Timeout chờ video AI (504).');
      tErr.status = 504;
      throw tErr;
    },
  });
}

/**
 * Tạo giọng đọc WAV trên ĐÚNG 1 model TTS cố định (`ttsModel`) với cơ chế chờ waiting + backoff.
 */
async function tryGenerateGeminiTtsWav({ sceneId, text, apiKey, voiceName, outWavPath, opts, tracker }) {
  const ttsModel = (process.env.GEMINI_TTS_MODEL || 'gemini-2.5-flash-preview-tts').trim();
  return executePinnedModelWithRetry({
    model: ttsModel,
    sceneId,
    maxRetries: opts.maxRetries,
    retryDelaysSec: opts.retryDelays,
    sleepFn: opts.sleepFn || null,
    onWaiting: (info) => tracker?.markWaiting(info),
    onResumed: (info) => tracker?.markResumedFromWait(info),
    fn: async () => {
      const fetchFn = opts.fetchFn || fetch;
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(ttsModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const res = await fetchFn(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: `Đọc tự nhiên bằng tiếng Việt: ${text}` }] }],
          generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } },
          },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err = new Error(data?.error?.message || `TTS HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      const inline = data?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData || p.inline_data);
      const audioPart = inline?.inlineData || inline?.inline_data;
      if (!audioPart?.data) return null;
      const pcm = Buffer.from(audioPart.data, 'base64');
      const header = Buffer.alloc(44);
      header.write('RIFF', 0);
      header.writeUInt32LE(36 + pcm.length, 4);
      header.write('WAVE', 8);
      header.write('fmt ', 12);
      header.writeUInt32LE(16, 16);
      header.writeUInt16LE(1, 20);
      header.writeUInt16LE(1, 22);
      header.writeUInt32LE(24000, 24);
      header.writeUInt32LE(48000, 28);
      header.writeUInt16LE(2, 32);
      header.writeUInt16LE(16, 34);
      header.write('data', 36);
      header.writeUInt32LE(pcm.length, 40);
      fs.writeFileSync(outWavPath, Buffer.concat([header, pcm]));
      return outWavPath;
    },
  });
}

/**
 * Chuẩn bị toàn bộ tài nguyên cho mọi cảnh — giữ nguyên 1 model duy nhất, bảo toàn các cảnh đã xong.
 */
export async function generateAllSceneAssets({ storyboard, jobDir, opts, tracker }) {
  const assetsDir = path.join(jobDir, 'assets');
  fs.mkdirSync(assetsDir, { recursive: true });

  const allScenes = storyboard.parts.flatMap((p) => p.scenes);
  const { width, height } = storyboard.resolution;
  const palette = storyboard.style_bible?.color_palette;
  const pinnedModel = tracker.state.pinned_model || opts.model || 'gemini-3.8-flash';

  const srtPath = path.join(jobDir, 'subtitles.srt');
  writeSrtSubtitles(srtPath, allScenes);

  let musicPath = null;
  if (opts.music && opts.music !== 'none') {
    if (opts.music === 'ambient') {
      musicPath = path.join(assetsDir, 'ambient_music.wav');
      if (!opts.resume || !fs.existsSync(musicPath)) {
        generateAmbientWavFile(musicPath, storyboard.actual_duration_sec || 30);
      }
    } else if (fs.existsSync(opts.music)) {
      musicPath = path.resolve(opts.music);
    } else {
      tracker?.log('warn', `Không tìm thấy file nhạc "${opts.music}", tự chuyển sang nhạc Ambient.`);
      musicPath = path.join(assetsDir, 'ambient_music.wav');
      generateAmbientWavFile(musicPath, storyboard.actual_duration_sec || 30);
    }
  }

  for (let i = 0; i < allScenes.length; i++) {
    const sc = allScenes[i];
    const tracked = tracker.state.scenes.find((s) => s.scene_id === sc.scene_id);

    // Khi --resume: giữ nguyên & bỏ qua mọi cảnh đã hoàn thành tài nguyên!
    if (opts.resume && tracked?.asset_path && fs.existsSync(tracked.asset_path) && tracked.status !== 'paused' && tracked.status !== 'failed') {
      sc._assetPath = tracked.asset_path;
      sc._audioPath = tracked.audio_path && fs.existsSync(tracked.audio_path) ? tracked.audio_path : null;
      tracker.updateStageProgress('scene_assets', Math.round(((i + 1) / allScenes.length) * 100), `Bỏ qua (resume) tài nguyên đã xong: ${sc.scene_id}`);
      continue;
    }

    tracker.updateScene(sc.scene_id, { status: 'in_progress', progress_pct: 15, error: null });

    let assetPath = null;
    try {
      if (sc.asset_path && fs.existsSync(sc.asset_path)) {
        assetPath = path.resolve(sc.asset_path);
      }

      if (!assetPath && opts.useVideoModel && opts.apiKey) {
        const videoOut = path.join(assetsDir, `${sc.scene_id}_ai.mp4`);
        try {
          assetPath = await tryGenerateGeminiVideoCli({
            scene: sc,
            aspect: storyboard.aspect,
            videoModel: opts.videoModel,
            apiKey: opts.apiKey,
            outMp4Path: videoOut,
            opts,
            tracker,
          });
        } catch (err) {
          // Nếu quá tải hết lượt thử -> tạm dừng (paused, canResume: true), KHÔNG đổi model & KHÔNG xóa cảnh đã xong!
          if (err instanceof ModelOverloadPausedError) throw err;
          tracker.log('warn', `Video AI cho ${sc.scene_id} không khả dụng (${err.message}) -> fallback tạo khung hình HD.`);
        }
      }

      if (!assetPath) {
        // Nếu có API key -> gọi ĐÚNG 1 model cố định (pinnedModel) để vẽ SVG minh họa (có waiting + retry!)
        if (opts.apiKey && opts.apiKey.length >= 10) {
          const { parsed } = await callGeminiJsonNode(
            opts.apiKey,
            `Create a clean SVG illustration (viewBox="0 0 ${width} ${height}") for: ${sc.visual_prompt}. Return JSON {"svgMarkup":"<svg ...>...</svg>"}`,
            'Return valid standalone SVG without scripts.',
            0.6,
            {
              pinnedModel,
              sceneId: sc.scene_id,
              maxRetries: opts.maxRetries,
              retryDelays: opts.retryDelays,
              tracker,
              fetchFn: opts.fetchFn,
              sleepFn: opts.sleepFn,
            }
          );
          if (parsed?.svgMarkup && /<svg[\s\S]*<\/svg>/i.test(parsed.svgMarkup)) {
            fs.writeFileSync(path.join(assetsDir, `${sc.scene_id}.svg`), parsed.svgMarkup, 'utf8');
          }
        }
        const ppmPath = path.join(assetsDir, `${sc.scene_id}.ppm`);
        writeProceduralScenePpm(ppmPath, width, height, palette, i + 1);
        assetPath = ppmPath;
      }

      let audioPath = null;
      if (opts.voice === 'gemini-tts' && opts.apiKey && sc.narration) {
        const wavOut = path.join(assetsDir, `${sc.scene_id}_voice.wav`);
        audioPath = await tryGenerateGeminiTtsWav({
          sceneId: sc.scene_id,
          text: sc.narration,
          apiKey: opts.apiKey,
          voiceName: opts.geminiVoice,
          outWavPath: wavOut,
          opts,
          tracker,
        });
      }

      sc._assetPath = assetPath;
      sc._audioPath = audioPath;
      tracker.updateScene(sc.scene_id, {
        status: 'in_progress',
        progress_pct: 50,
        asset_path: assetPath,
        audio_path: audioPath,
      });
      tracker.updateStageProgress(
        'scene_assets',
        Math.round(((i + 1) / allScenes.length) * 100),
        `Đã chuẩn bị tài nguyên cảnh ${i + 1}/${allScenes.length} (${sc.scene_id})`
      );
    } catch (err) {
      if (err instanceof ModelOverloadPausedError) {
        throw err;
      }
      tracker.updateScene(sc.scene_id, { status: 'failed', can_resume: true, error: err.message });
      throw err;
    }
  }

  return { srtPath, musicPath, scenes: allScenes };
}
