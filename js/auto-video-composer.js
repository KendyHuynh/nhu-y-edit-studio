/**
 * Như Ý Edit Studio — 1-Click Auto Video Composer (HTML5 Canvas + Web Audio + MediaRecorder)
 *
 * - Dựng hình 30fps đúng tỉ lệ khung hình (16:9 1280x720, 9:16 720x1280, 1:1 720x720, 4:5 720x900)
 * - Hỗ trợ kết hợp cả Video clip thật (từ Gemini Video AI / upload) và Ảnh tĩnh (hiệu ứng Ken Burns zoom + pan mượt)
 * - Hiệu ứng chuyển cảnh Cross-fade mượt (0.65s) giữa các cảnh
 * - Tự động vẽ phụ đề bán trong suốt ở cuối khung hình, tự xuống dòng theo chiều rộng khung
 * - Hòa âm Web Audio API: nhạc nền Chill/Ambient (tự tổng hợp hoặc file MP3/WAV người dùng tải) +
 *   giọng thuyết minh AudioBuffer (từ Gemini TTS hoặc Model Voice Offline) + Tự hạ nhạc (Auto-Ducking)
 * - Ghi hình bằng MediaRecorder (ưu tiên VP9+Opus) -> trả về Blob URL xem trước & tải về máy
 */
