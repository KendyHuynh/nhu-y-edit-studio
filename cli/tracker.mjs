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
  constructor({ jobId, jobDir, webhookUrl = '', jsonLogs = false, existingState = null }) {
    super();
    this.jobId = jobId;
    this.jobDir = jobDir;
    this.progressPath = path.join(jobDir, 'progress.json');
    this.eventsLogPath = path.join(jobDir, 'events.jsonl');
    this.webhookUrl = webhookUrl;
    this.jsonLogs = jsonLogs;

    fs.mkdirSync(jobDir, { recursive: true });

    const now = new Date().toISOString();
    this.state = existingState || {
      job_id: jobId,
      pid: process.pid,
      status: 'running', // 'running' | 'completed' | 'failed' | 'stopped'
      current_stage: 'script_generation',
      progress_pct: 0,
      message: 'Khởi tạo pipeline dựng video...',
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

    // Cập nhật PID hiện tại khi resume hoặc chạy mới
    this.state.pid = process.pid;
    this.state.status = 'running';
    this.state.error = null;
    this.state.ended_at = null;
    this.persist('job:started');
  }

  log(level, msg, meta = {}) {
    const entry = {
      ts: new Date().toISOString(),
      job_id: this.jobId,
      level,
      stage: this.state.current_stage,
      pct: this.state.progress_pct,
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
      console.log(`[${entry.ts.slice(11, 19)}] [${bar}] ${pctStr}% (${this.state.current_stage}) ${msg}`);
    }
  }

  recalculateOverallProgress() {
    const st = this.state.stages;
    // Trọng số chuẩn: 15% kịch bản, 45% tạo tài nguyên cảnh, 40% render/ghép video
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
      status: this.state.status,
      current_stage: this.state.current_stage,
      progress_pct: this.state.progress_pct,
      message: this.state.message,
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
    // Gửi không chặn luồng (non-blocking), có timeout ngắn 4s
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
    // Khởi tạo danh sách tracking cho từng phần và từng cảnh (giữ trạng thái cũ nếu đang resume!)
    const prevParts = new Map((this.state.parts || []).map((p) => [p.part_id, p]));
    const prevScenes = new Map((this.state.scenes || []).map((s) => [s.scene_id, s]));

    this.state.parts = (storyboard.parts || []).map((p) => {
      const old = prevParts.get(p.part_id);
      return old ? { ...old, title: p.title, scene_count: p.scenes.length } : {
        part_id: p.part_id,
        title: p.title,
        scene_count: p.scenes.length,
        status: 'pending',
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
          progress_pct: 0,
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

  updateScene(sceneId, patch = {}) {
    const sc = this.state.scenes.find((s) => s.scene_id === sceneId);
    if (!sc) return;
    const now = new Date().toISOString();

    if (patch.status === 'in_progress' && !sc.started_at) sc.started_at = now;
    if (patch.status === 'completed' || patch.status === 'failed') sc.ended_at = now;
    Object.assign(sc, patch);
    if (patch.clip_path) sc.output_path = patch.clip_path;
    else if (patch.asset_path && !sc.output_path) sc.output_path = patch.asset_path;

    // Tự đồng bộ trạng thái & % của phần (part) chứa cảnh này
    const part = this.state.parts.find((p) => p.part_id === sc.part_id);
    if (part) {
      const partScenes = this.state.scenes.filter((s) => s.part_id === sc.part_id);
      const sumPct = partScenes.reduce((acc, s) => acc + (s.progress_pct || 0), 0);
      part.progress_pct = Math.round(sumPct / Math.max(1, partScenes.length));
      if (partScenes.some((s) => s.status === 'failed')) {
        part.status = 'failed';
        part.error = sc.error || part.error;
      } else if (partScenes.every((s) => s.status === 'completed')) {
        part.status = 'completed';
        part.ended_at = now;
      } else if (partScenes.some((s) => s.status === 'in_progress' || s.status === 'completed')) {
        part.status = 'in_progress';
        if (!part.started_at) part.started_at = now;
      }
    }

    this.persist('scene:update', { scene_id: sceneId, part_id: sc.part_id, scene_status: sc.status, scene_pct: sc.progress_pct });
  }

  markCompleted(outputVideoPath, message = 'Hoàn tất xuất video!') {
    const now = new Date().toISOString();
    this.state.status = 'completed';
    this.state.current_stage = 'completed';
    this.state.progress_pct = 100;
    this.state.output_video_path = outputVideoPath || null;
    this.state.message = message;
    this.state.ended_at = now;
    this.persist('completed', { output_video_path: this.state.output_video_path });
    this.log('info', message);
  }

  markFailed(err, stageName = null) {
    const now = new Date().toISOString();
    const errMsg = String(err?.message || err || 'Lỗi không xác định');
    const st = stageName || this.state.current_stage;
    if (this.state.stages[st]) {
      this.state.stages[st].status = 'failed';
      this.state.stages[st].ended_at = now;
      this.state.stages[st].error = errMsg;
    }
    this.state.status = 'failed';
    this.state.error = errMsg;
    this.state.message = `Thất bại ở bước ${st}: ${errMsg}`;
    this.state.ended_at = now;
    this.persist('failed', { error: errMsg });
    this.log('error', this.state.message);
  }

  markStopped(reason = 'Đã dừng theo yêu cầu người dùng') {
    const now = new Date().toISOString();
    this.state.status = 'stopped';
    this.state.message = reason;
    this.state.ended_at = now;
    this.persist('stopped', { reason });
    this.log('warn', reason);
  }
}
