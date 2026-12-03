/**
 * Như Ý Edit Studio — UI Controller cho chức năng "Tự Động Làm Video Hoàn Chỉnh" & "Tải Model Voice"
 * Kết nối sạch sẽ giữa index.html, js/gemini-video-pipeline.js, js/voice-studio.js và js/auto-video-composer.js.
 */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  let bridge = null;
  let activeAbortCtrl = null;
  let lastGeneratedScenes = [];
  let lastResultBlobUrl = null;
  let customMusicFile = null;

  function esc(str) {
    return String(str || '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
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

  function renderSceneCardsProgress(scenes) {
    const wrap = $('avSceneStatusList');
    if (!wrap) return;
    wrap.innerHTML = scenes.map((sc, idx) => {
      const tag = sc._status === 'video'
        ? '<span class="px-1.5 py-0.5 rounded bg-violet-500/20 text-violet-300 font-mono text-[10px]">Video AI ✓</span>'
        : (sc._status === 'image'
          ? '<span class="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-400 font-mono text-[10px]">Ảnh AI + Ken Burns ✓</span>'
          : (sc._status === 'deck'
            ? '<span class="px-1.5 py-0.5 rounded bg-blue-500/20 text-blue-400 font-mono text-[10px]">Từ Deck ✓</span>'
            : (sc._status === 'working'
              ? '<span class="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-400 font-mono text-[10px] animate-pulse">Đang tạo...</span>'
              : '<span class="px-1.5 py-0.5 rounded bg-[var(--card)] text-[var(--muted-foreground)] font-mono text-[10px]">Chờ</span>')));
      return `
        <div class="p-2 rounded bg-[var(--card)] border border-[var(--border)] flex items-center justify-between gap-2 text-[11px]">
          <div class="min-w-0">
            <div class="font-semibold truncate">${idx + 1}. ${esc(sc.title || sc.name || 'Cảnh')} <span class="font-mono text-[var(--muted-foreground)]">(${Number(sc.durationSec || 4.5).toFixed(1)}s)</span></div>
            <div class="text-[var(--muted-foreground)] truncate">${esc(sc.caption || sc.narration || '')}</div>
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

      // Nếu là slide hoặc demo canvas -> chụp ảnh nét đúng độ phân giải để dựng mượt Ken Burns
      let imageUrl = null;
      let videoUrl = null;
      let el = null;

      if (media?.type === 'video' && media.srcUrl) {
        videoUrl = media.srcUrl;
      } else if (media?.type === 'image' && media.el) {
        el = media.el;
      } else if (media) {
        // Render slide / demo high-res snapshot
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

  async function runAutoVideoPipeline() {
    const pipeline = window.nhuYGeminiVideoPipeline;
    const composer = window.nhuYAutoVideoComposer;
    if (!pipeline || !composer) {
      bridge?.showToast('Thiếu module Auto Video — hãy tải lại trang (Ctrl+F5).');
      return;
    }

    const mode = getSelectedSourceMode();
    const aspect = $('avAspectSelect').value || '16:9';
    const musicMode = $('avMusicModeSelect').value || 'ambient';
    const voiceEngine = $('avVoiceEngineSelect').value || 'none';
    const geminiVoice = $('avGeminiVoiceSelect')?.value || 'Aoede';
    const showSubtitles = Boolean($('avShowSubtitlesChk')?.checked);
    const useVideoModel = Boolean($('avUseGeminiVideoChk')?.checked);
    const apiKey = pipeline.getApiKey();

    window.nhuYVoiceStudio?.saveVoiceSettings({ engine: voiceEngine, geminiVoice });

    const errBox = $('avErrorBox');
    errBox.classList.add('hidden');
    $('avResultBox').classList.add('hidden');

    let workingScenes = [];
    let projectName = bridge?.state?.projectTitle || 'nhu-y-auto-video';
    let musicMood = 'chill';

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

    activeAbortCtrl = new AbortController();
    $('avProgressWrap').classList.remove('hidden');
    $('btnStartAutoVideo').disabled = true;
    $('btnCancelAutoVideo').classList.remove('hidden');
    setProgressUI(3, 'Khởi động dây chuyền Tự Động Làm Video...');

    try {
      // BƯỚC 1 & 2: Nếu dựng từ Prompt -> Gọi Gemini lên kịch bản & tạo video/ảnh cho từng cảnh
      if (mode === 'prompt') {
        const prompt = $('avPromptInput').value.trim();
        const style = $('avStyleSelect').value || 'anime';
        const sceneCount = Number($('avSceneCountSelect').value || 4);

        setProgressUI(8, 'Bước 1/3: Gemini AI đang viết kịch bản phân cảnh, nhân vật & lời dẫn...');
        const storyboard = await pipeline.generateCohesiveStoryboard({
          prompt, aspect, sceneCount, style, apiKey,
        });
        projectName = storyboard.title || projectName;
        musicMood = storyboard.musicMood || 'chill';
        workingScenes = storyboard.scenes.map((s) => ({ ...s, _status: 'pending' }));
        renderSceneCardsProgress(workingScenes);

        let lastRefBase64 = null;
        for (let i = 0; i < workingScenes.length; i++) {
          if (activeAbortCtrl.signal.aborted) throw new Error('Đã hủy tác vụ.');
          const sc = workingScenes[i];
          sc._status = 'working';
          renderSceneCardsProgress(workingScenes);

          const stepBase = 14 + Math.round((i / workingScenes.length) * 34);
          setProgressUI(stepBase, `Bước 2/3: Đang tạo cảnh ${i + 1}/${workingScenes.length}: ${sc.title}...`);

          const mediaRes = await pipeline.generateSceneMedia({
            scene: sc,
            aspect,
            characterSheet: storyboard.characterSheet,
            visualStyle: storyboard.visualStyle,
            referenceImageBase64: lastRefBase64,
            useVideoModel,
            apiKey,
            onStatus: (msg) => setProgressUI(stepBase + 3, msg),
          });

          if (mediaRes.kind === 'video') {
            sc.videoUrl = mediaRes.videoUrl;
            sc._status = 'video';
          } else {
            sc.imageUrl = mediaRes.imageUrl;
            sc._status = 'image';
            if (mediaRes.imageUrl && mediaRes.imageUrl.startsWith('data:image/png;base64,')) {
              lastRefBase64 = mediaRes.imageUrl.split(',')[1];
            }
          }
          renderSceneCardsProgress(workingScenes);
        }
      } else {
        renderSceneCardsProgress(workingScenes);
      }

      lastGeneratedScenes = workingScenes;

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
      bridge?.showToast('🎉 Đã tạo xong Video Hoàn Chỉnh! Xem trước hoặc tải về máy ngay.');
    } catch (err) {
      errBox.textContent = err.message || 'Có lỗi xảy ra khi tự động tạo video.';
      errBox.classList.remove('hidden');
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

    $('btnStartAutoVideo')?.addEventListener('click', runAutoVideoPipeline);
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