(function () {
  'use strict';

  const ASPECT_DIMS = {
    '16:9': { w: 1280, h: 720 },
    '9:16': { w: 720, h: 1280 },
    '1:1':  { w: 720, h: 720 },
    '4:5':  { w: 720, h: 900 },
  };

  function pickSupportedRecorderMime() {
    if (!window.MediaRecorder) {
      throw new Error('Trình duyệt của bạn chưa hỗ trợ MediaRecorder để ghi xuất video.');
    }
    const candidates = [
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm;codecs=vp9',
      'video/webm',
      'video/mp4',
    ];
    for (const mime of candidates) {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    }
    return '';
  }

  function loadImageSafe(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      if (/^https?:\/\//i.test(src)) img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Không tải được ảnh cảnh (có thể bị lỗi CORS hoặc link hỏng).'));
      img.src = src;
    });
  }

  function loadVideoSafe(src) {
    return new Promise((resolve, reject) => {
      const vid = document.createElement('video');
      vid.playsInline = true;
      vid.muted = true; // We route audio separately if needed
      vid.preload = 'auto';
      if (/^https?:\/\//i.test(src)) vid.crossOrigin = 'anonymous';
      vid.onloadeddata = () => resolve(vid);
      vid.onerror = () => reject(new Error('Không nạp được clip video cảnh.'));
      vid.src = src;
    });
  }

  /**
   * Vẽ ảnh hoặc video phủ kín khung hình kèm hiệu ứng Ken Burns mượt (zoom + pan).
   */
  function drawMediaWithKenBurns(ctx, el, cw, ch, progress, motion = 'zoom-in') {
    const sw = el.videoWidth || el.naturalWidth || el.width || cw;
    const sh = el.videoHeight || el.naturalHeight || el.height || ch;
    if (!sw || !sh) return;

    const p = Math.max(0, Math.min(1, progress));
    // Smooth ease-in-out curve for gentle Ken Burns feel
    const ease = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;

    let zoom = 1.0;
    let panX = 0;
    let panY = 0;

    if (motion === 'zoom-in') {
      zoom = 1.02 + ease * 0.11;
    } else if (motion === 'zoom-out') {
      zoom = 1.13 - ease * 0.11;
    } else if (motion === 'pan-left') {
      zoom = 1.10;
      panX = (0.5 - ease) * cw * 0.06;
    } else if (motion === 'pan-right') {
      zoom = 1.10;
      panX = (ease - 0.5) * cw * 0.06;
    } else {
      zoom = 1.03 + ease * 0.07;
    }

    const baseScale = Math.max(cw / sw, ch / sh);
    const dw = sw * baseScale * zoom;
    const dh = sh * baseScale * zoom;
    const dx = (cw - dw) / 2 + panX;
    const dy = (ch - dh) / 2 + panY;
    ctx.drawImage(el, dx, dy, dw, dh);
  }

  /**
   * Vẽ phụ đề tự động xuống dòng theo chiều rộng khung hình với nền mờ bán trong suốt dễ đọc.
   */
  function drawWrappedSubtitle(ctx, cw, ch, text) {
    const clean = String(text || '').trim();
    if (!clean) return;

    ctx.save();
    const fontSize = Math.round(Math.min(cw, ch) * 0.044);
    ctx.font = `700 ${fontSize}px system-ui, -apple-system, BlinkMacSystemFont, sans-serif`;
    const maxTextW = cw * 0.84;

    const words = clean.split(/\s+/);
    const lines = [];
    let current = '';
    for (const w of words) {
      const test = current ? `${current} ${w}` : w;
      if (ctx.measureText(test).width > maxTextW && current) {
        lines.push(current);
        current = w;
      } else {
        current = test;
      }
    }
    if (current) lines.push(current);

    const lineH = Math.round(fontSize * 1.32);
    const padX = Math.round(fontSize * 0.72);
    const padY = Math.round(fontSize * 0.42);
    const maxLineW = Math.max(...lines.map((ln) => ctx.measureText(ln).width));
    const boxW = Math.min(cw * 0.92, maxLineW + padX * 2);
    const boxH = lines.length * lineH + padY * 2;
    const boxX = (cw - boxW) / 2;
    const boxY = ch - boxH - Math.round(ch * 0.06);

    ctx.fillStyle = 'rgba(8, 12, 20, 0.78)';
    ctx.beginPath();
    ctx.roundRect(boxX, boxY, boxW, boxH, 12);
    ctx.fill();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.shadowColor = 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = 4;
    lines.forEach((ln, idx) => {
      ctx.fillText(ln, cw / 2, boxY + padY + idx * lineH + 2, maxTextW);
    });
    ctx.restore();
  }

  /**
   * Tạo nhạc nền Ambient/Chill nhẹ nhàng bằng Web Audio API (khớp đúng thời lượng video).
   */
  function scheduleAmbientChillMusic(audioCtx, destNode, totalSec, mood = 'chill') {
    const chords = mood === 'upbeat'
      ? [[293.66, 369.99, 440.0], [220.0, 277.18, 329.63], [246.94, 293.66, 369.99], [196.0, 246.94, 293.66]]
      : [[261.63, 329.63, 392.0, 493.88], [220.0, 261.63, 329.63, 392.0], [174.61, 220.0, 261.63, 329.63], [196.0, 246.94, 293.66, 392.0]];

    const barSec = mood === 'upbeat' ? 2.0 : 3.2;
    const startAt = audioCtx.currentTime + 0.05;
    const bars = Math.ceil(totalSec / barSec) + 1;

    for (let b = 0; b < bars; b++) {
      const t0 = startAt + b * barSec;
      const chord = chords[b % chords.length];
      chord.forEach((freq) => {
        const osc = audioCtx.createOscillator();
        const filt = audioCtx.createBiquadFilter();
        const g = audioCtx.createGain();
        osc.type = mood === 'piano' ? 'sine' : 'triangle';
        osc.frequency.setValueAtTime(freq, t0);
        filt.type = 'lowpass';
        filt.frequency.setValueAtTime(1100, t0);

        g.gain.setValueAtTime(0.0001, t0);
        g.gain.linearRampToValueAtTime(0.05, t0 + 0.35);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + barSec + 0.2);

        osc.connect(filt);
        filt.connect(g);
        g.connect(destNode);
        osc.start(t0);
        osc.stop(t0 + barSec + 0.25);
      });

      // Gentle soft pulse
      const kick = audioCtx.createOscillator();
      const kg = audioCtx.createGain();
      kick.type = 'sine';
      kick.frequency.setValueAtTime(110, t0);
      kick.frequency.exponentialRampToValueAtTime(42, t0 + 0.14);
      kg.gain.setValueAtTime(0.11, t0);
      kg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.16);
      kick.connect(kg);
      kg.connect(destNode);
      kick.start(t0);
      kick.stop(t0 + 0.18);
    }
  }

  /**
   * Kết xuất chuỗi cảnh thành file Video hoàn chỉnh (.webm) kèm hình ảnh, chuyển cảnh cross-fade,
   * phụ đề, nhạc nền (tự tạo hoặc MP3/WAV) và giọng đọc AI (có tự hạ nhạc Auto-Ducking).
   */
  async function composeVideoFromScenes({
    scenes,
    aspect = '16:9',
    fps = 30,
    crossfadeSec = 0.65,
    musicMode = 'ambient', // 'ambient' | 'custom' | 'none'
    musicMood = 'chill',
    customMusicFile = null,
    voiceEngine = 'none', // 'gemini-tts' | 'offline-mms' | 'webspeech' | 'none'
    geminiVoice = 'Aoede',
    apiKey = '',
    showSubtitles = true,
    logoText = 'NHƯ Ý STUDIO',
    onProgress,
    signal,
  }) {
    if (!Array.isArray(scenes) || scenes.length === 0) {
      throw new Error('Danh sách cảnh trống — cần ít nhất 1 cảnh để tạo video.');
    }

    const mimeType = pickSupportedRecorderMime();
    const dims = ASPECT_DIMS[aspect] || ASPECT_DIMS['16:9'];

    const canvas = document.createElement('canvas');
    canvas.width = dims.w;
    canvas.height = dims.h;
    const ctx = canvas.getContext('2d');

    const bufCanvas = document.createElement('canvas');
    bufCanvas.width = dims.w;
    bufCanvas.height = dims.h;
    const bufCtx = bufCanvas.getContext('2d');

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const audioCtx = new AudioCtx();
    if (audioCtx.state === 'suspended') await audioCtx.resume();

    // 1. Nạp ảnh/video & tạo giọng đọc thuyết minh cho từng cảnh
    const prepared = [];
    for (let i = 0; i < scenes.length; i++) {
      if (signal?.aborted) throw new Error('Đã hủy tạo video.');
      const sc = scenes[i];
      const basePct = Math.round((i / scenes.length) * 30);
      onProgress?.({ pct: basePct, text: `Đang chuẩn bị cảnh ${i + 1}/${scenes.length}: ${sc.title || ''}` });

      let mediaEl = null;
      let mediaKind = 'image';
      if (sc.videoUrl) {
        mediaEl = await loadVideoSafe(sc.videoUrl);
        mediaKind = 'video';
      } else if (sc.el) {
        mediaEl = sc.el;
        mediaKind = sc.type === 'video' ? 'video' : 'image';
      } else if (sc.imageUrl) {
        mediaEl = await loadImageSafe(sc.imageUrl);
        mediaKind = 'image';
      }

      // Sinh giọng đọc AudioBuffer nếu bật Gemini TTS hoặc Model Voice Offline
      let voiceBuffer = null;
      const speechText = (sc.narration || sc.caption || '').trim();
      if (speechText && (voiceEngine === 'gemini-tts' || voiceEngine === 'offline-mms') && window.nhuYVoiceStudio) {
        onProgress?.({ pct: basePct + 3, text: `Đang tạo giọng thuyết minh cảnh ${i + 1}/${scenes.length}...` });
        try {
          const vRes = await window.nhuYVoiceStudio.synthesizeVoiceBuffer(audioCtx, speechText, {
            engine: voiceEngine,
            apiKey,
            geminiVoice,
            onProgress: (p) => onProgress?.({ pct: basePct + 4, text: p.text }),
          });
          if (vRes?.buffer) voiceBuffer = vRes.buffer;
        } catch (voiceErr) {
          onProgress?.({ pct: basePct + 4, text: `Lưu ý giọng cảnh ${i + 1}: ${voiceErr.message}` });
        }
      }

      // Đảm bảo thời lượng cảnh đủ dài cho giọng thuyết minh (nếu có)
      const baseDur = Math.max(2.5, Number(sc.durationSec) || 4.5);
      const finalDur = voiceBuffer ? Math.max(baseDur, voiceBuffer.duration + 0.7) : baseDur;

      prepared.push({
        ...sc,
        mediaEl,
        mediaKind,
        voiceBuffer,
        durationSec: finalDur,
      });
    }

    const totalSec = prepared.reduce((acc, s) => acc + s.durationSec, 0);

    // 2. Thiết lập bàn trộn âm thanh Web Audio (Nhạc nền + Voice + Auto-Ducking)
    const masterGain = audioCtx.createGain();
    masterGain.gain.value = 0.92;
    const musicGain = audioCtx.createGain();
    musicGain.gain.value = musicMode === 'none' ? 0 : 0.34;
    const voiceGain = audioCtx.createGain();
    voiceGain.gain.value = 1.0;

    const audioDest = audioCtx.createMediaStreamDestination();
    musicGain.connect(masterGain);
    voiceGain.connect(masterGain);
    masterGain.connect(audioDest);

    // Nạp nhạc nền (file người dùng tải hoặc Ambient Chill Web Audio)
    let customMusicSrc = null;
    if (musicMode === 'custom' && customMusicFile) {
      onProgress?.({ pct: 33, text: 'Đang nạp file nhạc nền...' });
      const arr = await customMusicFile.arrayBuffer();
      const decodedMusic = await audioCtx.decodeAudioData(arr);
      customMusicSrc = audioCtx.createBufferSource();
      customMusicSrc.buffer = decodedMusic;
      customMusicSrc.loop = true;
      customMusicSrc.connect(musicGain);
      customMusicSrc.start(audioCtx.currentTime + 0.05);
    } else if (musicMode === 'ambient') {
      scheduleAmbientChillMusic(audioCtx, musicGain, totalSec, musicMood);
    }

    // Lên lịch phát giọng đọc từng cảnh + tự hạ nhạc nền (Auto-Ducking) khi có giọng đọc!
    const audioStartAt = audioCtx.currentTime + 0.05;
    let cursorSec = 0;
    prepared.forEach((sc) => {
      if (sc.voiceBuffer) {
        const tSpeak = audioStartAt + cursorSec + 0.25;
        const vSrc = audioCtx.createBufferSource();
        vSrc.buffer = sc.voiceBuffer;
        vSrc.connect(voiceGain);
        vSrc.start(tSpeak);

        if (musicMode !== 'none') {
          musicGain.gain.setValueAtTime(0.34, tSpeak - 0.08);
          musicGain.gain.linearRampToValueAtTime(0.11, tSpeak + 0.12);
          musicGain.gain.setValueAtTime(0.11, tSpeak + sc.voiceBuffer.duration);
          musicGain.gain.linearRampToValueAtTime(0.34, tSpeak + sc.voiceBuffer.duration + 0.35);
        }
      }
      cursorSec += sc.durationSec;
    });

    // 3. Khởi chạy MediaRecorder trên Canvas Stream + Audio Stream
    let videoStream;
    try {
      videoStream = canvas.captureStream(fps);
    } catch (err) {
      await audioCtx.close();
      throw new Error('Không thể ghi luồng Canvas (kiểm tra lỗi CORS ảnh hoặc quyền trình duyệt): ' + err.message);
    }

    const combinedStream = new MediaStream([
      ...videoStream.getVideoTracks(),
      ...audioDest.stream.getAudioTracks(),
    ]);

    const chunks = [];
    const recorder = mimeType
      ? new MediaRecorder(combinedStream, { mimeType, videoBitsPerSecond: 4800000 })
      : new MediaRecorder(combinedStream);

    const recordDone = new Promise((resolve, reject) => {
      recorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };
      recorder.onerror = (e) => reject(new Error(e.error?.message || 'Lỗi MediaRecorder khi ghi video.'));
      recorder.onstop = () => {
        const blob = new Blob(chunks, { type: mimeType || 'video/webm' });
        resolve(blob);
      };
    });

    recorder.start(200);
    onProgress?.({ pct: 35, text: 'Đang dựng hình Canvas, chuyển cảnh Cross-fade & ghi video...' });

    // Helper vẽ nội dung 1 cảnh
    const drawSingleScene = (targetCtx, sc, localTime) => {
      targetCtx.fillStyle = '#06080c';
      targetCtx.fillRect(0, 0, dims.w, dims.h);
      const progress = Math.min(1, localTime / Math.max(0.5, sc.durationSec));
      if (sc.mediaEl) {
        if (sc.mediaKind === 'video') {
          const targetT = Math.min(Math.max(0, (sc.mediaEl.duration || sc.durationSec) - 0.05), localTime);
          if (Math.abs(sc.mediaEl.currentTime - targetT) > 0.35) sc.mediaEl.currentTime = targetT;
          if (sc.mediaEl.paused) sc.mediaEl.play().catch(() => {});
          drawMediaWithKenBurns(targetCtx, sc.mediaEl, dims.w, dims.h, progress, 'none');
        } else {
          drawMediaWithKenBurns(targetCtx, sc.mediaEl, dims.w, dims.h, progress, sc.cameraMotion || 'zoom-in');
        }
      }
    };

    // Vòng lặp render thời gian thực đồng bộ với AudioContext
    const renderStart = performance.now();
    let lastSpokenIdx = -1;

    await new Promise((resolve, reject) => {
      const tick = () => {
        if (signal?.aborted) {
          try { recorder.stop(); } catch {}
          reject(new Error('Đã hủy tạo video.'));
          return;
        }
        const elapsed = (performance.now() - renderStart) / 1000;
        if (elapsed >= totalSec) {
          resolve();
          return;
        }

        // Tìm cảnh hiện tại
        let acc = 0;
        let idx = 0;
        for (let i = 0; i < prepared.length; i++) {
          if (elapsed < acc + prepared[i].durationSec || i === prepared.length - 1) {
            idx = i;
            break;
          }
          acc += prepared[i].durationSec;
        }
        const cur = prepared[idx];
        const localT = Math.max(0, elapsed - acc);

        // Nếu dùng Web Speech fallback để nghe thử khi render
        if (voiceEngine === 'webspeech' && idx !== lastSpokenIdx) {
          lastSpokenIdx = idx;
          window.nhuYVoiceStudio?.speakWebSpeechFallback(cur.narration || cur.caption);
        }

        // Vẽ cảnh kèm Cross-fade mượt giữa cảnh trước & cảnh hiện tại
        const fade = Math.min(crossfadeSec, cur.durationSec * 0.35);
        if (idx > 0 && localT < fade) {
          const prev = prepared[idx - 1];
          const alpha = Math.max(0, Math.min(1, localT / fade));
          drawSingleScene(ctx, prev, prev.durationSec);
          drawSingleScene(bufCtx, cur, localT);
          ctx.save();
          ctx.globalAlpha = alpha;
          ctx.drawImage(bufCanvas, 0, 0);
          ctx.restore();
        } else {
          drawSingleScene(ctx, cur, localT);
        }

        // Vẽ logo góc gọn gàng
        if (logoText) {
          ctx.save();
          ctx.globalAlpha = 0.82;
          const sz = Math.round(Math.min(dims.w, dims.h) * 0.025);
          ctx.font = `800 ${sz}px system-ui, sans-serif`;
          const tw = ctx.measureText(logoText).width;
          const margin = Math.round(Math.min(dims.w, dims.h) * 0.032);
          ctx.fillStyle = 'rgba(12, 16, 26, 0.72)';
          ctx.beginPath();
          ctx.roundRect(dims.w - tw - sz * 1.4 - margin, margin, tw + sz * 1.4, sz * 1.8, 6);
          ctx.fill();
          ctx.fillStyle = '#ffffff';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(logoText, dims.w - (tw + sz * 1.4) / 2 - margin, margin + sz * 0.9);
          ctx.restore();
        }

        // Vẽ phụ đề tự xuống dòng
        if (showSubtitles && (cur.caption || cur.narration)) {
          drawWrappedSubtitle(ctx, dims.w, dims.h, cur.caption || cur.narration);
        }

        const pct = Math.min(99, 35 + Math.round((elapsed / totalSec) * 64));
        onProgress?.({ pct, text: `Đang ghi cảnh ${idx + 1}/${prepared.length}: ${cur.title || ''} (${elapsed.toFixed(1)}s / ${totalSec.toFixed(1)}s)` });

        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });

    // Dừng phát video & ghi hình
    prepared.forEach((sc) => { if (sc.mediaKind === 'video' && sc.mediaEl) sc.mediaEl.pause(); });
    if (customMusicSrc) { try { customMusicSrc.stop(); } catch {} }
    if (recorder.state !== 'inactive') recorder.stop();

    const videoBlob = await recordDone;
    await audioCtx.close().catch(() => {});

    onProgress?.({ pct: 100, text: 'Hoàn tất xuất video!' });
    return {
      blob: videoBlob,
      url: URL.createObjectURL(videoBlob),
      mimeType: mimeType || 'video/webm',
      durationSec: totalSec,
      width: dims.w,
      height: dims.h,
      sceneCount: prepared.length,
    };
  }

  window.nhuYAutoVideoComposer = {
    composeVideoFromScenes,
    pickSupportedRecorderMime,
  };
})();
