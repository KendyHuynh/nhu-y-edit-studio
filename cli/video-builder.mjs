/**
 * Như Ý Edit Studio CLI — FFmpeg Video Builder
 *
 * - Kiểm tra môi trường FFmpeg trước khi chạy, báo lỗi + hướng dẫn cài đặt rõ ràng nếu thiếu.
 * - Dựng từng cảnh thành clip MP4 chuẩn hóa (đúng tỉ lệ khung hình, 30fps, hiệu ứng Ken Burns zoompan cho ảnh tĩnh).
 * - Hỗ trợ `--resume`: bỏ qua các clip `clips/<scene_id>.mp4` đã render thành công trước đó.
 * - Ghép nối toàn bộ cảnh bằng hiệu ứng chuyển cảnh mượt (`xfade`), hòa âm nhạc nền + giọng đọc từng cảnh, nhúng phụ đề SRT và xuất `final_video.mp4` (`+faststart`).
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export function checkFfmpegEnvironment() {
  const res = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' });
  if (res.error || res.status !== 0) {
    return {
      ok: false,
      error: [
        'Không tìm thấy `ffmpeg` trong PATH của hệ thống.',
        'Hãy cài đặt FFmpeg trước khi render MP4:',
        '  • Ubuntu/Debian: sudo apt-get update && sudo apt-get install -y ffmpeg',
        '  • macOS:         brew install ffmpeg',
        '  • Windows:       winget install Gyan.FFmpeg',
        'Mẹo: Bạn vẫn có thể chạy `--plan-only` để tạo dàn ý đa phần & `storyboard.json` mà không cần FFmpeg.',
      ].join('\n'),
    };
  }
  const firstLine = (res.stdout || '').split('\n')[0] || 'ffmpeg detected';
  return { ok: true, version: firstLine.trim() };
}

function runFfmpeg(args, onStderrLine = null) {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      const s = chunk.toString();
      stderr += s;
      if (onStderrLine) onStderrLine(s.trim());
    });
    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg thoát với mã ${code}: ${stderr.trim().slice(0, 400)}`));
    });
  });
}

function isVideoFile(filePath) {
  return /\.(mp4|mov|webm|mkv|avi)$/i.test(String(filePath || ''));
}

/**
 * Tạo filter Ken Burns zoompan mượt cho ảnh tĩnh theo camera_motion.
 */
function buildKenBurnsFilter(width, height, durationSec, fps, motion) {
  const frames = Math.max(fps, Math.round(durationSec * fps));
  // Render hơi lớn hơn một chút rồi zoompan mượt
  const upW = Math.round(width * 1.2);
  const upH = Math.round(height * 1.2);

  let zExpr = `min(zoom+0.0008,1.12)`;
  let xExpr = `iw/2-(iw/zoom/2)`;
  let yExpr = `ih/2-(ih/zoom/2)`;

  if (motion === 'zoom-out') {
    zExpr = `max(1.0,1.12-on*0.0008)`;
  } else if (motion === 'pan-right') {
    zExpr = `1.10`;
    xExpr = `(iw-iw/zoom)*(on/${frames})`;
  } else if (motion === 'pan-left') {
    zExpr = `1.10`;
    xExpr = `(iw-iw/zoom)*(1-on/${frames})`;
  }

  return `scale=${upW}:${upH}:force_original_aspect_ratio=increase,crop=${upW}:${upH},zoompan=z='${zExpr}':x='${xExpr}':y='${yExpr}':d=${frames}:s=${width}x${height}:fps=${fps},format=yuv420p`;
}

/**
 * Render toàn bộ các cảnh thành clip chuẩn hóa rồi ghép thành `final_video.mp4`.
 */
