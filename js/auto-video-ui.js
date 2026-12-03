/**
 * Như Ý Edit Studio — UI Controller cho chức năng "Tự Động Làm Video Hoàn Chỉnh" & "Tải Model Voice"
 * Kết nối sạch sẽ giữa index.html, js/gemini-video-pipeline.js, js/voice-studio.js và js/auto-video-composer.js.
 *
 * Hỗ trợ đầy đủ cơ chế giữ nguyên 1 model duy nhất + trạng thái `waiting` / `paused` (`canResume: true`) / `resumed`
 * khi gặp quá tải tạm thời (high demand / 429 / 503), không làm mất các cảnh đã hoàn thành.
 */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  let bridge = null;
  let activeAbortCtrl = null;
  let lastGeneratedScenes = [];
  let lastResultBlobUrl = null;
  let customMusicFile = null;
  let activeJobSession = null;

  function esc(str) {
    return String(str || '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }

  function formatClock(isoStr) {
    if (!isoStr) return '';
    try {
      return new Date(isoStr).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch {
      return isoStr;
    }
  }

  function getSelectedSourceMode() {
    const active = document.querySelector('.av-source-btn[data-active="true"]');
    return active ? active.dataset.avSource : 'prompt';
  }

  function setSourceMode(mode) {
    document.querySelectorAll('.av-source-btn').forEach((b) => {
      const isAct = b.dataset.avSource === mode;
      b.dataset.active = isAct ? 'true' : 'false';
      b.className = isAct
        ? 'av-source-btn flex-1 py-1.5 px-2.5 rounded-md text-xs font-semibold bg-[var(--primary)] text-[var(--primary-foreground)] transition'
        : 'av-source-btn flex-1 py-1.5 px-2.5 rounded-md text-xs font-medium bg-[var(--content)] text-[var(--muted-foreground)] border border-[var(--border)] hover:border-[var(--primary)] transition';
    });
    $('avPromptSection')?.classList.toggle('hidden', mode !== 'prompt');
    $('avDeckSection')?.classList.toggle('hidden', mode !== 'deck');
    refreshDeckSummary();
  }

  function refreshDeckSummary() {
    const box = $('avDeckSummary');
    if (!box || !bridge) return;
    const decks = bridge.state.decks || [];
    if (!decks.length) {
      box.innerHTML = '<span class="text-amber-400">Chưa có cảnh nào trên Deck. Hãy chuyển sang chế độ "Từ ý tưởng AI" hoặc thêm ảnh/video vào Deck trước!</span>';
      return;
    }
    const itemsHtml = decks.map((d, i) => `
      <span class="px-2 py-0.5 rounded bg-[var(--card)] border border-[var(--border)] text-[11px]">
        ${i + 1}. ${esc(d.name)} (${Math.max(1, ((d.trimEnd || 4) - (d.trimStart || 0)) / (d.speed || 1)).toFixed(1)}s)
      </span>`).join('');
    box.innerHTML = `
      <div class="font-semibold text-emerald-400 mb-1.5">Sẵn sàng dựng video từ ${decks.length} cảnh đang có trên Deck:</div>
      <div class="flex flex-wrap gap-1">${itemsHtml}</div>`;
  }

  function syncVoiceUI() {
    const vs = window.nhuYVoiceStudio;
    if (!vs) return;
    const cfg = vs.getVoiceSettings();
    const engSel = $('avVoiceEngineSelect');
    const gSel = $('avGeminiVoiceSelect');
    if (engSel && !engSel.dataset.touched) engSel.value = cfg.engine;
    if (gSel) {
      if (!gSel.options.length) {
        gSel.innerHTML = vs.GEMINI_VOICES.map((v) => `<option value="${v.id}">${esc(v.label)}</option>`).join('');
      }
      gSel.value = cfg.geminiVoice;
    }

    const curEngine = engSel ? engSel.value : cfg.engine;
    $('avGeminiVoiceWrap')?.classList.toggle('hidden', curEngine !== 'gemini-tts');
    $('avOfflineModelWrap')?.classList.toggle('hidden', curEngine !== 'offline-mms');

    const badge = $('avOfflineModelBadge');
    if (badge) {
      const ready = vs.isOfflineLoadedInMemory() || cfg.offlineReady;
      badge.textContent = ready ? 'Đã tải sẵn trong trình duyệt ✓' : 'Chưa tải model (~40–80MB)';
      badge.className = ready
        ? 'px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-400 font-mono text-[10px] font-semibold'
        : 'px-2 py-0.5 rounded bg-amber-500/20 text-amber-400 font-mono text-[10px] font-semibold';
    }
  }

  function setProgressUI(pct, text) {
    const bar = $('avProgressBar');
    const pctEl = $('avProgressPct');
    const txtEl = $('avProgressText');
    if (bar) bar.style.width = `${Math.max(0, Math.min(100, pct))}%`;
    if (pctEl) pctEl.textContent = `${Math.round(pct)}%`;
    if (txtEl) txtEl.textContent = text || '';
  }

  function setPinnedModelBadge(modelName) {
    const el = $('avPinnedModelBadge');
    if (!el) return;
    if (modelName) {
      el.textContent = `Model cố định: ${modelName}`;
      el.classList.remove('hidden');
    } else {
      el.classList.add('hidden');
    }
  }

  function setWaitBanner(mode, html) {
    const banner = $('avWaitBanner');
    if (!banner) return;
    if (!mode || !html) {
      banner.classList.add('hidden');
      banner.innerHTML = '';
      return;
    }
    if (mode === 'waiting') {
      banner.className = 'p-2.5 rounded-lg border border-amber-500/45 bg-amber-500/10 text-amber-300 text-[11px] leading-relaxed';
    } else if (mode === 'paused') {
      banner.className = 'p-2.5 rounded-lg border border-orange-500/50 bg-orange-500/15 text-orange-300 text-[11px] leading-relaxed';
    } else if (mode === 'resumed') {
      banner.className = 'p-2.5 rounded-lg border border-emerald-500/45 bg-emerald-500/10 text-emerald-300 text-[11px] leading-relaxed';
    }
    banner.innerHTML = html;
    banner.classList.remove('hidden');
  }

  function isSceneCompleted(sc) {
    return sc && (sc._status === 'video' || sc._status === 'image' || sc._status === 'deck');
  }

  function renderSceneCardsProgress(scenes) {
    const wrap = $('avSceneStatusList');
    if (!wrap) return;
    wrap.innerHTML = scenes.map((sc, idx) => {
      let tag = '<span class="px-1.5 py-0.5 rounded bg-[var(--card)] text-[var(--muted-foreground)] font-mono text-[10px]">Chờ</span>';
      let extraLine = '';

      if (sc._status === 'video') {
        tag = '<span class="px-1.5 py-0.5 rounded bg-violet-500/20 text-violet-300 font-mono text-[10px]">Video AI ✓</span>';
      } else if (sc._status === 'image') {
        tag = '<span class="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-400 font-mono text-[10px]">Ảnh AI + Ken Burns ✓</span>';
      } else if (sc._status === 'deck') {
        tag = '<span class="px-1.5 py-0.5 rounded bg-blue-500/20 text-blue-400 font-mono text-[10px]">Từ Deck ✓</span>';
      } else if (sc._status === 'waiting') {
        const wi = sc._waitInfo || {};
        tag = `<span class="px-1.5 py-0.5 rounded bg-amber-500/25 text-amber-300 font-mono text-[10px] animate-pulse">⏳ Waiting (${wi.attempt || 1}/${wi.maxRetries || 5})</span>`;
        extraLine = `<div class="text-[10px] text-amber-300/90 mt-0.5">Chờ ${wi.waitSeconds || '?'}s • thử lại lúc ${esc(formatClock(wi.nextRetryAt))} • giữ model ${esc(wi.model || '')}</div>`;
      } else if (sc._status === 'paused') {
        tag = '<span class="px-1.5 py-0.5 rounded bg-orange-500/25 text-orange-300 font-mono text-[10px] font-semibold">⏸ Paused (Resume)</span>';
        extraLine = `<div class="text-[10px] text-orange-300/90 mt-0.5">Tạm dừng do quá tải — bấm Resume để chạy tiếp ngay cảnh này</div>`;
      } else if (sc._status === 'working') {
        tag = '<span class="px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300 font-mono text-[10px] animate-pulse">Đang tạo...</span>';
      }

      return `
        <div class="p-2 rounded bg-[var(--card)] border ${sc._status === 'waiting' ? 'border-amber-500/50' : (sc._status === 'paused' ? 'border-orange-500/50' : 'border-[var(--border)]')} flex items-center justify-between gap-2 text-[11px]">
          <div class="min-w-0">
            <div class="font-semibold truncate">${idx + 1}. ${esc(sc.title || sc.name || 'Cảnh')} <span class="font-mono text-[var(--muted-foreground)]">(${Number(sc.durationSec || 4.5).toFixed(1)}s)</span></div>
            <div class="text-[var(--muted-foreground)] truncate">${esc(sc.caption || sc.narration || '')}</div>
            ${extraLine}
          </div>
          <div class="shrink-0">${tag}</div>
        </div>`;
    }).join('');
  }

  /**
   * Thu thập các cảnh đang có trên Deck thành danh sách chuẩn cho Auto Video Composer.
   */
  function collectScenesFromCurrentDeck() {
    if (!bridge) return [];
    const { state, createThumbnailForMedia } = bridge;
    const motions = ['zoom-in', 'pan-right', 'zoom-out', 'pan-left'];

    return state.decks.map((d, idx) => {
      const media = state.mediaItems.find((m) => m.id === d.mediaId);
      const dur = Math.max(1.5, ((d.trimEnd || 4) - (d.trimStart || 0)) / (d.speed || 1));

      let imageUrl = null;
      let videoUrl = null;
      let el = null;

      if (media?.type === 'video' && media.srcUrl) {
        videoUrl = media.srcUrl;
      } else if (media?.type === 'image' && media.el) {
        el = media.el;
      } else if (media) {
        const snap = document.createElement('canvas');
        const dims = window.nhuYGeminiVideoPipeline?.ASPECT_DIMS[state.aspect] || { w: 1280, h: 720 };
        snap.width = dims.w; snap.height = dims.h;
        if (typeof bridge.drawSceneToCanvas === 'function') {
          bridge.drawSceneToCanvas(snap.getContext('2d'), dims.w, dims.h, d, 1.2);
          imageUrl = snap.toDataURL('image/png');
        } else {
          imageUrl = media.thumbDataUrl || createThumbnailForMedia(media);
        }
      }

      return {
        index: idx + 1,
        title: d.name || `Cảnh ${idx + 1}`,
        durationSec: dur,
        cameraMotion: motions[idx % motions.length],
        caption: d.caption || '',
        narration: d.caption || media?.slideData?.heading || '',
        imageUrl,
        videoUrl,
        el,
        _status: 'deck',
      };
    });
  }

  async function runAutoVideoPipeline(isResume = false) {
    const pipeline = window.nhuYGeminiVideoPipeline;
    const composer = window.nhuYAutoVideoComposer;
    if (!pipeline || !composer) {
      bridge?.showToast('Thiếu module Auto Video — hãy tải lại trang (Ctrl+F5).');
      return;
    }

    const canActuallyResume = Boolean(isResume && activeJobSession && activeJobSession.canResume);
    const mode = canActuallyResume ? activeJobSession.mode : getSelectedSourceMode();
    const aspect = canActuallyResume ? activeJobSession.aspect : ($('avAspectSelect').value || '16:9');
    const musicMode = $('avMusicModeSelect').value || 'ambient';
    const voiceEngine = $('avVoiceEngineSelect').value || 'none';
    const geminiVoice = $('avGeminiVoiceSelect')?.value || 'Aoede';
    const showSubtitles = Boolean($('avShowSubtitlesChk')?.checked);
    const useVideoModel = Boolean($('avUseGeminiVideoChk')?.checked);
    const maxRetries = Math.max(0, Math.min(20, Number($('avMaxRetriesInput')?.value ?? pipeline.DEFAULT_MAX_RETRIES) || 0));
    const retryDelaysSec = ($('avRetryDelaysInput')?.value || '5,10,20,30,45').trim();
    const apiKey = pipeline.getApiKey();

    window.nhuYVoiceStudio?.saveVoiceSettings({ engine: voiceEngine, geminiVoice });

    const errBox = $('avErrorBox');
    errBox.classList.add('hidden');
    $('avResultBox').classList.add('hidden');
    $('btnResumeAutoVideo')?.classList.add('hidden');

    let workingScenes = [];
    let projectName = bridge?.state?.projectTitle || 'nhu-y-auto-video';
    let musicMood = 'chill';

    if (!canActuallyResume) {
      if (mode === 'deck') {
        workingScenes = collectScenesFromCurrentDeck();
        if (!workingScenes.length) {
          errBox.textContent = 'Deck hiện đang trống! Hãy chọn "Từ ý tưởng AI" hoặc đưa ít nhất 1 cảnh lên Deck.';
          errBox.classList.remove('hidden');
          return;
        }
      } else {
        const prompt = ($('avPromptInput').value || '').trim();
        if (prompt.length < 4) {
          errBox.textContent = 'Vui lòng nhập ý tưởng video (ít nhất 4 ký tự) để AI lên kịch bản phân cảnh.';
          errBox.classList.remove('hidden');
          return;
        }
        if (!apiKey || apiKey.length < 10) {
          errBox.innerHTML = 'Chưa có Google Gemini API Key. Hãy bấm <strong>✨ AI Anime</strong> dán API Key miễn phí trước (hoặc chuyển sang chế độ <strong>Từ cảnh trên Deck</strong> để dựng ngay không cần API key).';
          errBox.classList.remove('hidden');
          return;
        }
      }
      activeJobSession = {
        mode,
        prompt: ($('avPromptInput')?.value || '').trim(),
        style: $('avStyleSelect')?.value || 'anime',
        aspect,
        sceneCount: Number($('avSceneCountSelect')?.value || 4),
        pinnedModel: '',
        storyboard: null,
        scenes: workingScenes,
        projectName,
        musicMood,
        lastRefBase64: null,
        canResume: false,
        status: 'running',
      };
    } else {
      workingScenes = activeJobSession.scenes || [];
      projectName = activeJobSession.projectName || projectName;
      musicMood = activeJobSession.musicMood || musicMood;
      activeJobSession.status = 'running';
      activeJobSession.canResume = false;
      const doneCount = workingScenes.filter(isSceneCompleted).length;
      setWaitBanner(
        'resumed',
        `▶ <strong>Đã tiếp tục (Resumed)</strong> trên đúng model cố định <code>${esc(activeJobSession.pinnedModel || pipeline.DEFAULT_PINNED_MODEL)}</code> — giữ nguyên <strong>${doneCount}/${workingScenes.length}</strong> cảnh đã hoàn thành.`
      );
      bridge?.showToast(`▶ Đang chạy tiếp từ cảnh đang dở (giữ nguyên ${doneCount} cảnh đã xong)...`);
    }

    activeAbortCtrl = new AbortController();
    $('avProgressWrap').classList.remove('hidden');
    $('btnStartAutoVideo').disabled = true;
    $('btnCancelAutoVideo').classList.remove('hidden');
    if (!canActuallyResume) {
      setWaitBanner(null, '');
      setProgressUI(3, 'Khởi động dây chuyền Tự Động Làm Video...');
    }

    let currentSceneIdx = -1;

    try {
      // BƯỚC 1 & 2: Nếu dựng từ Prompt -> Ghim đúng 1 model, lên kịch bản & tạo từng cảnh (có waiting/retry/resume)
      if (mode === 'prompt') {
        const pinnedModel = activeJobSession.pinnedModel
          || await pipeline.resolvePinnedTextModel(apiKey);
        activeJobSession.pinnedModel = pinnedModel;
        setPinnedModelBadge(pinnedModel);

        // Bước 1: Chỉ chạy lập kịch bản nếu chưa có storyboard (tránh làm lại khi Resume)
        if (!activeJobSession.storyboard) {
          setProgressUI(8, `Bước 1/3: Gemini (${pinnedModel}) đang viết kịch bản phân cảnh, nhân vật & lời dẫn...`);
          const storyboard = await pipeline.generateCohesiveStoryboard({
            prompt: activeJobSession.prompt,
            aspect: activeJobSession.aspect,
            sceneCount: activeJobSession.sceneCount,
            style: activeJobSession.style,
            apiKey,
            pinnedModel,
            maxRetries,
            retryDelaysSec,
            signal: activeAbortCtrl.signal,
            onWaiting: (info) => {
              setWaitBanner(
                'waiting',
                `⏳ <strong>Trạng thái: Waiting (Lập kịch bản)</strong> — Model <code>${esc(info.model)}</code> đang quá tải tạm thời. ` +
                `Lần thử <strong>${info.attempt}/${info.maxRetries}</strong> • chờ <strong>${info.waitSeconds}s</strong> (thử lại lúc <strong>${esc(formatClock(info.nextRetryAt))}</strong>).` +
                `<div class="opacity-80 mt-0.5">Lý do: ${esc(info.reason)}</div>`
              );
              setProgressUI(8, `⏳ Đang chờ model ${info.model} hồi phục (${info.attempt}/${info.maxRetries}, chờ ${info.waitSeconds}s)...`);
            },
            onResumed: (info) => {
              setWaitBanner(
                'resumed',
                `✓ <strong>Model ${esc(info.model)} đã hồi phục</strong> sau ${info.attempts} lần chờ — tiếp tục lập kịch bản.`
              );
            },
          });
          activeJobSession.storyboard = storyboard;
          activeJobSession.projectName = storyboard.title || projectName;
          activeJobSession.musicMood = storyboard.musicMood || 'chill';
          activeJobSession.scenes = storyboard.scenes.map((s) => ({ ...s, _status: 'pending' }));
          projectName = activeJobSession.projectName;
          musicMood = activeJobSession.musicMood;
          workingScenes = activeJobSession.scenes;
          renderSceneCardsProgress(workingScenes);
        } else {
          workingScenes = activeJobSession.scenes;
          renderSceneCardsProgress(workingScenes);
        }

        const storyboard = activeJobSession.storyboard;

        // Bước 2: Chạy từng cảnh — BỎ QUA các cảnh đã hoàn thành khi Resume!
        for (let i = 0; i < workingScenes.length; i++) {
          if (activeAbortCtrl.signal.aborted) throw new Error('Đã hủy tác vụ.');
          const sc = workingScenes[i];
          if (isSceneCompleted(sc)) {
            if (sc.imageUrl && sc.imageUrl.startsWith('data:image/png;base64,')) {
              activeJobSession.lastRefBase64 = sc.imageUrl.split(',')[1];
            }
            continue;
          }

          currentSceneIdx = i;
          sc._status = 'working';
          sc._waitInfo = null;
          renderSceneCardsProgress(workingScenes);

          const stepBase = 14 + Math.round((i / workingScenes.length) * 34);
          setProgressUI(stepBase, `Bước 2/3: Đang tạo cảnh ${i + 1}/${workingScenes.length}: ${sc.title}...`);

          const mediaRes = await pipeline.generateSceneMedia({
            scene: sc,
            aspect,
            characterSheet: storyboard.characterSheet,
            visualStyle: storyboard.visualStyle,
            referenceImageBase64: activeJobSession.lastRefBase64,
            useVideoModel,
            apiKey,
            pinnedModel,
            maxRetries,
            retryDelaysSec,
            signal: activeAbortCtrl.signal,
            onStatus: (msg) => setProgressUI(stepBase + 3, msg),
            onWaiting: (info) => {
              sc._status = 'waiting';
              sc._waitInfo = info;
              renderSceneCardsProgress(workingScenes);
              setWaitBanner(
                'waiting',
                `⏳ <strong>Cảnh ${i + 1} đang chờ (waiting)</strong> — Giữ nguyên model <code>${esc(info.model)}</code> (KHÔNG đổi model khác). ` +
                `Lần thử <strong>${info.attempt}/${info.maxRetries}</strong> • chờ <strong>${info.waitSeconds}s</strong> • thử lại lúc <strong>${esc(formatClock(info.nextRetryAt))}</strong>.` +
                `<div class="opacity-80 mt-0.5">Lý do: ${esc(info.reason)}</div>`
              );
              setProgressUI(stepBase + 2, `⏳ Cảnh ${i + 1} đang chờ model ${info.model} (${info.attempt}/${info.maxRetries}, ${info.waitSeconds}s)...`);
            },
            onResumed: (info) => {
              sc._status = 'working';
              sc._waitInfo = null;
              renderSceneCardsProgress(workingScenes);
              setWaitBanner(
                'resumed',
                `✓ <strong>Cảnh ${i + 1} đã chạy tiếp (resumed)</strong> — Model <code>${esc(info.model)}</code> hoạt động bình thường trở lại sau ${info.attempts} lần chờ.`
              );
            },
          });

          if (mediaRes.kind === 'video') {
            sc.videoUrl = mediaRes.videoUrl;
            sc._status = 'video';
          } else {
            sc.imageUrl = mediaRes.imageUrl;
            sc._status = 'image';
            if (mediaRes.imageUrl && mediaRes.imageUrl.startsWith('data:image/png;base64,')) {
              activeJobSession.lastRefBase64 = mediaRes.imageUrl.split(',')[1];
            }
          }
          sc._waitInfo = null;
          renderSceneCardsProgress(workingScenes);
        }
      } else {
        setPinnedModelBadge('');
        renderSceneCardsProgress(workingScenes);
      }

      lastGeneratedScenes = workingScenes;
      setWaitBanner(null, '');

      // BƯỚC 3: Ghép hình trên HTML5 Canvas + Ken Burns + Cross-fade + Giọng đọc + Nhạc nền -> MediaRecorder
      setProgressUI(50, 'Bước 3/3: Đang hòa âm, lồng giọng đọc & ghép video hoàn chỉnh...');
      const output = await composer.composeVideoFromScenes({
        scenes: workingScenes,
        aspect,
        fps: 30,
        crossfadeSec: 0.65,
        musicMode,
        musicMood,
        customMusicFile,
        voiceEngine,
        geminiVoice,
        apiKey,
        showSubtitles,
        logoText: bridge?.state?.overlays?.logo ? (bridge?.state?.brandCfg?.logoText || 'NHƯ Ý STUDIO') : '',
        signal: activeAbortCtrl.signal,
        onProgress: ({ pct, text }) => {
          const mapped = mode === 'prompt' ? 50 + Math.round(pct * 0.5) : pct;
          setProgressUI(mapped, text);
        },
      });

      if (lastResultBlobUrl) URL.revokeObjectURL(lastResultBlobUrl);
      lastResultBlobUrl = output.url;

      const player = $('autoVideoPlayer');
      player.src = output.url;
      player.load();

      const safeSlug = projectName.replace(/[^a-zA-Z0-9\u00C0-\u024F\u1E00-\u1EFF_-]+/g, '-').slice(0, 48) || 'nhu-y-auto-video';
      const dlLink = $('btnDownloadAutoVideo');
      dlLink.href = output.url;
      dlLink.download = `${safeSlug}-${aspect.replace(':', 'x')}.webm`;

      $('avResultMeta').textContent = `${output.width}×${output.height} • ${output.sceneCount} cảnh • ${output.durationSec.toFixed(1)} giây • ${output.mimeType.split(';')[0]}`;
      $('avResultBox').classList.remove('hidden');
      activeJobSession = null;
      bridge?.showToast('🎉 Đã tạo xong Video Hoàn Chỉnh! Xem trước hoặc tải về máy ngay.');
    } catch (err) {
      const isPaused = err?.code === 'MODEL_OVERLOAD_PAUSED' || err?.canResume === true;
      if (isPaused && activeJobSession) {
        activeJobSession.status = 'paused';
        activeJobSession.canResume = true;
        if (currentSceneIdx >= 0 && workingScenes[currentSceneIdx]) {
          workingScenes[currentSceneIdx]._status = 'paused';
          workingScenes[currentSceneIdx]._waitInfo = null;
          renderSceneCardsProgress(workingScenes);
        }
        const doneCount = workingScenes.filter(isSceneCompleted).length;
        setWaitBanner(
          'paused',
          `⏸ <strong>Đã tạm dừng có kiểm soát (paused • canResume: true)</strong> — Model <code>${esc(err.model || activeJobSession.pinnedModel)}</code> vẫn đang quá tải sau ${err.attempts || maxRetries} lần chờ thử lại.` +
          `<div class="mt-1">Đã bảo toàn nguyên vẹn <strong>${doneCount}/${workingScenes.length}</strong> cảnh hoàn thành. Hãy bấm <strong>▶ Chạy tiếp từ cảnh đang dở (Resume)</strong> khi sẵn sàng — hệ thống sẽ KHÔNG làm lại các cảnh đã xong và giữ nguyên model.</div>`
        );
        $('btnResumeAutoVideo')?.classList.remove('hidden');
        bridge?.showToast(`⏸ Tạm dừng do model quá tải — đã giữ ${doneCount} cảnh hoàn thành, bấm Resume để chạy tiếp.`);
      } else {
        errBox.textContent = err.message || 'Có lỗi xảy ra khi tự động tạo video.';
        errBox.classList.remove('hidden');
      }
    } finally {
      activeAbortCtrl = null;
      $('btnStartAutoVideo').disabled = false;
      $('btnCancelAutoVideo').classList.add('hidden');
    }
  }

  async function pushGeneratedScenesToDeck() {
    if (!bridge || !lastGeneratedScenes.length) return;
    const { state, createThumbnailForMedia, addMediaToDeck, setAspectRatio, renderAll, showToast } = bridge;
    const aspect = $('avAspectSelect').value || '16:9';
    setAspectRatio(aspect);

    let added = 0;
    for (const sc of lastGeneratedScenes) {
      if (sc.imageUrl) {
        await new Promise((resolve) => {
          const img = new Image();
          img.onload = () => {
            const item = {
              id: 'av_img_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
              type: 'image',
              source: 'ai-anime-original',
              name: sc.title || 'Cảnh Auto AI',
              duration: Number((sc.durationSec || 4.5).toFixed(1)),
              color: '#3b82f6',
              srcUrl: sc.imageUrl,
              el: img,
              hasAudio: false,
              defaultCaption: sc.caption || '',
            };
            item.thumbDataUrl = createThumbnailForMedia(item);
            state.mediaItems.unshift(item);
            addMediaToDeck(item, { trimStart: 0, trimEnd: item.duration, filter: 'none', speed: 1, fit: 'cover', caption: sc.caption || '' });
            added++;
            resolve();
          };
          img.onerror = () => resolve();
          img.src = sc.imageUrl;
        });
      }
    }
    renderAll();
    $('modalAutoVideo').classList.add('hidden');
    showToast(`Đã đưa ${added} cảnh mới lên Deck Studio!`);
  }

  function openAutoVideoModal(defaultMode = null) {
    const modal = $('modalAutoVideo');
    if (!modal) return;
    if (bridge?.state?.aspect && $('avAspectSelect')) {
      $('avAspectSelect').value = bridge.state.aspect;
    }
    syncVoiceUI();
    const targetMode = defaultMode || ((bridge?.state?.decks?.length || 0) > 0 ? 'deck' : 'prompt');
    setSourceMode(targetMode);
    $('avErrorBox')?.classList.add('hidden');
    if (activeJobSession?.canResume) {
      $('btnResumeAutoVideo')?.classList.remove('hidden');
    }
    modal.classList.remove('hidden');
  }

  function init(studioBridge) {
    bridge = studioBridge;

    $('btnOpenAutoVideo')?.addEventListener('click', () => openAutoVideoModal());
    $('btnAiAnimeMakeVideo')?.addEventListener('click', () => {
      $('modalAiAnime')?.classList.add('hidden');
      openAutoVideoModal('deck');
    });

    document.querySelectorAll('.av-source-btn').forEach((b) => {
      b.onclick = () => setSourceMode(b.dataset.avSource);
    });

    $('avMusicModeSelect')?.addEventListener('change', (e) => {
      $('avCustomMusicWrap')?.classList.toggle('hidden', e.target.value !== 'custom');
    });
    $('avCustomMusicFile')?.addEventListener('change', (e) => {
      customMusicFile = e.target.files?.[0] || null;
      if ($('avCustomMusicLabel')) {
        $('avCustomMusicLabel').textContent = customMusicFile ? `Đã chọn: ${customMusicFile.name}` : 'Chưa chọn file nhạc';
      }
    });

    $('avVoiceEngineSelect')?.addEventListener('change', (e) => {
      e.target.dataset.touched = '1';
      window.nhuYVoiceStudio?.saveVoiceSettings({ engine: e.target.value });
      syncVoiceUI();
    });
    $('avGeminiVoiceSelect')?.addEventListener('change', (e) => {
      window.nhuYVoiceStudio?.saveVoiceSettings({ geminiVoice: e.target.value });
    });

    // Tải Model Voice Offline về trình duyệt
    $('btnDownloadVoiceModel')?.addEventListener('click', async () => {
      const btn = $('btnDownloadVoiceModel');
      const statusEl = $('avOfflineModelStatus');
      const bar = $('avVoiceDownloadBar');
      const barWrap = $('avVoiceDownloadBarWrap');
      if (!window.nhuYVoiceStudio) return;

      btn.disabled = true;
      btn.textContent = 'Đang tải model...';
      barWrap?.classList.remove('hidden');
      try {
        await window.nhuYVoiceStudio.downloadOfflineVoiceModel((ev) => {
          if (bar && typeof ev.pct === 'number') bar.style.width = `${ev.pct}%`;
          if (statusEl) statusEl.textContent = ev.text || '';
        });
        syncVoiceUI();
        bridge?.showToast('✓ Đã tải xong model giọng đọc tiếng Việt về trình duyệt!');
      } catch (err) {
        if (statusEl) statusEl.textContent = err.message;
      } finally {
        btn.disabled = false;
        btn.textContent = '⬇ Tải Model Voice Offline';
      }
    });

    $('btnClearVoiceModel')?.addEventListener('click', async () => {
      await window.nhuYVoiceStudio?.clearOfflineVoiceCache();
      syncVoiceUI();
      if ($('avOfflineModelStatus')) $('avOfflineModelStatus').textContent = 'Đã xóa bộ nhớ đệm model voice.';
      bridge?.showToast('Đã xóa cache model voice offline');
    });

    // Nghe thử giọng đọc
    $('btnPreviewVoice')?.addEventListener('click', async () => {
      const btn = $('btnPreviewVoice');
      const engine = $('avVoiceEngineSelect')?.value || 'gemini-tts';
      const geminiVoice = $('avGeminiVoiceSelect')?.value || 'Aoede';
      const apiKey = window.nhuYGeminiVideoPipeline?.getApiKey() || '';
      const statusEl = $('avOfflineModelStatus');

      btn.disabled = true;
      btn.textContent = '⏳ Đang tạo giọng...';
      try {
        await window.nhuYVoiceStudio.previewVoiceSample(
          'Xin chào! Đây là giọng đọc thuyết minh tự động của Như Ý Edit Studio.',
          {
            engine,
            apiKey,
            geminiVoice,
            onProgress: (ev) => { if (statusEl) statusEl.textContent = ev.text || ''; },
          }
        );
        bridge?.showToast('🔊 Đang phát thử giọng đọc...');
      } catch (err) {
        bridge?.showToast(err.message);
      } finally {
        btn.disabled = false;
        btn.textContent = '🔊 Nghe thử';
      }
    });

    $('btnStartAutoVideo')?.addEventListener('click', () => runAutoVideoPipeline(false));
    $('btnResumeAutoVideo')?.addEventListener('click', () => runAutoVideoPipeline(true));
    $('btnCancelAutoVideo')?.addEventListener('click', () => {
      if (activeAbortCtrl) activeAbortCtrl.abort();
    });
    $('btnPushAutoScenesToDeck')?.addEventListener('click', pushGeneratedScenesToDeck);

    syncVoiceUI();
  }

  window.nhuYAutoVideoUI = {
    init,
    openAutoVideoModal,
  };
})();
