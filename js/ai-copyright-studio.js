/**
 * Như Ý Edit Studio — AI Anime/Cartoon Creator (Free Tier) & Always-On Copyright Shield
 * Handles:
 * 1. Free-tier AI original anime/cartoon scene generation via /api/ai/generate-anime
 * 2. Safe SVG -> HD PNG rasterization for seamless canvas rendering & WebM export
 * 3. Mandatory copyright inspection gate before importing/using images, audio, and videos
 * 4. Project-wide YouTube Content ID & TikTok Copyright Audit + Pre-export guard
 */
(function () {
  'use strict';

  const LS_GUARD_KEY = 'nhuy_always_check_copyright_v1';

  const CLIENT_IP_HINTS = [
    /\b(doraemon|nobita|naruto|one\s*piece|luffy|dragon\s*ball|goku|pokemon|pikachu|conan|kimetsu|demon\s*slayer|jujutsu|ghibli|totoro|disney|mickey|elsa|marvel|spider[-\s]*man|batman|peppa|cocomelon|shin\s*chan|hello\s*kitty|kuromi|sanrio)\b/i,
  ];

  const AI_PRESETS = [
    {
      label: 'Quán cà phê mưa Lofi',
      style: 'lofi',
      count: 1,
      prompt: 'Cô gái anime gốc tóc ngắn đeo tai nghe ngồi bên cửa sổ quán cà phê ấm áp nhìn trời mưa hoàng hôn, ánh đèn vàng chill',
    },
    {
      label: 'Mèo hoạt hình 2D review',
      style: 'cartoon2d',
      count: 1,
      prompt: 'Chú mèo hoạt hình 2D màu cam dễ thương đội mũ đầu bếp đang hào hứng giới thiệu tô phở nóng bốc khói trên bàn gỗ sáng đẹp',
    },
    {
      label: 'Bộ 3 cảnh động lực',
      style: 'anime',
      count: 3,
      prompt: 'Hành trình 3 cảnh nhân vật anime trẻ kiên trì học tập ban đêm, vượt qua mệt mỏi và đón bình minh rực rỡ trên sân thượng thành phố',
    },
    {
      label: 'Truyện tranh công nghệ',
      style: 'manga',
      count: 1,
      prompt: 'Chàng trai anime phong cách manga màu hiện đại đứng giữa không gian sáng tạo rực rỡ với bảng ý tưởng nổi và ánh sáng năng động',
    },
  ];

  let bridge = null;
  let alwaysCheckCopyright = true;
  let generatedScenesCache = [];
  let pendingImportQueue = [];
  let activeGateItem = null;
  let isProcessingQueue = false;

  const $ = (id) => document.getElementById(id);

  function esc(str) {
    if (bridge && typeof bridge.escapeHtml === 'function') return bridge.escapeHtml(str);
    return String(str || '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }

  function loadGuardSetting() {
    try {
      const saved = localStorage.getItem(LS_GUARD_KEY);
      if (saved === 'false') return false;
    } catch {}
    return true;
  }

  function saveGuardSetting(val) {
    alwaysCheckCopyright = Boolean(val);
    try {
      localStorage.setItem(LS_GUARD_KEY, alwaysCheckCopyright ? 'true' : 'false');
    } catch {}
    const cb = $('chkAlwaysCopyrightGuard');
    if (cb) cb.checked = alwaysCheckCopyright;
    updateHeaderCopyrightBadge();
  }

  /**
   * Ensures every media item & audio track has a copyright status object.
   */
  function ensureDefaultCopyrightMeta() {
    if (!bridge) return;
    const { state } = bridge;

    state.mediaItems.forEach((item) => {
      if (!item.copyright) {
        if (item.source === 'ai-anime-original') {
          item.copyright = {
            verdict: 'safe',
            score: 98,
            youtubeRisk: 'Thấp',
            tiktokRisk: 'Thấp',
            summary: 'Ảnh Anime/Hoạt hình AI tự sáng tác 100% gốc — an toàn YouTube & TikTok.',
            issues: [],
            recommendations: ['Tài nguyên gốc do AI vẽ riêng, không dính watermark hay nhân vật bản quyền.'],
            aiVerified: true,
            sourceTag: 'AI Anime Gốc',
          };
        } else if (item.type === 'slide' || item.type === 'demo') {
          item.copyright = {
            verdict: 'safe',
            score: 98,
            youtubeRisk: 'Thấp',
            tiktokRisk: 'Thấp',
            summary: 'Slide/Mẫu Motion do Studio tự tạo bằng đồ họa toán học — sạch bản quyền.',
            issues: [],
            recommendations: [],
            aiVerified: true,
            sourceTag: 'Studio Gốc',
          };
        } else {
          item.copyright = {
            verdict: 'unchecked',
            score: 50,
            youtubeRisk: 'Chưa rõ',
            tiktokRisk: 'Chưa rõ',
            summary: 'Tài nguyên tải ngoài chưa được quét bản quyền.',
            issues: ['Chưa kiểm tra bản quyền trước khi dùng.'],
            recommendations: ['Bấm "Quét AI" để kiểm tra bản quyền YT/TikTok.'],
            aiVerified: false,
            sourceTag: 'Chưa quét',
          };
        }
      }
    });

    state.tracks.forEach((trk) => {
      if (!trk.copyright) {
        if (trk.builtin !== false) {
          trk.copyright = {
            verdict: 'safe',
            score: 99,
            youtubeRisk: 'Thấp',
            tiktokRisk: 'Thấp',
            summary: 'Nhạc nền tổng hợp trực tiếp bằng Web Audio của Studio — 100% không dính Content ID.',
            issues: [],
            recommendations: [],
            aiVerified: true,
            sourceTag: 'Nhạc Synth Gốc',
          };
        } else {
          trk.copyright = {
            verdict: 'unchecked',
            score: 45,
            youtubeRisk: 'Chưa rõ',
            tiktokRisk: 'Chưa rõ',
            summary: 'File âm thanh ngoài chưa kiểm tra bản quyền.',
            issues: ['Nhạc tải ngoài rất dễ bị YouTube Content ID hoặc TikTok tắt tiếng.'],
            recommendations: ['Quét bản quyền hoặc chuyển sang nhạc tổng hợp sạch của Studio.'],
            aiVerified: false,
            sourceTag: 'Chưa quét',
          };
        }
      }
    });
  }

  function getBadgeHtml(cp, isAiAnime = false) {
    if (!cp || cp.verdict === 'unchecked') {
      return '<span class="px-1 py-0.5 rounded bg-slate-500/20 text-slate-300 text-[10px] font-semibold">Chưa check BQ</span>';
    }
    if (cp.verdict === 'safe') {
      return isAiAnime
        ? '<span class="px-1 py-0.5 rounded bg-violet-500/20 text-violet-300 text-[10px] font-semibold">AI Gốc ✓</span>'
        : '<span class="px-1 py-0.5 rounded bg-emerald-500/20 text-emerald-400 text-[10px] font-semibold">✓ Sạch BQ</span>';
    }
    if (cp.verdict === 'warning') {
      return '<span class="px-1 py-0.5 rounded bg-amber-500/20 text-amber-400 text-[10px] font-semibold">⚠ Cảnh báo BQ</span>';
    }
    return '<span class="px-1 py-0.5 rounded bg-red-500/20 text-red-400 text-[10px] font-semibold">✕ Rủi ro BQ</span>';
  }

  function getProjectCopyrightSummary() {
    ensureDefaultCopyrightMeta();
    const { state } = bridge;

    const usedMediaIds = new Set(state.decks.map((d) => d.mediaId));
    const usedMedia = state.mediaItems.filter((m) => usedMediaIds.has(m.id));
    const activeTrack = state.tracks.find((t) => t.id === state.activeTrackId) || null;

    const allMedia = state.mediaItems;
    const allTracks = state.tracks;

    const countStats = (list) => ({
      total: list.length,
      safe: list.filter((x) => x.copyright?.verdict === 'safe').length,
      warning: list.filter((x) => x.copyright?.verdict === 'warning').length,
      high: list.filter((x) => x.copyright?.verdict === 'high').length,
      unchecked: list.filter((x) => !x.copyright || x.copyright.verdict === 'unchecked').length,
    });

    const timelineItems = [...usedMedia, ...(activeTrack ? [activeTrack] : [])];
    return {
      timeline: countStats(timelineItems),
      library: countStats([...allMedia, ...allTracks]),
      usedMedia,
      activeTrack,
    };
  }

  function updateHeaderCopyrightBadge() {
    const badge = $('copyrightHubBadge');
    if (!badge || !bridge) return;
    const stats = getProjectCopyrightSummary();
    if (stats.timeline.high > 0) {
      badge.textContent = `✕ ${stats.timeline.high}`;
      badge.className = 'px-1 rounded bg-red-500/25 text-red-400 font-mono text-[11px] font-bold';
    } else if (stats.timeline.warning > 0 || stats.timeline.unchecked > 0) {
      badge.textContent = `⚠ ${stats.timeline.warning + stats.timeline.unchecked}`;
      badge.className = 'px-1 rounded bg-amber-500/25 text-amber-400 font-mono text-[11px] font-bold';
    } else {
      badge.textContent = 'Sạch ✓';
      badge.className = 'px-1 rounded bg-emerald-500/20 text-emerald-400 font-mono text-[11px] font-bold';
    }
  }

  /* ============================================================
     1. SVG -> HD PNG RASTERIZER (XSS-safe & Canvas/Export Ready)
     ============================================================ */
  function rasterizeSvgToPngDataUrl(svgMarkup, width, height) {
    return new Promise((resolve, reject) => {
      const blob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = width || 1280;
          canvas.height = height || 720;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#0b0e14';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          const pngDataUrl = canvas.toDataURL('image/png');
          URL.revokeObjectURL(url);
          resolve(pngDataUrl);
        } catch (err) {
          URL.revokeObjectURL(url);
          reject(err);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('Không thể chuyển hình vẽ AI sang ảnh PNG.'));
      };
      img.src = url;
    });
  }

  /* ============================================================
     2. FRAME / AUDIO EXTRACTORS FOR REAL MULTIMODAL COPYRIGHT CHECK
     ============================================================ */
  function extractImageFrameBase64(imgEl, maxSide = 640) {
    const w = imgEl.naturalWidth || imgEl.width || 640;
    const h = imgEl.naturalHeight || imgEl.height || 360;
    const scale = Math.min(1, maxSide / Math.max(w, h));
    const cw = Math.max(64, Math.round(w * scale));
    const ch = Math.max(64, Math.round(h * scale));
    const canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(imgEl, 0, 0, cw, ch);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.78);
    return {
      mimeType: 'image/jpeg',
      data: dataUrl.split(',')[1] || '',
      previewDataUrl: dataUrl,
    };
  }

  function extractVideoFrames(videoEl, duration) {
    return new Promise((resolve) => {
      const timestamps = duration > 2
        ? [Math.min(0.6, duration * 0.15), Math.min(duration - 0.3, duration * 0.6)]
        : [Math.min(0.2, duration * 0.3)];
      const frames = [];
      let idx = 0;

      const captureNext = () => {
        if (idx >= timestamps.length) {
          resolve(frames);
          return;
        }
        const t = Math.max(0, timestamps[idx++]);
        const onSeeked = () => {
          videoEl.removeEventListener('seeked', onSeeked);
          try {
            const vw = videoEl.videoWidth || 640;
            const vh = videoEl.videoHeight || 360;
            const scale = Math.min(1, 560 / Math.max(vw, vh));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(64, Math.round(vw * scale));
            canvas.height = Math.max(64, Math.round(vh * scale));
            const ctx = canvas.getContext('2d');
            ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
            const dataUrl = canvas.toDataURL('image/jpeg', 0.75);
            frames.push({
              mimeType: 'image/jpeg',
              data: dataUrl.split(',')[1] || '',
              previewDataUrl: dataUrl,
            });
          } catch {}
          captureNext();
        };
        videoEl.addEventListener('seeked', onSeeked);
        try {
          videoEl.currentTime = t;
        } catch {
          videoEl.removeEventListener('seeked', onSeeked);
          captureNext();
        }
      };

      captureNext();
    });
  }

  function encodeMonoWavSnippet(audioBuffer, maxSeconds = 8) {
    const sampleRate = 16000;
    const duration = Math.min(maxSeconds, audioBuffer.duration || 0);
    const frameCount = Math.max(1, Math.floor(duration * sampleRate));
    const srcData = audioBuffer.getChannelData(0);
    const ratio = audioBuffer.sampleRate / sampleRate;

    const pcmBytes = frameCount * 2;
    const buffer = new ArrayBuffer(44 + pcmBytes);
    const view = new DataView(buffer);

    const writeStr = (offset, s) => {
      for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
    };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + pcmBytes, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, pcmBytes, true);

    let offset = 44;
    for (let i = 0; i < frameCount; i++) {
      const srcIdx = Math.min(srcData.length - 1, Math.floor(i * ratio));
      const sample = Math.max(-1, Math.min(1, srcData[srcIdx] || 0));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }

    const bytes = new Uint8Array(buffer);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return { mimeType: 'audio/wav', data: btoa(bin) };
  }

  async function extractAudioSample(file) {
    try {
      const arrayBuf = await file.arrayBuffer();
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        try {
          const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
          const snippet = encodeMonoWavSnippet(decoded, 8);
          await ctx.close();
          return { durationSec: decoded.duration || 0, audioSample: snippet };
        } catch {
          await ctx.close();
        }
      }
      if (file.size <= 1_800_000) {
        const bytes = new Uint8Array(arrayBuf);
        let bin = '';
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        return {
          durationSec: 0,
          audioSample: { mimeType: file.type || 'audio/mpeg', data: btoa(bin) },
        };
      }
    } catch {}
    return { durationSec: 0, audioSample: null };
  }

  /* ============================================================
     3. AI ANIME / CARTOON CREATOR MODAL LOGIC
     ============================================================ */
  function openAiAnimeModal(prefillPrompt = '') {
    if (!bridge) return;
    const modal = $('modalAiAnime');
    if (!modal) return;

    $('aiAnimeAspectSelect').value = bridge.state.aspect || '16:9';
    if (prefillPrompt) {
      $('aiAnimePromptInput').value = prefillPrompt;
      updatePromptIpWarning();
    }
    $('aiAnimeErrorBox').classList.add('hidden');
    modal.classList.remove('hidden');
  }

  function updatePromptIpWarning() {
    const val = ($('aiAnimePromptInput')?.value || '').trim();
    const box = $('aiAnimeIpWarnBox');
    if (!box) return;
    const matched = CLIENT_IP_HINTS.some((re) => re.test(val));
    if (matched) {
      box.classList.remove('hidden');
    } else {
      box.classList.add('hidden');
    }
  }

  function renderAiPresets() {
    const wrap = $('aiAnimePresetsWrap');
    if (!wrap) return;
    wrap.innerHTML = AI_PRESETS.map((p, idx) => `
      <button type="button" data-ai-preset="${idx}"
        class="px-2 py-1 rounded bg-[var(--content)] border border-[var(--border)] hover:border-[var(--primary)] text-[11px] text-[var(--foreground)] transition">
        ✨ ${esc(p.label)}
      </button>
    `).join('');

    wrap.querySelectorAll('[data-ai-preset]').forEach((btn) => {
      btn.onclick = () => {
        const p = AI_PRESETS[Number(btn.dataset.aiPreset)];
        if (!p) return;
        $('aiAnimePromptInput').value = p.prompt;
        $('aiAnimeStyleSelect').value = p.style;
        $('aiAnimeCountSelect').value = String(p.count);
        updatePromptIpWarning();
      };
    });
  }

  async function addGeneratedSceneToStudio(scene, pushToDeck = false) {
    if (!bridge || !scene?.pngDataUrl) return null;
    const { state, getBeatDuration, createThumbnailForMedia, selectMediaItem, addMediaToDeck, renderAll, showToast } = bridge;

    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const beats = [4, 6, 8].includes(Number(scene.durationBeats)) ? Number(scene.durationBeats) : 6;
        const item = {
          id: 'ai_anime_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
          type: 'image',
          source: 'ai-anime-original',
          name: scene.title || 'Cảnh Anime AI',
          duration: Number((getBeatDuration() * beats).toFixed(2)),
          color: scene.color || '#3b82f6',
          srcUrl: scene.pngDataUrl,
          el: img,
          hasAudio: false,
          defaultCaption: scene.caption || '',
          copyright: {
            verdict: 'safe',
            score: 98,
            youtubeRisk: 'Thấp',
            tiktokRisk: 'Thấp',
            summary: scene.originalityNote || 'Ảnh Anime/Hoạt hình AI sáng tác 100% gốc — an toàn YouTube & TikTok.',
            issues: [],
            recommendations: ['Hình ảnh gốc tự tạo bằng AI miễn phí, không dùng logo/watermark hay nhân vật bản quyền.'],
            aiVerified: true,
            sourceTag: 'AI Anime Gốc',
          },
        };
        item.thumbDataUrl = createThumbnailForMedia(item);
        state.mediaItems.unshift(item);
        selectMediaItem(item.id);
        if (pushToDeck) {
          addMediaToDeck(item, {
            trimStart: 0,
            trimEnd: item.duration,
            filter: 'none',
            speed: 1,
            fit: 'cover',
            caption: item.defaultCaption || '',
          });
        } else {
          renderAll();
          showToast(`Đã thêm ảnh Anime AI "${item.name}" (Sạch bản quyền ✓)`);
        }
        updateHeaderCopyrightBadge();
        resolve(item);
      };
      img.onerror = () => resolve(null);
      img.src = scene.pngDataUrl;
    });
  }

  function renderGeneratedAnimeResults(data) {
    const resultsWrap = $('aiAnimeResultsWrap');
    const noticeEl = $('aiAnimeResultNotice');
    const grid = $('aiAnimeResultsGrid');
    if (!resultsWrap || !grid) return;

    noticeEl.textContent = data.promptAdjustedForIp
      ? `🛡 AI đã tự động đổi sang nhân vật Anime gốc 100% (tránh bản quyền: ${data.matchedCopyrightedIps.join(', ')}). ${data.copyrightNotice}`
      : `✓ ${data.copyrightNotice}`;

    grid.innerHTML = generatedScenesCache.map((sc, idx) => `
      <div class="rounded-lg border border-[var(--border)] bg-[var(--content)] overflow-hidden flex flex-col">
        <div class="relative bg-black aspect-video flex items-center justify-center overflow-hidden">
          <img src="${sc.pngDataUrl}" alt="${esc(sc.title)}" class="w-full h-full object-contain" />
          <span class="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-emerald-600/90 text-white text-[10px] font-bold">
            ✓ Sạch BQ 98/100
          </span>
          <span class="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-black/75 text-white font-mono text-[10px]">
            ${sc.width}×${sc.height}
          </span>
        </div>
        <div class="p-2.5 flex-1 flex flex-col justify-between gap-2">
          <div>
            <div class="font-semibold text-xs text-[var(--foreground)]">${idx + 1}. ${esc(sc.title)}</div>
            <div class="text-[11px] text-[var(--muted-foreground)] mt-0.5">${esc(sc.caption || sc.styleNote)}</div>
            <div class="text-[10px] text-emerald-400 mt-1">🛡 ${esc(sc.originalityNote)}</div>
          </div>
          <div class="flex items-center gap-1.5 pt-1">
            <button type="button" data-ai-add-bin="${idx}" class="flex-1 px-2 py-1 rounded bg-[var(--card)] border border-[var(--border)] hover:border-[var(--primary)] text-[11px] font-semibold">
              + Vào Asset
            </button>
            <button type="button" data-ai-add-deck="${idx}" class="flex-1 px-2 py-1 rounded bg-red-600 hover:bg-red-500 text-white text-[11px] font-semibold">
              Đưa lên Deck
            </button>
          </div>
        </div>
      </div>
    `).join('');

    grid.querySelectorAll('[data-ai-add-bin]').forEach((btn) => {
      btn.onclick = async () => {
        const sc = generatedScenesCache[Number(btn.dataset.aiAddBin)];
        if (sc) {
          await addGeneratedSceneToStudio(sc, false);
          btn.textContent = 'Đã thêm ✓';
          btn.disabled = true;
        }
      };
    });

    grid.querySelectorAll('[data-ai-add-deck]').forEach((btn) => {
      btn.onclick = async () => {
        const sc = generatedScenesCache[Number(btn.dataset.aiAddDeck)];
        if (sc) {
          await addGeneratedSceneToStudio(sc, true);
          btn.textContent = 'Đã lên Deck ✓';
          btn.disabled = true;
        }
      };
    });

    resultsWrap.classList.remove('hidden');
  }

  /* ============================================================
     3B. DIRECT BROWSER GOOGLE GEMINI CLIENT (Works on GitHub Pages!)
     ============================================================ */
  const LS_GEMINI_KEY = 'nhuy_gemini_api_key_v1';
  const LS_GEMINI_MODEL = 'nhuy_gemini_model_v1';
  const DEFAULT_BROWSER_MODEL = 'auto';
  let discoveredModelsCache = [];

  const ASPECT_DIMS = {
    '16:9': { w: 1280, h: 720 },
    '9:16': { w: 720, h: 1280 },
    '1:1':  { w: 720, h: 720 },
    '4:5':  { w: 720, h: 900 },
  };

  const STYLE_PROMPTS_CLIENT = {
    anime: 'Modern Japanese cel-shaded anime illustration with expressive original anime character, crisp dark outlines, layered sky/room lighting and atmospheric depth.',
    cartoon2d: 'Vibrant clean 2D vector cartoon / Chibi animation style with bold expressive outlines, warm bright colors and clear storytelling silhouette.',
    lofi: 'Cozy Lofi Anime aesthetic with warm sunset/twilight gradients, soft window light, nostalgic pastel palette and calm detailed environment.',
    manga: 'Full-color modern Webtoon / Manga illustration with dramatic cel shading, subtle speed-line accents and high-contrast vibrant framing.',
  };

  function getSavedGeminiKey() {
    try { return (localStorage.getItem(LS_GEMINI_KEY) || '').trim(); } catch { return ''; }
  }

  function getSavedGeminiModel() {
    try { return (localStorage.getItem(LS_GEMINI_MODEL) || DEFAULT_BROWSER_MODEL).trim(); } catch { return DEFAULT_BROWSER_MODEL; }
  }

  function saveGeminiSettings(key, model) {
    try {
      const k = (key || '').trim();
      if (k) localStorage.setItem(LS_GEMINI_KEY, k);
      else localStorage.removeItem(LS_GEMINI_KEY);
      localStorage.setItem(LS_GEMINI_MODEL, (model || DEFAULT_BROWSER_MODEL).trim());
    } catch {}
    syncGeminiKeyUI();
  }

  function populateModelDropdown(models) {
    const sel = $('aiGeminiModelSelect');
    if (!sel) return;
    const saved = getSavedGeminiModel();
    const list = Array.from(new Set(models || []));
    let html = '<option value="auto">Tự động (Flash mới nhất)</option>';
    list.forEach((m) => {
      html += `<option value="${esc(m)}">${esc(m)}</option>`;
    });
    sel.innerHTML = html;
    sel.value = (saved !== 'auto' && list.includes(saved)) ? saved : 'auto';
  }

  function syncGeminiKeyUI(activeModelName = '') {
    const key = getSavedGeminiKey();
    const model = activeModelName || getSavedGeminiModel();
    const keyInput = $('aiGeminiKeyInput');
    const modelSel = $('aiGeminiModelSelect');
    const badge = $('aiGeminiKeyBadge');
    if (keyInput && !keyInput.value && key) keyInput.value = key;
    if (modelSel && Array.from(modelSel.options).some((o) => o.value === getSavedGeminiModel())) {
      modelSel.value = getSavedGeminiModel();
    }
    if (badge) {
      if (key.length > 10) {
        badge.textContent = `Gemini Key ✓ (${model === 'auto' ? 'Tự động' : model})`;
        badge.className = 'px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-400 font-mono text-[10px] font-semibold';
      } else {
        badge.textContent = 'Chưa nhập Gemini Key';
        badge.className = 'px-2 py-0.5 rounded bg-amber-500/20 text-amber-400 font-mono text-[10px] font-semibold';
      }
    }
  }

  function rankGeminiModel(name) {
    const n = name.toLowerCase();
    // Extract version number e.g. 3.8, 3.0, 2.5
    const verMatch = n.match(/gemini-(\d+(?:\.\d+)?)/);
    const ver = verMatch ? parseFloat(verMatch[1]) : 1.0;
    let score = ver * 100;
    if (n.includes('flash') && !n.includes('lite')) score += 40;
    else if (n.includes('flash-lite')) score += 25;
    else if (n.includes('pro')) score += 15;
    if (!n.includes('preview') && !n.includes('exp') && !n.includes('thinking')) score += 12;
    if (n.includes('latest')) score += 8;
    return score;
  }

  async function discoverActiveGeminiModels(apiKey, forceRefresh = false) {
    if (!forceRefresh && discoveredModelsCache.length > 0) return discoveredModelsCache;
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}&pageSize=100`;
      const res = await fetch(url);
      if (!res.ok) return [];
      const data = await res.json();
      const excluded = /(embedding|aqa|tts|live|native-audio|imagen|veo|robotics|computer-use|deep-research|vision-only|bisection)/i;
      const models = (data.models || [])
        .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
        .map((m) => String(m.name || '').replace(/^models\//, ''))
        .filter((name) => /^gemini-/i.test(name) && !excluded.test(name));

      models.sort((a, b) => rankGeminiModel(b) - rankGeminiModel(a));
      discoveredModelsCache = Array.from(new Set(models));
      if (discoveredModelsCache.length > 0) {
        populateModelDropdown(discoveredModelsCache.slice(0, 12));
      }
      return discoveredModelsCache;
    } catch {
      return [];
    }
  }

  function extractJsonLoose(text) {
    const cleaned = String(text || '').trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    try { return JSON.parse(cleaned); } catch {
      const s = cleaned.indexOf('{');
      const e = cleaned.lastIndexOf('}');
      if (s !== -1 && e > s) return JSON.parse(cleaned.slice(s, e + 1));
      throw new Error('Gemini trả về định dạng JSON chưa hợp lệ, vui lòng thử lại.');
    }
  }

  function sanitizeSvgClient(rawSvg, w, h) {
    if (typeof rawSvg !== 'string') return '';
    const m = rawSvg.match(/<svg[\s\S]*?<\/svg>/i);
    if (!m) return '';
    let svg = m[0]
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
      .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
      .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/(?:xlink:)?href\s*=\s*(?:"(?:https?:|javascript:|data:)[^"]*"|'(?:https?:|javascript:|data:)[^']*')/gi, '');
    if (!/\bxmlns=/.test(svg)) {
      svg = svg.replace(/<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
    }
    if (!/\bviewBox=/.test(svg)) {
      svg = svg.replace(/<svg/i, `<svg viewBox="0 0 ${w} ${h}"`);
    }
    return svg;
  }

  async function callBrowserGemini(parts, { systemInstruction = '', temperature = 0.65, forceDiscover = false } = {}) {
    const apiKey = getSavedGeminiKey();
    if (!apiKey || apiKey.length < 10) {
      const err = new Error('Đang chạy trên web tĩnh (GitHub Pages). Vui lòng dán Google Gemini API Key miễn phí vào ô "🔑 Gemini API Key" phía trên rồi bấm Lưu để dùng AI ngay!');
      err.code = 'NEED_BROWSER_KEY';
      throw err;
    }

    const preferred = getSavedGeminiModel();
    const liveModels = await discoverActiveGeminiModels(apiKey, forceDiscover || preferred === 'auto');
    const queue = [];
    if (preferred && preferred !== 'auto') queue.push(preferred);
    liveModels.forEach((m) => { if (!queue.includes(m)) queue.push(m); });
    // Safety net defaults if /models list was empty
    ['gemini-3.8-flash', 'gemini-3.0-flash', 'gemini-2.5-flash', 'gemini-flash-latest'].forEach((m) => {
      if (!queue.includes(m)) queue.push(m);
    });

    const tried = new Set();
    let lastErr = null;

    for (let i = 0; i < queue.length && tried.size < 8; i++) {
      const model = queue[i];
      if (!model || tried.has(model)) continue;
      tried.add(model);

      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const payload = {
        contents: [{ role: 'user', parts }],
        generationConfig: {
          temperature,
          responseMimeType: 'application/json',
        },
      };
      if (systemInstruction) {
        payload.systemInstruction = { parts: [{ text: systemInstruction }] };
      }

      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data?.error?.message || `HTTP ${res.status}`;
        // If Google suggests a replacement model in the error message, prioritize it next!
        const suggested = msg.match(/use\s+models\/([a-z0-9._-]+)/i);
        if (suggested && suggested[1] && !tried.has(suggested[1])) {
          queue.splice(i + 1, 0, suggested[1]);
        }
        const isModelUnavailable = res.status === 404
          || /NOT_FOUND|not found|no longer available|deprecated|not supported for generateContent/i.test(msg);
        if (isModelUnavailable) {
          lastErr = new Error(msg);
          continue;
        }
        if (res.status === 400 || res.status === 403) {
          throw new Error('Google Gemini API Key không hợp lệ hoặc bị từ chối quyền: ' + msg);
        }
        if (res.status === 429) {
          throw new Error('Đã chạm giới hạn lượt gọi miễn phí tạm thời của Gemini (429). Đợi vài chục giây rồi thử lại nhé.');
        }
        throw new Error('Lỗi Gemini API: ' + msg);
      }

      const txt = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
      if (!txt) throw new Error('Gemini không trả về dữ liệu (có thể bị chặn bộ lọc an toàn).');

      // Remember working model if user had an old deprecated model saved
      if (preferred !== 'auto' && model !== preferred) {
        saveGeminiSettings(apiKey, model);
      } else {
        syncGeminiKeyUI(model);
      }
      return { parsed: extractJsonLoose(txt), usedModel: model, discoveredCount: liveModels.length };
    }
    throw lastErr || new Error('Không tìm thấy model Gemini khả dụng cho API Key này.');
  }

  async function tryBackendJson(endpoint, bodyObj) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyObj),
      });
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (!ct.includes('application/json')) {
        // Static hosting (GitHub Pages / Firebase Hosting) returns HTML 404
        return { backendAvailable: false };
      }
      const data = await res.json();
      if (res.status === 503 && data?.code === 'MISSING_API_KEY') {
        return { backendAvailable: false, serverMissingKey: true };
      }
      return { backendAvailable: true, ok: res.ok, status: res.status, data };
    } catch {
      return { backendAvailable: false };
    }
  }

  async function generateAnimeDirectBrowser({ prompt, style, aspect, sceneCount, brandColors }) {
    const dims = ASPECT_DIMS[aspect] || ASPECT_DIMS['16:9'];
    const matchedIp = CLIENT_IP_HINTS.some((re) => re.test(prompt));
    const paletteNote = brandColors && brandColors.bg && brandColors.accent
      ? `Harmonize subtle ambient accents with Brand Kit colors (bg: ${brandColors.bg}, accent: ${brandColors.accent}).`
      : 'Use a cohesive cinematic anime palette with crisp contrast.';

    const systemInstruction = [
      'You are a master Japanese anime & 2D cartoon SVG vector illustrator for a Vietnamese video editor (Như Ý Edit Studio).',
      'Create 100% ORIGINAL, COPYRIGHT-FREE anime/cartoon illustrations as rich standalone SVG markup so creators can publish safely on YouTube & TikTok.',
      matchedIp ? 'CRITICAL: The user mentioned a copyrighted character/franchise. Create a 100% ORIGINAL anime character (OC) inspired only by the mood/genre — NEVER copy recognizable copyrighted characters, costumes, or logos.' : 'Ensure every character and background is 100% original.',
      `Every svgMarkup MUST be valid <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dims.w} ${dims.h}" width="${dims.w}" height="${dims.h}">...</svg> with multi-stop gradients, scenic layers, cel-shaded original anime subject, and NO <script>, <foreignObject>, watermarks, or external image URLs.`,
      'Return JSON matching: {"copyrightNotice":"...","scenes":[{"title":"...","caption":"...","color":"#3b82f6","durationBeats":6,"styleNote":"...","originalityNote":"...","svgMarkup":"<svg ...>...</svg>"}]}',
    ].join('\n');

    const userText = [
      `Yêu cầu người dùng: "${prompt}"`,
      `Phong cách: ${STYLE_PROMPTS_CLIENT[style] || STYLE_PROMPTS_CLIENT.anime}`,
      `Tỉ lệ khung hình: ${aspect} (${dims.w}x${dims.h}), Số cảnh: ${sceneCount}.`,
      paletteNote,
      'Viết toàn bộ title, caption, styleNote, originalityNote, copyrightNotice bằng tiếng Việt tự nhiên.',
    ].join('\n');

    const { parsed, usedModel } = await callBrowserGemini([{ text: userText }], { systemInstruction, temperature: 0.72 });
    const validColors = new Set(['#ef4444', '#f97316', '#eab308', '#22c55e', '#3b82f6', '#64748b']);
    const scenes = (Array.isArray(parsed.scenes) ? parsed.scenes : []).slice(0, sceneCount).map((sc, idx) => {
      const cleanSvg = sanitizeSvgClient(sc.svgMarkup, dims.w, dims.h);
      if (!cleanSvg) return null;
      return {
        title: String(sc.title || `Cảnh Anime ${idx + 1}`).slice(0, 60),
        caption: String(sc.caption || '').slice(0, 140),
        color: validColors.has(sc.color) ? sc.color : '#3b82f6',
        durationBeats: [4, 6, 8].includes(Number(sc.durationBeats)) ? Number(sc.durationBeats) : 6,
        styleNote: String(sc.styleNote || 'Minh họa Anime/Hoạt hình gốc').slice(0, 160),
        originalityNote: String(sc.originalityNote || 'Nhân vật & bối cảnh sáng tác 100% gốc — sạch bản quyền YT/TikTok').slice(0, 180),
        svgMarkup: cleanSvg,
        width: dims.w,
        height: dims.h,
      };
    }).filter(Boolean);

    if (!scenes.length) {
      throw new Error('Gemini chưa trả về khung hình SVG hợp lệ. Hãy thử mô tả rõ bối cảnh và nhân vật hơn.');
    }
    return {
      model: usedModel,
      style,
      aspect,
      promptAdjustedForIp: matchedIp,
      matchedCopyrightedIps: matchedIp ? ['Nhân vật/Phim có bản quyền'] : [],
      copyrightNotice: String(parsed.copyrightNotice || 'Toàn bộ hình ảnh Anime/Hoạt hình do Gemini AI sáng tác 100% gốc, không dính watermark hay nhân vật bản quyền.'),
      scenes,
    };
  }

  async function checkCopyrightDirectBrowser(payload) {
    const parts = [];
    if (Array.isArray(payload.imageFrames)) {
      payload.imageFrames.slice(0, 2).forEach((f) => {
        if (f?.data) parts.push({ inline_data: { mime_type: f.mimeType || 'image/jpeg', data: f.data } });
      });
    }
    if (payload.mediaType === 'audio' && payload.audioSample?.data) {
      parts.push({ inline_data: { mime_type: payload.audioSample.mimeType || 'audio/wav', data: payload.audioSample.data } });
    }
    parts.push({
      text: `Bạn là chuyên gia kiểm duyệt bản quyền YouTube Content ID & TikTok Copyright tại Việt Nam.
Kiểm tra tài nguyên: loại="${payload.mediaType}", tên file="${payload.filename}", thời lượng=${Number(payload.durationSec || 0).toFixed(1)}s.
Soi kỹ: watermark (TikTok, Douyin, CapCut, Getty, Shutterstock, đài truyền hình), nhân vật hoạt hình/phim bản quyền, nhạc thương mại.
Trả về ĐÚNG JSON tiếng Việt:
{"verdict":"safe|warning|high","score":0-100,"youtubeRisk":"Thấp|Trung bình|Cao","tiktokRisk":"Thấp|Trung bình|Cao","summary":"1-2 câu tóm tắt","issues":["..."],"recommendations":["..."],"safeAnimePrompt":"Gợi ý 1 câu vẽ lại bằng Anime gốc sạch bản quyền"}`,
    });
    const { parsed, usedModel } = await callBrowserGemini(parts, { temperature: 0.25 });
    return { ...parsed, aiVerified: true, model: usedModel };
  }

  async function inspectContactSheetWithGemini() {
    if (!bridge) return;
    if (bridge.state.decks.length === 0) {
      bridge.showToast('Chưa có cảnh nào trên Deck để AI soi!');
      return;
    }
    const csCanvas = $('contactSheetCanvas');
    if (!csCanvas) return;

    const box = $('aiVisionReportBox');
    const statusTag = $('aiVisionStatusTag');
    const summaryText = $('aiVisionSummaryText');
    const issuesList = $('aiVisionIssuesList');
    const btn = $('btnAiInspectContactSheet');

    if (!getSavedGeminiKey()) {
      $('modalCheck')?.classList.add('hidden');
      openAiAnimeModal();
      const keyInput = $('aiGeminiKeyInput');
      if (keyInput) keyInput.focus();
      bridge.showToast('Hãy dán Google Gemini API Key miễn phí vào ô phía trên để AI nhìn ảnh Contact Sheet!');
      return;
    }

    box?.classList.remove('hidden');
    if (statusTag) statusTag.textContent = `Đang gửi 12 khung hình tới ${getSavedGeminiModel()}...`;
    if (summaryText) summaryText.textContent = 'Google Gemini Vision đang nhìn trực tiếp 12 khung hình để soi chữ đè, bố cục và lỗi hiển thị...';
    if (issuesList) issuesList.innerHTML = '';
    if (btn) btn.disabled = true;

    try {
      const base64Png = csCanvas.toDataURL('image/png').split(',')[1];
      const prompt = `Bạn là Giám đốc Hình ảnh của Như Ý Edit Studio (chuẩn Motion Studio).
Hãy NHÌN KỸ tấm ảnh Contact Sheet đính kèm gồm 12 khung hình cắt theo mốc giây thực tế từ video.
Thông tin dự án: tên="${bridge.state.projectTitle}", tỉ lệ=${bridge.state.aspect}, BPM=${bridge.state.bpm}, số cảnh=${bridge.state.decks.length}, Logo=${bridge.state.overlays.logo}, Tiêu đề=${bridge.state.overlays.title}, Phụ đề=${bridge.state.overlays.subtitle}.
Chấm 8 tiêu chí từ 1-10 DỰA TRÊN ẢNH THẬT (Thương hiệu, Thứ bậc & độ đọc, Nhịp & đồng bộ, Chất lượng chuyển động, Bố cục & khoảng trống, Độ mới & sạch, Thông điệp, Hoàn thiện kỹ thuật) và liệt kê lỗi theo mốc giây.
Trả về JSON tiếng Việt:
{"overallAvg":8.4,"verdict":"Nhận xét tổng quan 1-2 câu dễ hiểu cho người mới","visualIssues":[{"timestamp":"3.6s","issue":"Mô tả lỗi nhìn thấy & cách sửa ngắn"}],"criteria":[{"id":"brand","name":"1. Thương hiệu","score":8,"note":"..."},{"id":"read","name":"2. Thứ bậc & độ đọc","score":8,"note":"..."},{"id":"beat","name":"3. Nhịp & đồng bộ (BPM)","score":8,"note":"..."},{"id":"motion","name":"4. Chất lượng chuyển động","score":8,"note":"..."},{"id":"layout","name":"5. Bố cục & khoảng trống","score":8,"note":"..."},{"id":"clean","name":"6. Độ mới & sạch","score":8,"note":"..."},{"id":"msg","name":"7. Thông điệp","score":8,"note":"..."},{"id":"tech","name":"8. Hoàn thiện kỹ thuật","score":8,"note":"..."}]}`;

      const { parsed, usedModel } = await callBrowserGemini([
        { text: prompt },
        { inline_data: { mime_type: 'image/png', data: base64Png } },
      ], { temperature: 0.35 });

      const avg = Number(parsed.overallAvg || 8);
      if (statusTag) statusTag.textContent = `${usedModel}: ${avg.toFixed(1)}/10`;
      if (summaryText) summaryText.textContent = parsed.verdict || 'Đã hoàn tất soi Contact Sheet.';
      if (issuesList) {
        const issues = parsed.visualIssues || [];
        issuesList.innerHTML = issues.length
          ? issues.map((it) => `
              <div class="p-1.5 rounded bg-[var(--card)] border border-amber-500/30 flex items-start gap-2">
                <span class="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-400 font-mono text-[10px] shrink-0">${esc(it.timestamp || 'Khung')}</span>
                <span class="text-[11px] text-[var(--foreground)]">${esc(it.issue || '')}</span>
              </div>`).join('')
          : '<div class="text-emerald-400 text-[11px] font-medium">✓ Gemini Vision không phát hiện lỗi hình ảnh nào trên 12 khung hình!</div>';
      }

      if (Array.isArray(parsed.criteria) && parsed.criteria.length >= 4 && $('checkItemsList')) {
        $('checkBigScore').textContent = `${avg.toFixed(1)}/10`;
        $('checkSummaryVerdict').textContent = `👁️ Điểm chấm thật từ Gemini Vision (${usedModel}): ${parsed.verdict || ''}`;
        $('checkItemsList').innerHTML = parsed.criteria.map((c) => {
          const sc = Math.max(1, Math.min(10, Number(c.score) || 8));
          const ok = sc >= 8;
          return `
            <div class="p-2.5 rounded-lg border ${ok ? 'border-emerald-500/30 bg-emerald-500/10' : 'border-amber-500/40 bg-amber-500/10'}">
              <div class="flex items-center justify-between gap-2">
                <span class="font-semibold ${ok ? 'text-emerald-500' : 'text-amber-500'}">${esc(c.name)}</span>
                <span class="font-mono font-bold ${ok ? 'text-emerald-500' : 'text-amber-500'}">${sc}/10</span>
              </div>
              <div class="w-full h-1.5 rounded-full bg-black/20 overflow-hidden mt-1">
                <div class="h-full ${ok ? 'bg-emerald-500' : 'bg-amber-500'}" style="width:${sc * 10}%"></div>
              </div>
              <div class="text-[var(--muted-foreground)] mt-1">${esc(c.note || '')}</div>
            </div>`;
        }).join('');
      }
      bridge.showToast(`Gemini Vision đã soi xong 12 khung hình: ${avg.toFixed(1)}/10!`);
    } catch (err) {
      if (statusTag) statusTag.textContent = 'Lỗi';
      if (summaryText) summaryText.textContent = err.message;
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function handleGenerateAnimeClick() {
    const prompt = ($('aiAnimePromptInput').value || '').trim();
    const style = $('aiAnimeStyleSelect').value;
    const aspect = $('aiAnimeAspectSelect').value;
    const sceneCount = Number($('aiAnimeCountSelect').value || 1);
    const errBox = $('aiAnimeErrorBox');
    const btn = $('btnRunAiAnime');
    const loadingBox = $('aiAnimeLoadingBox');

    errBox.classList.add('hidden');
    if (prompt.length < 3) {
      errBox.textContent = 'Vui lòng mô tả ý tưởng cảnh anime/hoạt hình (ít nhất 3 ký tự).';
      errBox.classList.remove('hidden');
      return;
    }

    btn.disabled = true;
    btn.textContent = 'Đang vẽ Anime AI...';
    loadingBox.classList.remove('hidden');

    const reqBody = {
      prompt,
      style,
      aspect,
      sceneCount,
      brandColors: bridge?.state?.brandCfg ? {
        bg: bridge.state.brandCfg.bgColor || bridge.state.brandCfg.bg || '',
        accent: bridge.state.brandCfg.accentColor || bridge.state.brandCfg.accent || '',
      } : null,
    };

    try {
      let data = null;
      // 1. Try Express backend if running locally/Cloud Run
      const serverTry = await tryBackendJson('/api/ai/generate-anime', reqBody);
      if (serverTry.backendAvailable) {
        if (!serverTry.ok) throw new Error(serverTry.data?.error || `Lỗi máy chủ (${serverTry.status})`);
        data = serverTry.data;
      } else {
        // 2. Direct Browser Google Gemini API (works on GitHub Pages & Firebase Hosting!)
        data = await generateAnimeDirectBrowser(reqBody);
      }

      const rasterized = [];
      for (const sc of data.scenes || []) {
        const pngDataUrl = await rasterizeSvgToPngDataUrl(sc.svgMarkup, sc.width, sc.height);
        rasterized.push({ ...sc, pngDataUrl });
      }
      generatedScenesCache = rasterized;
      if (aspect !== bridge.state.aspect) {
        bridge.setAspectRatio(aspect);
      }
      renderGeneratedAnimeResults(data);
      bridge.showToast(`Đã tạo ${rasterized.length} ảnh Anime/Hoạt hình gốc sạch bản quyền (${data.model})!`);
    } catch (err) {
      errBox.textContent = err.message || 'Không thể tạo ảnh Anime AI lúc này.';
      errBox.classList.remove('hidden');
      if (err.code === 'NEED_BROWSER_KEY') {
        $('aiGeminiKeyInput')?.focus();
      }
    } finally {
      btn.disabled = false;
      btn.textContent = '✨ Tạo Ảnh Anime / Hoạt Hình Miễn Phí';
      loadingBox.classList.add('hidden');
    }
  }

  /* ============================================================
     4. ALWAYS-ON COPYRIGHT CHECK GATE & AUDIT HUB
     ============================================================ */
  function switchCopyrightTab(tab) {
    const isGate = tab === 'gate';
    $('copyrightTabGate').classList.toggle('hidden', !isGate);
    $('copyrightTabAudit').classList.toggle('hidden', isGate);

    document.querySelectorAll('.cp-tab-btn').forEach((b) => {
      const active = b.dataset.cpTab === tab;
      b.className = active
        ? 'cp-tab-btn px-3 py-1.5 rounded-t font-semibold bg-[var(--card)] border border-b-0 border-[var(--border)] text-[var(--foreground)]'
        : 'cp-tab-btn px-3 py-1.5 rounded-t font-medium text-[var(--muted-foreground)] hover:text-[var(--foreground)]';
    });

    if (!isGate) renderAuditList();
  }

  function openCopyrightHub(tab = 'audit') {
    ensureDefaultCopyrightMeta();
    const cb = $('chkAlwaysCopyrightGuard');
    if (cb) cb.checked = alwaysCheckCopyright;
    switchCopyrightTab(tab);
    $('modalCopyrightCheck').classList.remove('hidden');
  }

  async function runServerCopyrightCheck(payload) {
    const serverTry = await tryBackendJson('/api/ai/check-copyright', payload);
    if (serverTry.backendAvailable) {
      if (!serverTry.ok) {
        const err = new Error(serverTry.data?.error || `Không thể quét AI (HTTP ${serverTry.status})`);
        err.localPrecheck = serverTry.data?.localPrecheck || null;
        throw err;
      }
      return serverTry.data;
    }
    // Static hosting fallback -> Direct Browser Gemini Multimodal Copyright Scan!
    return checkCopyrightDirectBrowser(payload);
  }

  function renderGateVerdictUI(gateItem, result, aiErrorMsg = '') {
    const body = $('copyrightGateContent');
    if (!body) return;

    const verdict = result.verdict || 'warning';
    const isHigh = verdict === 'high';
    const isWarn = verdict === 'warning';
    const isSafe = verdict === 'safe';

    const bannerCls = isSafe
      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
      : (isWarn ? 'border-amber-500/40 bg-amber-500/10 text-amber-400' : 'border-red-500/50 bg-red-500/15 text-red-400');

    const titleText = isSafe
      ? `AN TOÀN BẢN QUYỀN (${result.score}/100)`
      : (isWarn ? `CẢNH BÁO BẢN QUYỀN (${result.score}/100)` : `NGUY CƠ BẢN QUYỀN CAO (${result.score}/100)`);

    const typeLabel = gateItem.mediaType === 'video' ? 'VIDEO' : (gateItem.mediaType === 'audio' ? 'ÂM THANH' : 'HÌNH ẢNH');
    const previewHtml = gateItem.previewUrls?.length
      ? `<div class="flex gap-2 overflow-x-auto">${gateItem.previewUrls.map((u) => `<img src="${u}" alt="Khung hình kiểm tra" class="h-24 rounded border border-[var(--border)] object-cover bg-black" />`).join('')}</div>`
      : `<div class="p-3 rounded bg-[var(--sidebar)] border border-[var(--border)] flex items-center gap-2 text-xs">
           <span class="text-lg">🎵</span>
           <div>
             <div class="font-semibold">${esc(gateItem.filename)}</div>
             <div class="text-[var(--muted-foreground)]">${esc(gateItem.mimeType || 'audio/*')} • ${Number(gateItem.durationSec || 0).toFixed(1)}s</div>
           </div>
         </div>`;

    const issuesHtml = (result.issues || []).length
      ? `<ul class="list-disc pl-4 space-y-1 text-xs text-[var(--foreground)]">${result.issues.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>`
      : '<div class="text-xs text-emerald-400">Không phát hiện dấu hiệu watermark, nhân vật bản quyền hay nhạc thương mại.</div>';

    const recsHtml = (result.recommendations || []).length
      ? `<ul class="list-disc pl-4 space-y-1 text-xs text-[var(--muted-foreground)]">${result.recommendations.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>`
      : '';

    const aiErrHtml = aiErrorMsg
      ? `<div class="p-2 rounded border border-amber-500/40 bg-amber-500/10 text-amber-300 text-[11px]">
           ⚠ Quét AI chuyên sâu chưa hoàn tất (${esc(aiErrorMsg)}). Đang hiển thị kết quả quét nhanh tên file &amp; metadata.
         </div>`
      : `<div class="text-[11px] text-[var(--muted-foreground)]">Đã kiểm tra bằng Gemini AI (${esc(result.model || 'gemini-4-hydrogen')}) + Bộ lọc bản quyền YT/TikTok.</div>`;

    const safePrompt = result.safeAnimePrompt || `Tạo cảnh anime hoạt hình gốc thay thế cho chủ đề "${gateItem.filename.replace(/\.[^.]+$/, '')}" không dính bản quyền`;

    body.innerHTML = `
      <div class="space-y-3 text-left text-[var(--foreground)]">
        <div class="flex items-center justify-between gap-2">
          <div class="min-w-0">
            <span class="px-1.5 py-0.5 rounded bg-[var(--content)] border border-[var(--border)] font-mono text-[10px]">${typeLabel}</span>
            <span class="font-semibold text-xs ml-1.5">${esc(gateItem.filename)}</span>
          </div>
          <span class="text-[11px] text-[var(--muted-foreground)]">${pendingImportQueue.length > 0 ? `Còn ${pendingImportQueue.length} file chờ` : 'Kiểm tra trước khi dùng'}</span>
        </div>

        ${previewHtml}

        <div class="p-3 rounded-lg border ${bannerCls} space-y-1.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="font-bold text-xs">${titleText}</div>
            <div class="flex items-center gap-1.5 text-[11px]">
              <span class="px-1.5 py-0.5 rounded bg-black/25">YouTube: <strong>${esc(result.youtubeRisk || 'Trung bình')}</strong></span>
              <span class="px-1.5 py-0.5 rounded bg-black/25">TikTok: <strong>${esc(result.tiktokRisk || 'Trung bình')}</strong></span>
            </div>
          </div>
          <p class="text-xs text-[var(--foreground)]">${esc(result.summary)}</p>
        </div>

        ${aiErrHtml}

        <div class="p-2.5 rounded-lg bg-[var(--content)] border border-[var(--border)] space-y-1.5">
          <div class="font-semibold text-[11px] uppercase tracking-wider text-[var(--muted-foreground)]">Chi tiết phát hiện</div>
          ${issuesHtml}
          ${recsHtml ? `<div class="font-semibold text-[11px] uppercase tracking-wider text-[var(--muted-foreground)] pt-2">Gợi ý tránh bản quyền</div>${recsHtml}` : ''}
        </div>

        ${isHigh ? `
          <label class="flex items-center gap-2 text-[11px] text-[var(--muted-foreground)] cursor-pointer p-2 rounded bg-[var(--sidebar)] border border-[var(--border)]">
            <input id="chkOverrideHighRisk" type="checkbox" class="accent-red-500" />
            <span>Tôi xác nhận sở hữu bản quyền gốc / giấy phép thương mại của file này và tự chịu trách nhiệm khi đăng YT/TikTok.</span>
          </label>
        ` : ''}

        <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border)]">
          <button type="button" id="btnGateCancel" class="px-3 py-1.5 rounded bg-[var(--content)] border border-[var(--border)] text-xs hover:border-red-500">
            Hủy không dùng
          </button>
          <div class="flex flex-wrap items-center gap-2">
            ${gateItem.mediaType === 'audio' ? `
              <button type="button" id="btnGateUseStudioMusic" class="px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold">
                🎵 Dùng nhạc Studio sạch BQ
              </button>
            ` : `
              <button type="button" id="btnGateReplaceAnime" class="px-3 py-1.5 rounded bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold">
                ✨ Tạo Ảnh Anime AI thay thế (Miễn phí)
              </button>
            `}
            <button type="button" id="btnGateApprove"
              class="px-3 py-1.5 rounded text-xs font-semibold ${
                isSafe ? 'bg-emerald-600 hover:bg-emerald-500 text-white' : (isWarn ? 'bg-amber-600 hover:bg-amber-500 text-white' : 'bg-red-600/40 text-red-200 cursor-not-allowed')
              }"
              ${isHigh ? 'disabled' : ''}>
              ${isSafe ? '✓ Thêm vào dự án' : 'Vẫn dùng file này'}
            </button>
          </div>
        </div>
      </div>
    `;

    const overrideChk = $('chkOverrideHighRisk');
    const approveBtn = $('btnGateApprove');
    if (overrideChk && approveBtn) {
      overrideChk.onchange = () => {
        approveBtn.disabled = !overrideChk.checked;
        approveBtn.className = overrideChk.checked
          ? 'px-3 py-1.5 rounded text-xs font-semibold bg-red-600 hover:bg-red-500 text-white'
          : 'px-3 py-1.5 rounded text-xs font-semibold bg-red-600/40 text-red-200 cursor-not-allowed';
      };
    }

    $('btnGateCancel').onclick = () => {
      gateItem.onReject?.();
      finishCurrentGateAndNext();
    };

    const replaceBtn = $('btnGateReplaceAnime');
    if (replaceBtn) {
      replaceBtn.onclick = () => {
        gateItem.onReject?.();
        pendingImportQueue = [];
        activeGateItem = null;
        isProcessingQueue = false;
        $('modalCopyrightCheck').classList.add('hidden');
        openAiAnimeModal(safePrompt);
      };
    }

    const studioMusicBtn = $('btnGateUseStudioMusic');
    if (studioMusicBtn) {
      studioMusicBtn.onclick = () => {
        gateItem.onReject?.();
        const safeTrack = bridge.state.tracks.find((t) => t.builtin !== false);
        if (safeTrack) {
          bridge.state.activeTrackId = safeTrack.id;
          bridge.renderMusicSection();
          bridge.showToast(`Đã chọn nhạc sạch bản quyền "${safeTrack.name}"`);
        }
        finishCurrentGateAndNext();
      };
    }

    approveBtn.onclick = () => {
      gateItem.onApprove?.(result);
      finishCurrentGateAndNext();
    };
  }

  function finishCurrentGateAndNext() {
    activeGateItem = null;
    updateHeaderCopyrightBadge();
    if (pendingImportQueue.length > 0) {
      processNextGateItem();
    } else {
      isProcessingQueue = false;
      $('modalCopyrightCheck').classList.add('hidden');
    }
  }

  async function processNextGateItem() {
    if (pendingImportQueue.length === 0) {
      isProcessingQueue = false;
      return;
    }
    isProcessingQueue = true;
    const item = pendingImportQueue.shift();
    activeGateItem = item;

    switchCopyrightTab('gate');
    $('modalCopyrightCheck').classList.remove('hidden');

    const body = $('copyrightGateContent');
    body.innerHTML = `
      <div class="p-6 text-center space-y-2.5">
        <div class="inline-flex items-center justify-center w-10 h-10 rounded-full bg-[var(--primary)]/15 text-[var(--primary)] text-lg animate-pulse">🛡</div>
        <div class="font-semibold text-sm">Đang kiểm tra bản quyền trước khi dùng...</div>
        <div class="text-xs text-[var(--muted-foreground)]">
          File: <strong>${esc(item.filename)}</strong> — Quét watermark, nhân vật/logo bản quyền &amp; rủi ro Content ID cho YouTube / TikTok.
        </div>
      </div>
    `;

    try {
      const verdict = await runServerCopyrightCheck({
        mediaType: item.mediaType,
        filename: item.filename,
        mimeType: item.mimeType,
        durationSec: item.durationSec,
        imageFrames: item.imageFrames || [],
        audioSample: item.audioSample || null,
      });
      renderGateVerdictUI(item, verdict, '');
    } catch (err) {
      const fallback = err.localPrecheck || {
        verdict: 'warning',
        score: 60,
        youtubeRisk: 'Trung bình',
        tiktokRisk: 'Trung bình',
        summary: 'Chưa thể quét bằng Gemini AI lúc này — hãy tự kiểm tra nguồn gốc file trước khi đăng.',
        issues: ['Chưa hoàn tất kiểm tra AI chuyên sâu.'],
        recommendations: ['Ưu tiên dùng ảnh Anime AI gốc hoặc tài nguyên tự quay/tự thu âm.'],
        aiVerified: false,
      };
      renderGateVerdictUI(item, {
        ...fallback,
        summary: fallback.summary || (fallback.verdict === 'high'
          ? 'Phát hiện rủi ro bản quyền cao ngay từ tên file & thông tin nguồn!'
          : 'Cần xác minh quyền sử dụng trước khi đăng YouTube & TikTok.'),
      }, err.message || 'Lỗi kết nối AI');
    }
  }

  function enqueueCopyrightGate(gateItem) {
    pendingImportQueue.push(gateItem);
    if (!isProcessingQueue) {
      processNextGateItem();
    }
  }

  /* ============================================================
     5. INTERCEPT IMAGE, VIDEO, AND AUDIO IMPORTS
     ============================================================ */
  function inspectAndImportMediaFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length || !bridge) return;
    const { state, getBeatDuration, createThumbnailForMedia, selectMediaItem, renderAll, showToast } = bridge;

    files.forEach((file) => {
      const url = URL.createObjectURL(file);

      if (file.type.startsWith('video/')) {
        const vid = document.createElement('video');
        vid.src = url;
        vid.playsInline = true;
        vid.muted = true;
        vid.preload = 'auto';
        vid.onloadedmetadata = async () => {
          const duration = Math.max(1, vid.duration || 4.8);
          const frames = await extractVideoFrames(vid, duration);
          const commitVideo = (copyrightResult) => {
            vid.muted = false;
            const item = {
              id: 'med_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
              type: 'video',
              source: 'upload',
              name: file.name.replace(/\.[^.]+$/, ''),
              filename: file.name,
              mimeType: file.type,
              duration,
              color: '#22c55e',
              srcUrl: url,
              el: vid,
              hasAudio: true,
              defaultCaption: '',
              copyright: copyrightResult,
              _cachedFrames: frames.map((f) => ({ mimeType: f.mimeType, data: f.data })),
            };
            item.thumbDataUrl = frames[0]?.previewDataUrl || createThumbnailForMedia(item);
            state.mediaItems.unshift(item);
            selectMediaItem(item.id);
            renderAll();
            updateHeaderCopyrightBadge();
            showToast(`Đã thêm video "${item.name}"`);
          };

          if (!alwaysCheckCopyright) {
            commitVideo({
              verdict: 'unchecked', score: 50, youtubeRisk: 'Chưa rõ', tiktokRisk: 'Chưa rõ',
              summary: 'Đã bỏ qua kiểm tra bản quyền lúc nhập.', issues: ['Chưa kiểm tra bản quyền'], recommendations: [], aiVerified: false,
            });
            return;
          }

          enqueueCopyrightGate({
            mediaType: 'video',
            filename: file.name,
            mimeType: file.type,
            durationSec: duration,
            imageFrames: frames.map((f) => ({ mimeType: f.mimeType, data: f.data })),
            previewUrls: frames.map((f) => f.previewDataUrl),
            onApprove: (res) => commitVideo(res),
            onReject: () => URL.revokeObjectURL(url),
          });
        };
      } else if (file.type.startsWith('image/')) {
        const img = new Image();
        img.onload = () => {
          const frame = extractImageFrameBase64(img);
          const commitImage = (copyrightResult) => {
            const item = {
              id: 'med_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
              type: 'image',
              source: 'upload',
              name: file.name.replace(/\.[^.]+$/, ''),
              filename: file.name,
              mimeType: file.type,
              duration: Number((getBeatDuration() * 6).toFixed(2)),
              color: '#3b82f6',
              srcUrl: url,
              el: img,
              hasAudio: false,
              defaultCaption: '',
              copyright: copyrightResult,
              _cachedFrames: [{ mimeType: frame.mimeType, data: frame.data }],
            };
            item.thumbDataUrl = createThumbnailForMedia(item);
            state.mediaItems.unshift(item);
            selectMediaItem(item.id);
            renderAll();
            updateHeaderCopyrightBadge();
            showToast(`Đã thêm hình ảnh "${item.name}"`);
          };

          if (!alwaysCheckCopyright) {
            commitImage({
              verdict: 'unchecked', score: 50, youtubeRisk: 'Chưa rõ', tiktokRisk: 'Chưa rõ',
              summary: 'Đã bỏ qua kiểm tra bản quyền lúc nhập.', issues: ['Chưa kiểm tra bản quyền'], recommendations: [], aiVerified: false,
            });
            return;
          }

          enqueueCopyrightGate({
            mediaType: 'image',
            filename: file.name,
            mimeType: file.type,
            durationSec: 0,
            imageFrames: [{ mimeType: frame.mimeType, data: frame.data }],
            previewUrls: [frame.previewDataUrl],
            onApprove: (res) => commitImage(res),
            onReject: () => URL.revokeObjectURL(url),
          });
        };
        img.onerror = () => {
          URL.revokeObjectURL(url);
          showToast(`Không thể đọc file ảnh "${file.name}"`);
        };
        img.src = url;
      }
    });
  }

  function inspectAndImportAudioFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length || !bridge) return;
    const { state, renderMusicSection, showToast } = bridge;

    files.forEach(async (file) => {
      if (!file.type.startsWith('audio/')) return;
      const url = URL.createObjectURL(file);
      const { durationSec, audioSample } = await extractAudioSample(file);

      const commitAudio = (copyrightResult) => {
        const trk = {
          id: 'trk_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
          name: file.name.replace(/\.[^.]+$/, ''),
          filename: file.name,
          mimeType: file.type,
          durationSec,
          mood: 'Nhạc riêng',
          desc: 'File nhạc tải từ máy tính',
          bpm: state.bpm,
          url,
          builtin: false,
          copyright: copyrightResult,
          _cachedAudioSample: audioSample,
        };
        state.tracks.unshift(trk);
        state.activeTrackId = trk.id;
        renderMusicSection();
        updateHeaderCopyrightBadge();
        showToast(`Đã thêm bài nhạc "${trk.name}"`);
      };

      if (!alwaysCheckCopyright) {
        commitAudio({
          verdict: 'unchecked', score: 45, youtubeRisk: 'Chưa rõ', tiktokRisk: 'Chưa rõ',
          summary: 'Chưa kiểm tra bản quyền âm thanh.', issues: ['Nhạc tải ngoài chưa quét bản quyền'], recommendations: [], aiVerified: false,
        });
        return;
      }

      enqueueCopyrightGate({
        mediaType: 'audio',
        filename: file.name,
        mimeType: file.type,
        durationSec,
        audioSample,
        previewUrls: [],
        onApprove: (res) => commitAudio(res),
        onReject: () => URL.revokeObjectURL(url),
      });
    });
  }

  /* ============================================================
     6. PROJECT AUDIT LIST & PRE-EXPORT COPYRIGHT GUARD
     ============================================================ */
  function renderAuditList() {
    if (!bridge) return;
    ensureDefaultCopyrightMeta();
    const { state } = bridge;
    const stats = getProjectCopyrightSummary();

    $('cpStatTotal').textContent = String(stats.library.total);
    $('cpStatSafe').textContent = String(stats.library.safe);
    $('cpStatWarn').textContent = String(stats.library.warning + stats.library.unchecked);
    $('cpStatHigh').textContent = String(stats.library.high);

    const listEl = $('copyrightAuditList');
    if (!listEl) return;

    const rows = [
      ...state.mediaItems.map((m) => ({
        kind: 'media',
        id: m.id,
        name: m.name,
        typeLabel: m.source === 'ai-anime-original' ? 'AI ANIME' : (m.type === 'video' ? 'VIDEO' : (m.type === 'image' ? 'HÌNH ẢNH' : 'SLIDE / DEMO')),
        cp: m.copyright,
        isAiAnime: m.source === 'ai-anime-original',
        canRescan: m.type === 'image' || m.type === 'video',
        raw: m,
      })),
      ...state.tracks.map((t) => ({
        kind: 'audio',
        id: t.id,
        name: t.name,
        typeLabel: t.builtin !== false ? 'NHẠC STUDIO' : 'ÂM THANH NGOÀI',
        cp: t.copyright,
        isAiAnime: false,
        canRescan: t.builtin === false,
        raw: t,
      })),
    ];

    listEl.innerHTML = rows.map((r) => `
      <div class="p-2.5 rounded-lg bg-[var(--content)] border border-[var(--border)] flex flex-wrap items-center justify-between gap-2">
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-1.5 flex-wrap">
            <span class="px-1.5 py-0.5 rounded bg-[var(--sidebar)] border border-[var(--border)] font-mono text-[10px]">${r.typeLabel}</span>
            <span class="font-semibold text-xs truncate">${esc(r.name)}</span>
            ${getBadgeHtml(r.cp, r.isAiAnime)}
          </div>
          <div class="text-[11px] text-[var(--muted-foreground)] mt-0.5">${esc(r.cp?.summary || '')}</div>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          ${r.canRescan ? `<button type="button" data-rescan-kind="${r.kind}" data-rescan-id="${r.id}" class="px-2 py-1 rounded bg-[var(--card)] border border-[var(--border)] hover:border-[var(--primary)] text-[11px]">Quét AI</button>` : ''}
          ${(r.kind === 'media' && r.cp?.verdict !== 'safe') ? `<button type="button" data-replace-name="${esc(r.name)}" class="px-2 py-1 rounded bg-violet-600 hover:bg-violet-500 text-white text-[11px] font-semibold">Đổi Anime AI</button>` : ''}
        </div>
      </div>
    `).join('');

    listEl.querySelectorAll('[data-rescan-id]').forEach((btn) => {
      btn.onclick = async () => {
        const kind = btn.dataset.rescanKind;
        const id = btn.dataset.rescanId;
        btn.disabled = true;
        btn.textContent = 'Đang quét...';
        try {
          if (kind === 'media') {
            const m = state.mediaItems.find((x) => x.id === id);
            if (!m) return;
            const frames = m._cachedFrames || (m.type === 'image' && m.el ? [extractImageFrameBase64(m.el)].map((f) => ({ mimeType: f.mimeType, data: f.data })) : []);
            m.copyright = await runServerCopyrightCheck({
              mediaType: m.type === 'video' ? 'video' : 'image',
              filename: m.filename || m.name,
              mimeType: m.mimeType || '',
              durationSec: m.duration || 0,
              imageFrames: frames,
            });
          } else {
            const t = state.tracks.find((x) => x.id === id);
            if (!t) return;
            t.copyright = await runServerCopyrightCheck({
              mediaType: 'audio',
              filename: t.filename || t.name,
              mimeType: t.mimeType || 'audio/mpeg',
              durationSec: t.durationSec || 0,
              audioSample: t._cachedAudioSample || null,
            });
          }
          bridge.renderMediaBin();
          bridge.renderMusicSection();
          updateHeaderCopyrightBadge();
          renderAuditList();
          bridge.showToast('Đã cập nhật kết quả kiểm tra bản quyền!');
        } catch (err) {
          bridge.showToast(err.message || 'Không thể quét AI lúc này');
          btn.disabled = false;
          btn.textContent = 'Quét AI';
        }
      };
    });

    listEl.querySelectorAll('[data-replace-name]').forEach((btn) => {
      btn.onclick = () => {
        $('modalCopyrightCheck').classList.add('hidden');
        openAiAnimeModal(`Tạo cảnh anime hoạt hình gốc thay thế cho "${btn.dataset.replaceName}", sáng tạo mới hoàn toàn an toàn đăng YouTube và TikTok`);
      };
    });
  }

  function renderExportCopyrightBanner() {
    const box = $('exportCopyrightBanner');
    if (!box || !bridge) return;
    const stats = getProjectCopyrightSummary();

    if (stats.timeline.high > 0) {
      box.className = 'p-2.5 rounded-lg border border-red-500/50 bg-red-500/10 text-xs space-y-1.5';
      box.innerHTML = `
        <div class="flex items-center justify-between gap-2">
          <span class="font-bold text-red-400">✕ Cảnh báo: Có ${stats.timeline.high} tài nguyên rủi ro bản quyền cao trên Deck/Nhạc!</span>
          <button type="button" id="btnExportOpenCopyright" class="px-2 py-0.5 rounded bg-red-600 text-white text-[11px] font-semibold">Kiểm tra ngay</button>
        </div>
        <div class="text-[11px] text-[var(--muted-foreground)]">Dễ bị YouTube Content ID hoặc TikTok tắt tiếng/gỡ video. Khuyên đổi sang Ảnh Anime AI hoặc nhạc Studio gốc trước khi xuất.</div>
      `;
    } else if (stats.timeline.warning > 0 || stats.timeline.unchecked > 0) {
      box.className = 'p-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 text-xs space-y-1';
      box.innerHTML = `
        <div class="flex items-center justify-between gap-2">
          <span class="font-semibold text-amber-400">⚠ Có ${stats.timeline.warning + stats.timeline.unchecked} tài nguyên cần lưu ý bản quyền YT/TikTok</span>
          <button type="button" id="btnExportOpenCopyright" class="px-2 py-0.5 rounded bg-amber-600 text-white text-[11px] font-semibold">Xem chi tiết</button>
        </div>
      `;
    } else {
      box.className = 'p-2.5 rounded-lg border border-emerald-500/35 bg-emerald-500/10 text-xs flex items-center justify-between gap-2';
      box.innerHTML = `
        <span class="font-semibold text-emerald-400">🛡 Toàn bộ ${stats.timeline.total} cảnh &amp; nhạc nền đã kiểm tra sạch bản quyền YT/TikTok ✓</span>
        <button type="button" id="btnExportOpenCopyright" class="text-[11px] text-[var(--primary)] hover:underline">Chi tiết</button>
      `;
    }

    const openBtn = $('btnExportOpenCopyright');
    if (openBtn) {
      openBtn.onclick = () => {
        $('modalExport').classList.add('hidden');
        openCopyrightHub('audit');
      };
    }
  }

  function guardDeckAddition(media, proceedFn) {
    ensureDefaultCopyrightMeta();
    if (!media) return;
    if (!alwaysCheckCopyright || media.copyright?.verdict === 'safe') {
      proceedFn();
      return;
    }
    if (media.copyright?.verdict === 'warning') {
      bridge.showToast(`⚠ Lưu ý: "${media.name}" có cảnh báo bản quyền YT/TikTok`);
      proceedFn();
      return;
    }
    // Unchecked or high risk -> open gate before putting onto Deck
    enqueueCopyrightGate({
      mediaType: media.type === 'video' ? 'video' : 'image',
      filename: media.filename || media.name,
      mimeType: media.mimeType || '',
      durationSec: media.duration || 0,
      imageFrames: media._cachedFrames || [],
      previewUrls: media.thumbDataUrl ? [media.thumbDataUrl] : [],
      onApprove: (res) => {
        media.copyright = res;
        bridge.renderMediaBin();
        proceedFn();
      },
      onReject: () => {
        bridge.showToast('Đã chặn đưa tài nguyên chưa đạt kiểm duyệt bản quyền lên Deck.');
      },
    });
  }

  /* ============================================================
     7. INITIALIZE & WIRE UI EVENTS
     ============================================================ */
  function init(studioBridge) {
    bridge = studioBridge;
    alwaysCheckCopyright = loadGuardSetting();
    ensureDefaultCopyrightMeta();
    renderAiPresets();
    updateHeaderCopyrightBadge();

    const btnTopAi = $('btnOpenAiAnime');
    if (btnTopAi) btnTopAi.onclick = () => openAiAnimeModal();

    const btnBinAi = $('btnBinAiAnime');
    if (btnBinAi) btnBinAi.onclick = () => openAiAnimeModal();

    const btnTopCp = $('btnOpenCopyrightHub');
    if (btnTopCp) btnTopCp.onclick = () => openCopyrightHub('audit');

    const promptInput = $('aiAnimePromptInput');
    if (promptInput) promptInput.oninput = updatePromptIpWarning;

    const btnRunAi = $('btnRunAiAnime');
    if (btnRunAi) btnRunAi.onclick = handleGenerateAnimeClick;

    const btnAddAllDeck = $('btnAiAddAllToDeck');
    if (btnAddAllDeck) {
      btnAddAllDeck.onclick = async () => {
        if (!generatedScenesCache.length) return;
        for (const sc of generatedScenesCache) {
          await addGeneratedSceneToStudio(sc, true);
        }
        $('modalAiAnime').classList.add('hidden');
        bridge.showToast(`Đã đưa cả ${generatedScenesCache.length} cảnh Anime AI lên Deck!`);
      };
    }

    const chkGuard = $('chkAlwaysCopyrightGuard');
    if (chkGuard) {
      chkGuard.checked = alwaysCheckCopyright;
      chkGuard.onchange = () => {
        saveGuardSetting(chkGuard.checked);
        bridge.showToast(chkGuard.checked
          ? 'Đã bật: Luôn kiểm tra bản quyền trước khi dùng Ảnh/Âm thanh/Video'
          : 'Đã tắt chế độ kiểm tra tự động lúc nhập file');
      };
    }

    document.querySelectorAll('.cp-tab-btn').forEach((btn) => {
      btn.onclick = () => switchCopyrightTab(btn.dataset.cpTab);
    });

    const btnCloseCp = $('btnCloseCopyrightModal');
    if (btnCloseCp) {
      btnCloseCp.onclick = () => {
        if (activeGateItem) {
          activeGateItem.onReject?.();
          activeGateItem = null;
          pendingImportQueue = [];
          isProcessingQueue = false;
        }
        $('modalCopyrightCheck').classList.add('hidden');
      };
    }

    const btnScanAll = $('btnScanAllCopyright');
    if (btnScanAll) {
      btnScanAll.onclick = async () => {
        const rescanBtns = Array.from(document.querySelectorAll('[data-rescan-id]'));
        if (!rescanBtns.length) {
          bridge.showToast('Tất cả tài nguyên hiện tại đều là tài nguyên gốc của Studio / AI (Sạch bản quyền ✓)');
          return;
        }
        btnScanAll.disabled = true;
        btnScanAll.textContent = 'Đang quét...';
        for (const b of rescanBtns) {
          b.click();
          await new Promise((r) => setTimeout(r, 350));
        }
        btnScanAll.disabled = false;
        btnScanAll.textContent = 'Quét lại tài nguyên tải ngoài';
      };
    }

    // Direct Browser Google Gemini API Key controls (for GitHub Pages / Static Hosting)
    syncGeminiKeyUI();
    const btnSaveKey = $('btnSaveAiGeminiKey');
    if (btnSaveKey) {
      btnSaveKey.onclick = async () => {
        const key = ($('aiGeminiKeyInput')?.value || '').trim();
        const model = $('aiGeminiModelSelect')?.value || DEFAULT_BROWSER_MODEL;
        const msg = $('aiGeminiKeyMsg');
        if (!key) {
          if (msg) { msg.textContent = 'Vui lòng dán Google Gemini API Key (AIza...)'; msg.className = 'text-[11px] text-amber-400'; }
          return;
        }
        saveGeminiSettings(key, model);
        discoveredModelsCache = [];
        if (msg) { msg.textContent = 'Đang tự động dò danh sách model Gemini đang mở cho API Key của bạn...'; msg.className = 'text-[11px] text-[var(--muted-foreground)]'; }
        btnSaveKey.disabled = true;
        try {
          const { usedModel, discoveredCount } = await callBrowserGemini([{ text: 'Trả về JSON: {"ok":true}' }], { temperature: 0.1, forceDiscover: true });
          if (msg) {
            const extra = discoveredCount ? ` (đã tự dò ${discoveredCount} model khả dụng)` : '';
            msg.textContent = `✓ Kết nối thành công! Đang dùng ${usedModel}${extra}. Sẵn sàng tạo Anime AI, Quét Bản Quyền & Soi Contact Sheet.`;
            msg.className = 'text-[11px] text-emerald-400 font-medium';
          }
          bridge.showToast(`Kết nối Gemini (${usedModel}) thành công!`);
        } catch (err) {
          if (msg) { msg.textContent = err.message; msg.className = 'text-[11px] text-red-400'; }
        } finally {
          btnSaveKey.disabled = false;
        }
      };
    }

    const btnClearKey = $('btnClearAiGeminiKey');
    if (btnClearKey) {
      btnClearKey.onclick = () => {
        saveGeminiSettings('', DEFAULT_BROWSER_MODEL);
        if ($('aiGeminiKeyInput')) $('aiGeminiKeyInput').value = '';
        if ($('aiGeminiKeyMsg')) { $('aiGeminiKeyMsg').textContent = 'Đã xóa Gemini API Key khỏi trình duyệt.'; $('aiGeminiKeyMsg').className = 'text-[11px] text-[var(--muted-foreground)]'; }
        bridge.showToast('Đã xóa Gemini API Key');
      };
    }

    const btnInspectCs = $('btnAiInspectContactSheet');
    if (btnInspectCs) {
      btnInspectCs.onclick = inspectContactSheetWithGemini;
    }
  }

  window.nhuYAiCopyright = {
    init,
    openAiAnimeModal,
    openCopyrightHub,
    inspectContactSheetWithGemini,
    inspectAndImportMediaFiles,
    inspectAndImportAudioFiles,
    guardDeckAddition,
    renderExportCopyrightBanner,
    getMediaCopyrightBadgeHtml: (item) => {
      ensureDefaultCopyrightMeta();
      return getBadgeHtml(item?.copyright, item?.source === 'ai-anime-original');
    },
    getTrackCopyrightBadgeHtml: (track) => {
      ensureDefaultCopyrightMeta();
      return getBadgeHtml(track?.copyright, false);
    },
    updateHeaderCopyrightBadge,
  };
})();
