/**
 * Như Ý Edit Studio CLI — Content Pipeline Progress Tracker
 *
 * - Kế thừa EventEmitter để phát sự kiện real-time (stage:change, part:update, scene:update, completed, failed, stopped).
 * - Ghi file progress.json theo cơ chế ATOMIC (ghi file tạm -> rename) giúp UI/dashboard đọc không bao giờ bị lỗi JSON nửa chừng.
 * - Ghi log sự kiện có cấu trúc (events.jsonl) + hỗ trợ gửi HTTP POST webhook (--webhook-url).
 * - Hiển thị thanh tiến trình đẹp trên terminal khi chạy foreground.
 */
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';

export const PIPELINE_STAGES = [
  'script_generation',
  'scene_assets',
  'video_rendering',
  'completed',
];

export function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function readJsonSafe(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

export class JobProgressTracker extends EventEmitter {
  constructor({ jobId, jobDir, pinnedModel = '', webhookUrl = '', jsonLogs = false, existingState = null, isResume = false, resume = false }) {
    super();
    this.jobId = jobId;
    this.jobDir = jobDir;
    this.progressPath = path.join(jobDir, 'progress.json');
    this.eventsLogPath = path.join(jobDir, 'events.jsonl');
    this.webhookUrl = webhookUrl;
    this.jsonLogs = jsonLogs;

    fs.mkdirSync(jobDir, { recursive: true });

    const resuming = Boolean(isResume || resume);
    const loadedState = existingState || (resuming ? readJsonSafe(this.progressPath) : null);

    const now = new Date().toISOString();
    this.state = loadedState || {
      job_id: jobId,
      pid: process.pid,
      pinned_model: pinnedModel || null,
      status: 'running', // 'running' | 'waiting' | 'paused' | 'completed' | 'failed' | 'stopped'
      can_resume: false,
      resume_count: 0,
      current_stage: 'script_generation',
      progress_pct: 0,
      message: 'Khởi tạo pipeline dựng video...',
      wait_info: null,
      started_at: now,
      updated_at: now,
      ended_at: null,
      output_video_path: null,
      storyboard_path: path.join(jobDir, 'storyboard.json'),
      error: null,
      stages: {
        script_generation: { status: 'pending', progress_pct: 0, started_at: null, ended_at: null, error: null },
        scene_assets:      { status: 'pending', progress_pct: 0, started_at: null, ended_at: null, error: null },
        video_rendering:   { status: 'pending', progress_pct: 0, started_at: null, ended_at: null, error: null },
      },
      parts: [],
      scenes: [],
    };

    // Giữ nguyên pinned_model đã khóa của job khi resume!
    if (!this.state.pinned_model && pinnedModel) {
      this.state.pinned_model = pinnedModel;
    }
    this.state.pid = process.pid;
    this.state.status = 'running';
    this.state.can_resume = false;
    this.state.wait_info = null;
    this.state.error = null;
    this.state.ended_at = null;

    if (loadedState && resuming) {
      this.state.resume_count = (this.state.resume_count || 0) + 1;
      this.state.message = `Đang chạy tiếp (resumed lần ${this.state.resume_count}) trên model cố định ${this.state.pinned_model || 'mặc định'}...`;
      this.persist('job:resumed', { resume_count: this.state.resume_count, pinned_model: this.state.pinned_model });
      this.log('info', this.state.message);
    } else {
      this.persist('job:started', { pinned_model: this.state.pinned_model });
    }
  }

  setPinnedModel(modelName) {
    if (!modelName) return;
    if (!this.state.pinned_model) {
      this.state.pinned_model = modelName;
      this.persist('model:pinned', { pinned_model: modelName });
    }
  }

  log(level, msg, meta = {}) {
    const entry = {
      ts: new Date().toISOString(),
      job_id: this.jobId,
      level,
      status: this.state.status,
      stage: this.state.current_stage,
      pct: this.state.progress_pct,
      pinned_model: this.state.pinned_model,
      msg,
      ...meta,
    };

    try {
      fs.appendFileSync(this.eventsLogPath, JSON.stringify(entry) + '\n', 'utf8');
    } catch {}

    if (this.jsonLogs) {
      process.stdout.write(JSON.stringify(entry) + '\n');
    } else {
      const barWidth = 20;
      const filled = Math.round((this.state.progress_pct / 100) * barWidth);
      const bar = '#'.repeat(filled) + '-'.repeat(Math.max(0, barWidth - filled));
      const pctStr = String(Math.round(this.state.progress_pct)).padStart(3, ' ');
      console.log(`[${entry.ts.slice(11, 19)}] [${bar}] ${pctStr}% (${this.state.status}:${this.state.current_stage}) ${msg}`);
    }
  }

  recalculateOverallProgress() {
    const st = this.state.stages;
    const weighted = (st.script_generation.progress_pct * 0.15)
      + (st.scene_assets.progress_pct * 0.45)
      + (st.video_rendering.progress_pct * 0.40);
    this.state.progress_pct = Math.max(0, Math.min(100, Math.round(weighted)));
  }

  persist(eventName = 'progress', extraPayload = {}) {
    this.state.updated_at = new Date().toISOString();
    writeJsonAtomic(this.progressPath, this.state);

    const payload = {
      event: eventName,
      timestamp: this.state.updated_at,
      job_id: this.jobId,
      pinned_model: this.state.pinned_model,
      status: this.state.status,
      can_resume: Boolean(this.state.can_resume),
      current_stage: this.state.current_stage,
      progress_pct: this.state.progress_pct,
      message: this.state.message,
      wait_info: this.state.wait_info,
      output_video_path: this.state.output_video_path,
      ...extraPayload,
    };

    this.emit(eventName, payload);
    this.emit('progress', payload);

    if (this.webhookUrl) {
      this.dispatchWebhook(payload);
    }
  }

  dispatchWebhook(payload) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    fetch(this.webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-NhuY-Job-Id': this.jobId },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    }).catch(() => {}).finally(() => clearTimeout(timer));
  }

  startStage(stageName, message = '') {
    const now = new Date().toISOString();
    this.state.status = 'running';
    this.state.wait_info = null;
    this.state.current_stage = stageName;
    if (this.state.stages[stageName]) {
      this.state.stages[stageName].status = 'in_progress';
      if (!this.state.stages[stageName].started_at) {
        this.state.stages[stageName].started_at = now;
      }
      this.state.stages[stageName].error = null;
    }
    if (message) this.state.message = message;
    this.recalculateOverallProgress();
    this.persist('stage:change', { stage: stageName });
    this.log('info', message || `Bắt đầu giai đoạn ${stageName}`);
  }

  updateStageProgress(stageName, pct, message = '') {
    if (this.state.stages[stageName]) {
      this.state.stages[stageName].progress_pct = Math.max(0, Math.min(100, Math.round(pct)));
      if (this.state.stages[stageName].status === 'pending') {
        this.state.stages[stageName].status = 'in_progress';
        this.state.stages[stageName].started_at = new Date().toISOString();
      }
    }
    if (message) this.state.message = message;
    this.recalculateOverallProgress();
    this.persist('stage:progress', { stage: stageName });
    if (message) this.log('info', message);
  }

  completeStage(stageName, message = '') {
    const now = new Date().toISOString();
    if (this.state.stages[stageName]) {
      this.state.stages[stageName].status = 'completed';
      this.state.stages[stageName].progress_pct = 100;
      this.state.stages[stageName].ended_at = now;
    }
    if (message) this.state.message = message;
    this.recalculateOverallProgress();
    this.persist('stage:completed', { stage: stageName });
    this.log('info', message || `Hoàn tất giai đoạn ${stageName}`);
  }

  registerStoryboard(storyboard) {
    const prevParts = new Map((this.state.parts || []).map((p) => [p.part_id, p]));
    const prevScenes = new Map((this.state.scenes || []).map((s) => [s.scene_id, s]));

    this.state.parts = (storyboard.parts || []).map((p) => {
      const old = prevParts.get(p.part_id);
      return old ? { ...old, title: p.title, scene_count: p.scenes.length } : {
        part_id: p.part_id,
        title: p.title,
        scene_count: p.scenes.length,
        status: 'pending',
        can_resume: false,
        progress_pct: 0,
        started_at: null,
        ended_at: null,
        error: null,
      };
    });

    const flatScenes = [];
    let globalIdx = 1;
    for (const part of storyboard.parts || []) {
      for (const sc of part.scenes || []) {
        const old = prevScenes.get(sc.scene_id);
        flatScenes.push(old ? {
          ...old,
          title: sc.title,
          duration_sec: sc.duration_sec,
        } : {
          scene_key: `scene_${globalIdx}`,
          scene_id: sc.scene_id,
          part_id: part.part_id,
          title: sc.title,
          duration_sec: sc.duration_sec,
          status: 'pending',
          can_resume: false,
          progress_pct: 0,
          retry_count: 0,
          wait_reason: null,
          wait_seconds: null,
          next_retry_at: null,
          started_at: null,
          ended_at: null,
          asset_path: null,
          audio_path: null,
          clip_path: null,
          output_path: null,
          error: null,
        });
        globalIdx++;
      }
    }
    this.state.scenes = flatScenes;
    this.persist('storyboard:registered', { parts: this.state.parts.length, scenes: this.state.scenes.length });
  }

  syncPartFromScenes(partId) {
    const part = this.state.parts.find((p) => p.part_id === partId);
    if (!part) return;
    const now = new Date().toISOString();
    const partScenes = this.state.scenes.filter((s) => s.part_id === partId);
    const sumPct = partScenes.reduce((acc, s) => acc + (s.progress_pct || 0), 0);
    part.progress_pct = Math.round(sumPct / Math.max(1, partScenes.length));

    if (partScenes.some((s) => s.status === 'waiting')) {
      part.status = 'waiting';
    } else if (partScenes.some((s) => s.status === 'paused')) {
      part.status = 'paused';
      part.can_resume = true;
    } else if (partScenes.some((s) => s.status === 'failed')) {
      part.status = 'failed';
    } else if (partScenes.every((s) => s.status === 'completed')) {
      part.status = 'completed';
      part.can_resume = false;
      part.ended_at = now;
    } else if (partScenes.some((s) => s.status === 'in_progress' || s.status === 'completed')) {
      part.status = 'in_progress';
      if (!part.started_at) part.started_at = now;
    }
  }

  updateScene(sceneId, patch = {}) {
    const sc = this.state.scenes.find((s) => s.scene_id === sceneId);
    if (!sc) return;
    const now = new Date().toISOString();

    if (patch.status === 'in_progress' && !sc.started_at) sc.started_at = now;
    if (patch.status === 'completed' || patch.status === 'failed') sc.ended_at = now;
    if (patch.status === 'in_progress' || patch.status === 'completed') {
      sc.wait_reason = null;
      sc.wait_seconds = null;
      sc.next_retry_at = null;
      sc.can_resume = false;
    }
    Object.assign(sc, patch);
    if (patch.clip_path) sc.output_path = patch.clip_path;
    else if (patch.asset_path && !sc.output_path) sc.output_path = patch.asset_path;

    this.syncPartFromScenes(sc.part_id);
    this.persist('scene:update', { scene_id: sceneId, part_id: sc.part_id, scene_status: sc.status, scene_pct: sc.progress_pct });
  }

  /**
   * Đưa cảnh/job vào trạng thái `waiting` khi model quá tải (KHÔNG đổi model, KHÔNG hủy cảnh đã xong).
   */
  markWaiting({ sceneId = null, model, attempt, maxRetries, waitSeconds, nextRetryAt, reason }) {
    this.state.status = 'waiting';
    this.state.wait_info = {
      scene_id: sceneId,
      model: model || this.state.pinned_model,
      attempt,
      max_retries: maxRetries,
      wait_seconds: waitSeconds,
      next_retry_at: nextRetryAt,
      reason,
    };
    const label = sceneId ? `Cảnh ${sceneId}` : `Giai đoạn ${this.state.current_stage}`;
    this.state.message = `⏳ ${label} đang chờ model "${model}" (lần thử ${attempt}/${maxRetries}, chờ ${waitSeconds}s tới ${nextRetryAt.slice(11, 19)}Z) — Lý do: ${reason}`;

    if (sceneId) {
      const sc = this.state.scenes.find((s) => s.scene_id === sceneId);
      if (sc) {
        sc.status = 'waiting';
        sc.retry_count = attempt;
        sc.wait_reason = reason;
        sc.wait_seconds = waitSeconds;
        sc.next_retry_at = nextRetryAt;
        this.syncPartFromScenes(sc.part_id);
      }
    }

    this.persist(sceneId ? 'scene:waiting' : 'job:waiting', { wait_info: this.state.wait_info });
    this.log('warn', this.state.message, { wait_info: this.state.wait_info });
  }

  /**
   * Ghi nhận chuyển lại trạng thái chạy tiếp (`resumed`) ngay sau khi hết thời gian chờ backoff.
   */
  markResumedFromWait({ sceneId = null, model, attempt, maxRetries }) {
    this.state.status = 'running';
    this.state.wait_info = null;
    const label = sceneId ? `Cảnh ${sceneId}` : `Giai đoạn ${this.state.current_stage}`;
    this.state.message = `▶ ${label} đang thử lại trên model cố định "${model}" (lần ${attempt}/${maxRetries})...`;

    if (sceneId) {
      const sc = this.state.scenes.find((s) => s.scene_id === sceneId);
      if (sc) {
        sc.status = 'in_progress';
        sc.wait_reason = null;
        sc.wait_seconds = null;
        sc.next_retry_at = null;
        this.syncPartFromScenes(sc.part_id);
      }
    }

    this.persist(sceneId ? 'scene:resumed' : 'job:resumed', { scene_id: sceneId, model, attempt, max_retries: maxRetries });
    this.log('info', this.state.message);
  }

  /**
   * Chuyển job/cảnh sang trạng thái `paused` (can_resume: true) khi vượt quá số lần thử mà giữ nguyên mọi cảnh đã hoàn thành.
   */
  markPaused(err, sceneId = null) {
    const now = new Date().toISOString();
    const reason = String(err?.reason || err?.message || err || 'Model quá tải vượt số lần thử tối đa');
    const targetSceneId = sceneId || err?.sceneId || null;

    if (targetSceneId) {
      const sc = this.state.scenes.find((s) => s.scene_id === targetSceneId);
      if (sc) {
        sc.status = 'paused';
        sc.can_resume = true;
        sc.wait_reason = reason;
        sc.wait_seconds = null;
        sc.next_retry_at = null;
        sc.error = reason;
        this.syncPartFromScenes(sc.part_id);
      }
    }

    this.state.status = 'paused';
    this.state.can_resume = true;
    this.state.wait_info = null;
    this.state.error = reason;
    this.state.ended_at = now;
    this.state.message = `⏸ Đã tạm dừng (paused, canResume=true) do model "${this.state.pinned_model}" quá tải. Các cảnh đã xong được giữ nguyên — chạy lại với --job-id ${this.jobId} --resume để tiếp tục.`;

    this.persist('job:paused', { can_resume: true, scene_id: targetSceneId, error: reason });
    this.log('warn', this.state.message);
  }

  markCompleted(outputVideoPath, message = 'Hoàn tất xuất video!') {
    const now = new Date().toISOString();
    this.state.status = 'completed';
    this.state.can_resume = false;
    this.state.wait_info = null;
    this.state.current_stage = 'completed';
    this.state.progress_pct = 100;
    this.state.output_video_path = outputVideoPath || null;
    this.state.message = message;
    this.state.ended_at = now;
    this.persist('completed', { output_video_path: this.state.output_video_path });
    this.log('info', message);
  }

  markFailed(err, stageName = null, canResume = true) {
    const now = new Date().toISOString();
    const errMsg = String(err?.message || err || 'Lỗi không xác định');
    const st = stageName || this.state.current_stage;
    if (this.state.stages[st]) {
      this.state.stages[st].status = 'failed';
      this.state.stages[st].ended_at = now;
      this.state.stages[st].error = errMsg;
    }
    this.state.status = 'failed';
    this.state.can_resume = Boolean(canResume);
    this.state.wait_info = null;
    this.state.error = errMsg;
    this.state.message = `Thất bại ở bước ${st}: ${errMsg}`;
    this.state.ended_at = now;
    this.persist('failed', { error: errMsg, can_resume: this.state.can_resume });
    this.log('error', this.state.message);
  }

  markStopped(reason = 'Đã dừng theo yêu cầu người dùng') {
    const now = new Date().toISOString();
    this.state.status = 'stopped';
    this.state.can_resume = true;
    this.state.wait_info = null;
    this.state.message = reason;
    this.state.ended_at = now;
    this.persist('stopped', { reason, can_resume: true });
    this.log('warn', reason);
  }
}
