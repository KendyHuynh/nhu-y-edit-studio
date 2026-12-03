#!/usr/bin/env node
/**
 * Như Ý Edit Studio — Background / Non-Interactive CLI Video Pipeline
 *
 * Lệnh hỗ trợ:
 *   node cli/video-cli.mjs run    --idea "<ý tưởng>" [options]
 *   node cli/video-cli.mjs status --job-id <job_id> [--watch] [--json]
 *   node cli/video-cli.mjs logs   --job-id <job_id> [--lines 40] [--follow]
 *   node cli/video-cli.mjs stop   --job-id <job_id>
 *   node cli/video-cli.mjs list   [--out-dir ./jobs] [--json]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createJobId, parseCliArgs } from './config.mjs';
import { JobProgressTracker, readJsonSafe, writeJsonAtomic } from './tracker.mjs';
import { generateOrLoadStoryboard } from './story-planner.mjs';
import { generateAllSceneAssets } from './asset-generator.mjs';
import { buildFinalVideo } from './video-builder.mjs';
import { ModelOverloadPausedError } from './retry-policy.mjs';

const __filename = fileURLToPath(import.meta.url);

function printHelp() {
  console.log(`
Như Ý Edit Studio — CLI Dựng Video Tự Động Chạy Ngầm

CÁCH DÙNG:
  node cli/video-cli.mjs <lệnh> [tùy chọn]

CÁC LỆNH CHÍNH:
  run       Chạy pipeline tạo video từ --idea hoặc --script (hỗ trợ chạy ngầm --background)
  status    Xem tiến trình & trạng thái từng phần/cảnh của 1 job (--watch để theo dõi liên tục)
  logs      Xem log chi tiết của job (--follow để xem real-time)
  stop      Dừng tác vụ đang chạy ngầm bằng PID
  list      Liệt kê toàn bộ job trong thư mục output

TÙY CHỌN CHO LỆNH "run":
  --idea "<text>"          Ý tưởng ngắn — AI tự chia nhiều phần & nhiều cảnh
  --script <file.json>     Dùng file kịch bản/storyboard JSON có sẵn
  --job-id <id>            Đặt mã job (dùng lại cùng mã + --resume để chạy tiếp phần dở)
  --resume                 Chạy tiếp từ cảnh đang chờ/tạm dừng mà KHÔNG làm lại cảnh đã xong
  --plan-only              Chỉ lập dàn ý đa phần & lưu storyboard.json (chưa render video)
  --background, --detach   Chạy ngầm detached worker (trả ngay Job ID & PID)
  --model <name>           Ghim DUY NHẤT 1 model cho toàn bộ job (mặc định: gemini-3.8-flash)
  --max-retries <N>        Số lần chờ thử lại khi model quá tải 429/503/high demand (mặc định: 5)
  --retry-delays <csv>     Lịch backoff theo giây (mặc định: 5,10,20,30,45)
  --target-duration <sec>  Tổng thời lượng mục tiêu (mặc định: 28s)
  --parts <N>              Số phần mong muốn (mặc định: tự tính theo thời lượng)
  --max-parts <N>          Giới hạn tối đa số phần (mặc định: 6)
  --max-scenes-per-part N  Giới hạn tối đa số cảnh/phần (mặc định: 5)
  --max-total-scenes <N>   Giới hạn tổng số cảnh tối đa (mặc định: 24)
  --style <name>           anime | lofi | cartoon2d | manga | cinematic (mặc định: anime)
  --aspect <ratio>         16:9 | 9:16 | 1:1 | 4:5 (mặc định: 16:9)
  --api-key <key>          Google Gemini API Key (hoặc biến môi trường GEMINI_API_KEY)
  --use-video-model        Ưu tiên gọi model video gemini-omni-1.2-flash (giữ nguyên model & chờ khi quá tải)
  --voice <mode>           none | gemini-tts (mặc định: none)
  --music <mode|path>      ambient | none | /duong/dan/nhac.mp3 (mặc định: ambient)
  --out-dir <dir>          Thư mục chứa các job (mặc định: ./jobs)
  --webhook-url <url>      Gửi HTTP POST JSON cập nhật tiến trình tới hệ thống bên ngoài
  --json                   In log định dạng NDJSON có cấu trúc
`);
}

function isProcessAlive(pid) {
  if (!pid || !Number.isInteger(Number(pid))) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch {
    return false;
  }
}

function launchBackgroundWorker(opts) {
  const jobId = opts.jobId || createJobId();
  const jobDir = path.join(opts.resolvedOutDir, jobId);
  fs.mkdirSync(jobDir, { recursive: true });

  const workerLogPath = path.join(jobDir, 'worker.log');
  const pidFilePath = path.join(jobDir, 'pid.json');

  const forwardArgs = [__filename, 'run', '--internal-worker', '--job-id', jobId, '--out-dir', opts.outDir];
  if (opts.idea) forwardArgs.push('--idea', opts.idea);
  if (opts.script) forwardArgs.push('--script', opts.script);
  forwardArgs.push(
    '--aspect', opts.aspect,
    '--style', opts.style,
    '--model', opts.model,
    '--max-retries', String(opts.maxRetries),
    '--retry-delays', String(opts.retryDelays),
    '--target-duration', String(opts.targetDuration),
    '--max-parts', String(opts.maxParts),
    '--max-scenes-per-part', String(opts.maxScenesPerPart),
    '--max-total-scenes', String(opts.maxTotalScenes),
    '--fps', String(opts.fps),
    '--voice', opts.voice,
    '--gemini-voice', opts.geminiVoice,
    '--music', opts.music,
    '--video-model', opts.videoModel,
  );
  if (opts.parts > 0) forwardArgs.push('--parts', String(opts.parts));
  if (opts.webhookUrl) forwardArgs.push('--webhook-url', opts.webhookUrl);
  if (opts.useVideoModel) forwardArgs.push('--use-video-model');
  if (opts.planOnly) forwardArgs.push('--plan-only');
  if (opts.resume) forwardArgs.push('--resume');
  if (opts.json) forwardArgs.push('--json');

  const childEnv = { ...process.env };
  if (opts.apiKey) childEnv.GEMINI_API_KEY = opts.apiKey;

  const logFd = fs.openSync(workerLogPath, 'a');
  const child = spawn(process.execPath, forwardArgs, {
    cwd: process.cwd(),
    env: childEnv,
    detached: true,
    stdio: ['ignore', logFd, logFd],
  });
  child.unref();
  fs.closeSync(logFd);

  const pidInfo = {
    job_id: jobId,
    pid: child.pid,
    pinned_model: opts.model,
    started_at: new Date().toISOString(),
    worker_log: workerLogPath,
    progress_file: path.join(jobDir, 'progress.json'),
  };
  writeJsonAtomic(pidFilePath, pidInfo);

  if (opts.json) {
    console.log(JSON.stringify({ ok: true, mode: 'background', ...pidInfo }));
  } else {
    console.log(`✓ Đã khởi chạy tác vụ ngầm thành công!`);
    console.log(`  Job ID:       ${jobId}`);
    console.log(`  PID:          ${child.pid}`);
    console.log(`  Pinned Model: ${opts.model} (không tự đổi model khi quá tải)`);
    console.log(`  Progress:     ${pidInfo.progress_file}`);
    console.log(`  Log:          ${workerLogPath}`);
    console.log(`\nLệnh theo dõi & điều khiển:`);
    console.log(`  node cli/video-cli.mjs status --job-id ${jobId} --out-dir "${opts.outDir}" --watch`);
    console.log(`  node cli/video-cli.mjs logs   --job-id ${jobId} --out-dir "${opts.outDir}" --follow`);
    console.log(`  node cli/video-cli.mjs stop   --job-id ${jobId} --out-dir "${opts.outDir}"`);
  }
}

export async function runPipelineWorker(opts) {
  const jobId = opts.jobId || createJobId();
  opts.jobId = jobId;
  const jobDir = path.join(opts.resolvedOutDir, jobId);
  fs.mkdirSync(jobDir, { recursive: true });

  const progressPath = path.join(jobDir, 'progress.json');
  const storyboardPath = path.join(jobDir, 'storyboard.json');
  const pidFilePath = path.join(jobDir, 'pid.json');

  const existingState = opts.resume ? readJsonSafe(progressPath, null) : null;
  const lockedModel = existingState?.pinned_model || opts.model || 'gemini-3.8-flash';
  opts.model = lockedModel;

  const tracker = new JobProgressTracker({
    jobId,
    jobDir,
    pinnedModel: lockedModel,
    webhookUrl: opts.webhookUrl,
    jsonLogs: opts.json,
    existingState,
    isResume: Boolean(opts.resume && existingState),
  });

  writeJsonAtomic(pidFilePath, {
    job_id: jobId,
    pid: process.pid,
    pinned_model: lockedModel,
    started_at: new Date().toISOString(),
    worker_log: path.join(jobDir, 'worker.log'),
    progress_file: progressPath,
  });

  const onStopSignal = (sig) => {
    tracker.markStopped(`Nhận tín hiệu ${sig} — đã dừng an toàn. Dùng --job-id ${jobId} --resume để chạy tiếp.`);
    process.exit(0);
  };
  process.on('SIGTERM', () => onStopSignal('SIGTERM'));
  process.on('SIGINT', () => onStopSignal('SIGINT'));

  try {
    // ===== GIAI ĐOẠN 1: SINH / ĐỌC KỊCH BẢN ĐA PHẦN & PHÂN RÃ CẢNH =====
    let storyboard = null;
    if (opts.resume && fs.existsSync(storyboardPath) && tracker.state.stages.script_generation.status === 'completed') {
      storyboard = readJsonSafe(storyboardPath);
      tracker.log('info', `Resume: sử dụng lại storyboard.json đã tạo (${storyboard.parts.length} phần, model cố định ${lockedModel}).`);
    } else {
      tracker.startStage('script_generation', `Đang lập dàn ý đa phần trên model cố định "${lockedModel}"...`);
      storyboard = await generateOrLoadStoryboard(opts, storyboardPath, tracker);
      tracker.registerStoryboard(storyboard);
      if (storyboard.warnings?.length) {
        storyboard.warnings.forEach((w) => tracker.log('warn', w));
      }
      tracker.completeStage(
        'script_generation',
        `Đã lập xong ${storyboard.parts.length} phần / ${storyboard.parts.flatMap((p) => p.scenes).length} cảnh (~${storyboard.actual_duration_sec}s) -> ${storyboardPath}`
      );
    }

    if (opts.planOnly) {
      tracker.markCompleted(null, `Hoàn tất chế độ --plan-only! Kịch bản đã lưu tại: ${storyboardPath}`);
      return { ok: true, jobId, storyboardPath, progressPath };
    }

    // ===== GIAI ĐOẠN 2: TẠO / NẠP TÀI NGUYÊN TỪNG CẢNH =====
    tracker.startStage('scene_assets', 'Đang tạo/tải tài nguyên ảnh, phụ đề SRT và âm thanh cho từng cảnh...');
    const { srtPath, musicPath, scenes } = await generateAllSceneAssets({
      storyboard,
      jobDir,
      opts,
      tracker,
    });
    tracker.completeStage('scene_assets', `Hoàn tất chuẩn bị tài nguyên cho ${scenes.length} cảnh.`);

    // ===== GIAI ĐOẠN 3: DỰNG & GHÉP VIDEO HOÀN CHỈNH BẰNG FFMPEG =====
    tracker.startStage('video_rendering', 'Đang dựng từng cảnh MP4 (Ken Burns) và ghép video hoàn chỉnh bằng FFmpeg...');
    const finalVideoPath = await buildFinalVideo({
      storyboard,
      scenes,
      srtPath,
      musicPath,
      jobDir,
      opts,
      tracker,
    });
    tracker.completeStage('video_rendering', `Đã xuất xong video: ${finalVideoPath}`);

    // ===== GIAI ĐOẠN 4: HOÀN TẤT =====
    tracker.markCompleted(finalVideoPath, `Hoàn tất video! File cuối: ${finalVideoPath}`);
    return { ok: true, jobId, finalVideoPath, storyboardPath, progressPath };
  } catch (err) {
    if (err instanceof ModelOverloadPausedError) {
      tracker.markPaused(err, err.sceneId);
      process.exitCode = 2; // Exit code 2 = paused (canResume: true)
      return { ok: false, paused: true, canResume: true, jobId, error: err.message, progressPath };
    }
    tracker.markFailed(err, null, true);
    process.exitCode = 1;
    return { ok: false, canResume: true, jobId, error: err.message, progressPath };
  }
}

function renderStatusHuman(st, pidAlive) {
  console.log(`\n=== TRẠNG THÁI JOB: ${st.job_id} ===`);
  console.log(`Trạng thái:   ${st.status.toUpperCase()} (${st.progress_pct}%) | PID: ${st.pid} (${pidAlive ? 'ĐANG CHẠY' : 'ĐÃ KẾT THÚC'})`);
  console.log(`Model cố định:${st.pinned_model || 'offline'} | Có thể resume: ${st.can_resume ? 'CÓ (canResume=true)' : 'không'}`);
  console.log(`Giai đoạn:    ${st.current_stage}`);
  console.log(`Thông điệp:   ${st.message}`);
  if (st.wait_info) {
    console.log(`Đang chờ AI:  Lần thử ${st.wait_info.attempt}/${st.wait_info.max_retries} | Chờ ${st.wait_info.wait_seconds}s | Thử lại lúc ${st.wait_info.next_retry_at}`);
    console.log(`Lý do chờ:    ${st.wait_info.reason}`);
  }
  if (st.output_video_path) console.log(`Video cuối:   ${st.output_video_path}`);
  if (st.error) console.log(`Lỗi/Tạm dừng: ${st.error}`);
  if (st.can_resume) {
    console.log(`Lệnh chạy tiếp: node cli/video-cli.mjs run --job-id ${st.job_id} --resume`);
  }

  console.log('\nCác giai đoạn:');
  for (const [name, info] of Object.entries(st.stages || {})) {
    console.log(`  - ${name.padEnd(18)} : ${info.status.padEnd(11)} (${info.progress_pct}%)`);
  }

  if (st.parts?.length) {
    console.log('\nTiến độ theo phần:');
    for (const p of st.parts) {
      console.log(`  - ${p.part_id} (${p.title}): ${p.status} (${p.progress_pct}%)`);
    }
  }
  if (st.scenes?.length) {
    console.log('\nChi tiết từng cảnh:');
    for (const s of st.scenes) {
      const waitTxt = s.status === 'waiting' && s.next_retry_at
        ? ` [CHỜ lần ${s.retry_count} • thử lại ${s.next_retry_at.slice(11, 19)}Z: ${s.wait_reason}]`
        : '';
      const errTxt = s.error && s.status !== 'waiting' ? ` [${s.status.toUpperCase()}: ${s.error}]` : '';
      console.log(`  - ${s.scene_id} [${s.scene_key}] ${s.title}: ${s.status} (${s.progress_pct}%)${waitTxt}${errTxt}`);
    }
  }
}

async function handleStatusCommand(opts) {
  if (!opts.jobId) {
    console.error('Thiếu --job-id <id>. Dùng lệnh `list` để xem danh sách job.');
    process.exit(1);
  }
  const jobDir = path.join(opts.resolvedOutDir, opts.jobId);
  const progressPath = path.join(jobDir, 'progress.json');
  const pidInfo = readJsonSafe(path.join(jobDir, 'pid.json'), null);

  const showOnce = () => {
    const st = readJsonSafe(progressPath, null);
    if (!st) {
      console.error(`Không tìm thấy progress.json cho job "${opts.jobId}" tại ${progressPath}`);
      return null;
    }
    const alive = isProcessAlive(pidInfo?.pid || st.pid);
    if (opts.json) {
      console.log(JSON.stringify({ ...st, pid_alive: alive }, null, 2));
    } else {
      renderStatusHuman(st, alive);
    }
    return st;
  };

  const first = showOnce();
  if (!first) process.exit(1);

  if (opts.watch && first.status === 'running') {
    const timer = setInterval(() => {
      if (!opts.json) console.clear();
      const cur = showOnce();
      if (!cur || cur.status !== 'running') clearInterval(timer);
    }, 1500);
  }
}

function handleLogsCommand(opts) {
  if (!opts.jobId) {
    console.error('Thiếu --job-id <id>.');
    process.exit(1);
  }
  const jobDir = path.join(opts.resolvedOutDir, opts.jobId);
  const workerLog = path.join(jobDir, 'worker.log');
  const eventsLog = path.join(jobDir, 'events.jsonl');
  const targetLog = fs.existsSync(workerLog) ? workerLog : eventsLog;

  if (!fs.existsSync(targetLog)) {
    console.error(`Chưa có file log cho job "${opts.jobId}" tại ${jobDir}`);
    process.exit(1);
  }

  const content = fs.readFileSync(targetLog, 'utf8');
  const lines = content.split('\n').filter(Boolean);
  console.log(lines.slice(-opts.lines).join('\n'));

  if (opts.follow) {
    let lastSize = fs.statSync(targetLog).size;
    console.log(`--- Đang theo dõi log (${targetLog}) — Nhấn Ctrl+C để thoát ---`);
    const timer = setInterval(() => {
      try {
        const st = fs.statSync(targetLog);
        if (st.size > lastSize) {
          const fd = fs.openSync(targetLog, 'r');
          const buf = Buffer.alloc(st.size - lastSize);
          fs.readSync(fd, buf, 0, buf.length, lastSize);
          fs.closeSync(fd);
          process.stdout.write(buf.toString('utf8'));
          lastSize = st.size;
        }
      } catch {}
    }, 800);
    process.on('SIGINT', () => { clearInterval(timer); process.exit(0); });
  }
}

function handleStopCommand(opts) {
  if (!opts.jobId) {
    console.error('Thiếu --job-id <id>.');
    process.exit(1);
  }
  const jobDir = path.join(opts.resolvedOutDir, opts.jobId);
  const pidInfo = readJsonSafe(path.join(jobDir, 'pid.json'), null);
  const progressPath = path.join(jobDir, 'progress.json');
  const st = readJsonSafe(progressPath, null);
  const targetPid = pidInfo?.pid || st?.pid;

  if (!targetPid) {
    console.error(`Không tìm thấy PID cho job "${opts.jobId}".`);
    process.exit(1);
  }

  if (isProcessAlive(targetPid)) {
    try {
      process.kill(Number(targetPid), 'SIGTERM');
      console.log(`✓ Đã gửi tín hiệu dừng (SIGTERM) tới job ${opts.jobId} (PID ${targetPid}).`);
    } catch (err) {
      console.error(`Không thể dừng PID ${targetPid}: ${err.message}`);
      process.exit(1);
    }
  } else {
    console.log(`Tiến trình PID ${targetPid} của job ${opts.jobId} đã kết thúc trước đó.`);
  }

  if (st && st.status === 'running') {
    st.status = 'stopped';
    st.ended_at = new Date().toISOString();
    st.message = 'Đã dừng tác vụ bằng lệnh stop.';
    writeJsonAtomic(progressPath, st);
  }
}

function handleListCommand(opts) {
  if (!fs.existsSync(opts.resolvedOutDir)) {
    console.log(opts.json ? '[]' : `Chưa có job nào trong ${opts.resolvedOutDir}`);
    return;
  }
  const dirs = fs.readdirSync(opts.resolvedOutDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  const rows = dirs.map((d) => {
    const st = readJsonSafe(path.join(opts.resolvedOutDir, d.name, 'progress.json'), null);
    if (!st) return null;
    return {
      job_id: st.job_id,
      status: st.status,
      stage: st.current_stage,
      progress_pct: st.progress_pct,
      pid: st.pid,
      pid_alive: isProcessAlive(st.pid),
      updated_at: st.updated_at,
      output_video_path: st.output_video_path,
    };
  }).filter(Boolean).sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));

  if (opts.json) {
    console.log(JSON.stringify(rows, null, 2));
    return;
  }
  if (!rows.length) {
    console.log(`Chưa có job nào trong ${opts.resolvedOutDir}`);
    return;
  }
  console.log(`Danh sách job trong ${opts.resolvedOutDir}:`);
  rows.forEach((r) => {
    console.log(`  • ${r.job_id} | ${r.status.toUpperCase().padEnd(9)} | ${String(r.progress_pct).padStart(3)}% | ${r.stage.padEnd(17)} | PID ${r.pid}${r.pid_alive ? ' (LIVE)' : ''}`);
  });
}

// Entrypoint khi gọi trực tiếp bằng Node CLI
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMain) {
  const { command, opts } = parseCliArgs(process.argv);

  if (command === 'help') {
    printHelp();
  } else if (command === 'run') {
    if (!opts.idea && !opts.script && !opts.resume) {
      console.error('Lỗi: Cần truyền --idea "<ý tưởng>" hoặc --script <file.json> (hoặc --job-id <id> --resume).');
      process.exit(1);
    }
    if (opts.background && !opts.internalWorker) {
      launchBackgroundWorker(opts);
    } else {
      await runPipelineWorker(opts);
    }
  } else if (command === 'status') {
    await handleStatusCommand(opts);
  } else if (command === 'logs') {
    handleLogsCommand(opts);
  } else if (command === 'stop') {
    handleStopCommand(opts);
  } else if (command === 'list') {
    handleListCommand(opts);
  } else {
    console.error(`Lệnh không hợp lệ: "${command}". Chạy --help để xem hướng dẫn.`);
    process.exit(1);
  }
}