export async function buildFinalVideo({ storyboard, scenes, srtPath, musicPath, jobDir, opts, tracker }) {
  const envCheck = checkFfmpegEnvironment();
  if (!envCheck.ok) {
    throw new Error(envCheck.error);
  }
  tracker?.log('info', `Đã phát hiện ${envCheck.version}`);

  const clipsDir = path.join(jobDir, 'clips');
  fs.mkdirSync(clipsDir, { recursive: true });

  const { width, height } = storyboard.resolution;
  const fps = opts.fps || 30;
  const renderedClips = [];

  // 1. Render từng cảnh thành clip MP4 chuẩn hóa (hỗ trợ --resume)
  for (let i = 0; i < scenes.length; i++) {
    const sc = scenes[i];
    const clipPath = path.join(clipsDir, `${sc.scene_id}.mp4`);
    const tracked = tracker.state.scenes.find((s) => s.scene_id === sc.scene_id);

    if (opts.resume && tracked?.status === 'completed' && fs.existsSync(clipPath) && fs.statSync(clipPath).size > 1000) {
      renderedClips.push({ scene: sc, clipPath });
      tracker.updateStageProgress(
        'video_rendering',
        Math.round(((i + 1) / (scenes.length + 1)) * 80),
        `Bỏ qua (resume) clip đã render: ${sc.scene_id}`
      );
      continue;
    }

    tracker.updateScene(sc.scene_id, { status: 'in_progress', progress_pct: 65 });
    try {
      const args = [];
      if (isVideoFile(sc._assetPath)) {
        args.push(
          '-i', sc._assetPath,
          '-t', String(sc.duration_sec),
          '-vf', `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},fps=${fps},format=yuv420p`,
        );
      } else {
        args.push(
          '-loop', '1',
          '-t', String(sc.duration_sec),
          '-i', sc._assetPath,
          '-vf', buildKenBurnsFilter(width, height, sc.duration_sec, fps, sc.camera_motion),
        );
      }

      // Nhúng audio im lặng chuẩn hoặc giọng đọc của cảnh
      if (sc._audioPath && fs.existsSync(sc._audioPath)) {
        args.push('-i', sc._audioPath, '-map', '0:v:0', '-map', '1:a:0', '-shortest');
      } else {
        args.push('-f', 'lavfi', '-t', String(sc.duration_sec), '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100', '-map', '0:v:0', '-map', '1:a:0');
      }

      args.push(
        '-c:v', 'libx264',
        '-preset', 'veryfast',
        '-crf', '21',
        '-pix_fmt', 'yuv420p',
        '-c:a', 'aac',
        '-b:a', '128k',
        '-ar', '44100',
        '-ac', '2',
        clipPath
      );

      await runFfmpeg(args);
      renderedClips.push({ scene: sc, clipPath });
      tracker.updateScene(sc.scene_id, {
        status: 'completed',
        progress_pct: 100,
        clip_path: clipPath,
        output_path: clipPath,
      });
      tracker.updateStageProgress(
        'video_rendering',
        Math.round(((i + 1) / (scenes.length + 1)) * 80),
        `Đã render clip ${i + 1}/${scenes.length}: ${sc.scene_id}`
      );
    } catch (err) {
      tracker.updateScene(sc.scene_id, { status: 'failed', error: err.message });
      throw err;
    }
  }

  // 2. Ghép các clip với chuyển cảnh xfade (crossfade) mượt
  tracker.updateStageProgress('video_rendering', 85, 'Đang ghép nối các cảnh với chuyển cảnh mượt (xfade)...');
  const mergedNoMusic = path.join(jobDir, 'merged_video.mp4');

  if (renderedClips.length === 1) {
    fs.copyFileSync(renderedClips[0].clipPath, mergedNoMusic);
  } else {
    const transDur = 0.5;
    const inputArgs = [];
    renderedClips.forEach((rc) => inputArgs.push('-i', rc.clipPath));

    // Xây dựng chuỗi xfade + acrossfade chính xác theo tổng thời lượng tích lũy
    const filterParts = [];
    let currentV = '[0:v]';
    let currentA = '[0:a]';
    let accOffset = renderedClips[0].scene.duration_sec;

    for (let i = 1; i < renderedClips.length; i++) {
      const prevScene = renderedClips[i - 1].scene;
      const transition = prevScene.transition_to_next === 'cut' ? 'fade' : (prevScene.transition_to_next || 'fade');
      const offset = Math.max(0.2, Number((accOffset - transDur).toFixed(2)));
      const outV = i === renderedClips.length - 1 ? '[vout]' : `[v${i}]`;
      const outA = i === renderedClips.length - 1 ? '[aout]' : `[a${i}]`;

      filterParts.push(`${currentV}[${i}:v]xfade=transition=${transition}:duration=${transDur}:offset=${offset}${outV}`);
      filterParts.push(`${currentA}[${i}:a]acrossfade=d=${transDur}${outA}`);

      currentV = outV;
      currentA = outA;
      accOffset = offset + renderedClips[i].scene.duration_sec;
    }

    await runFfmpeg([
      ...inputArgs,
      '-filter_complex', filterParts.join(';'),
      '-map', '[vout]',
      '-map', '[aout]',
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '20',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', '160k',
      mergedNoMusic,
    ]);
  }

  // 3. Hòa âm nhạc nền + nhúng phụ đề SRT -> Xuất final_video.mp4 (+faststart)
  tracker.updateStageProgress('video_rendering', 94, 'Đang lồng nhạc nền, nhúng phụ đề & đóng gói final_video.mp4...');
  const finalVideoPath = path.join(jobDir, 'final_video.mp4');

  const finalArgs = ['-i', mergedNoMusic];
  let hasMusic = Boolean(musicPath && fs.existsSync(musicPath));
  let hasSrt = Boolean(srtPath && fs.existsSync(srtPath) && fs.statSync(srtPath).size > 0);

  if (hasMusic) finalArgs.push('-stream_loop', '-1', '-i', musicPath);
  if (hasSrt) finalArgs.push('-i', srtPath);

  if (hasMusic) {
    // Trộn giọng đọc (input 0) và nhạc nền (input 1 ở mức 28% để không lấn lời)
    finalArgs.push(
      '-filter_complex', '[0:a]volume=1.0[va];[1:a]volume=0.28[ma];[va][ma]amix=inputs=2:duration=first:dropout_transition=2[aout]',
      '-map', '0:v:0',
      '-map', '[aout]'
    );
  } else {
    finalArgs.push('-map', '0:v:0', '-map', '0:a:0');
  }

  if (hasSrt) {
    const srtIdx = hasMusic ? 2 : 1;
    finalArgs.push('-map', `${srtIdx}:0`, '-c:s', 'mov_text', '-metadata:s:s:0', 'language=vie');
  }

  finalArgs.push(
    '-c:v', 'copy',
    '-c:a', 'aac',
    '-b:a', '192k',
    '-movflags', '+faststart',
    '-shortest',
    finalVideoPath
  );

  await runFfmpeg(finalArgs);

  // Dọn file trung gian merged_video.mp4 cho gọn ổ đĩa
  try { fs.unlinkSync(mergedNoMusic); } catch {}

  return finalVideoPath;
}
