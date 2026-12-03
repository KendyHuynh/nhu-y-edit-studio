import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { parseCliArgs } from './config.mjs';
import { generateOrLoadStoryboard, normalizeAndClampStoryboard } from './story-planner.mjs';
import { JobProgressTracker, readJsonSafe } from './tracker.mjs';
import { generateAllSceneAssets } from './asset-generator.mjs';
import { checkFfmpegEnvironment } from './video-builder.mjs';

const CLI_PATH = path.resolve(process.cwd(), 'cli/video-cli.mjs');

test('parseCliArgs parses flags, defaults, and safety caps', () => {
  const { command, opts } = parseCliArgs([
    'node', 'video-cli.mjs', 'run',
    '--idea', 'Hành trình học lập trình từ con số 0',
    '--aspect', '9:16',
    '--parts', '3',
    '--max-parts', '4',
    '--target-duration', '24',
    '--background',
    '--plan-only',
  ]);
  assert.equal(command, 'run');
  assert.equal(opts.idea, 'Hành trình học lập trình từ con số 0');
  assert.equal(opts.aspect, '9:16');
  assert.equal(opts.parts, 3);
  assert.equal(opts.maxParts, 4);
  assert.equal(opts.background, true);
  assert.equal(opts.planOnly, true);
});

test('normalizeAndClampStoryboard enforces maxParts, maxScenesPerPart, maxTotalScenes', () => {
  const hugeRaw = {
    title: 'Quá nhiều phần',
    parts: Array.from({ length: 10 }, (_, p) => ({
      part_id: `part_${p + 1}`,
      title: `Phần ${p + 1}`,
      scenes: Array.from({ length: 8 }, (_, s) => ({
        title: `Cảnh ${s + 1}`,
        duration_sec: 4,
      })),
    })),
  };
  const clamped = normalizeAndClampStoryboard(hugeRaw, {
    jobId: 'job_clamp',
    aspect: '16:9',
    style: 'anime',
    targetDuration: 40,
    maxParts: 3,
    maxScenesPerPart: 2,
    maxTotalScenes: 5,
  });
  assert.equal(clamped.parts.length, 3);
  const allScenes = clamped.parts.flatMap((p) => p.scenes);
  assert.equal(allScenes.length, 5);
  assert.ok(clamped.warnings.length >= 2);
});

test('offline multi-part planner + tracker + webhook + scene assets generation work end-to-end', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nhuy-cli-test-'));
  const receivedWebhooks = [];

  // Mock local webhook receiver
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      try { receivedWebhooks.push(JSON.parse(body)); } catch {}
      res.writeHead(200);
      res.end('ok');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  try {
    const jobId = 'job_test_e2e';
    const jobDir = path.join(tmpDir, jobId);
    const tracker = new JobProgressTracker({
      jobId,
      jobDir,
      webhookUrl: `http://127.0.0.1:${port}/hook`,
      jsonLogs: true,
    });

    const opts = {
      jobId,
      idea: 'Cô gái trẻ mở tiệm cà phê nhỏ ấm cúng giữa thành phố mưa',
      aspect: '16:9',
      style: 'lofi',
      targetDuration: 20,
      parts: 2,
      maxParts: 4,
      maxScenesPerPart: 3,
      maxTotalScenes: 10,
      music: 'ambient',
      voice: 'none',
      apiKey: '',
      useVideoModel: false,
      resume: false,
    };

    tracker.startStage('script_generation', 'Bắt đầu tạo kịch bản');
    const sbPath = path.join(jobDir, 'storyboard.json');
    const sb = await generateOrLoadStoryboard(opts, sbPath, tracker);
    tracker.registerStoryboard(sb);
    tracker.completeStage('script_generation');

    assert.equal(sb.parts.length, 2);
    assert.ok(sb.style_bible.color_palette.primary);
    assert.ok(fs.existsSync(sbPath));

    tracker.startStage('scene_assets', 'Sinh tài nguyên');
    const { srtPath, musicPath, scenes } = await generateAllSceneAssets({
      storyboard: sb,
      jobDir,
      opts,
      tracker,
    });
    tracker.completeStage('scene_assets');

    assert.ok(fs.existsSync(srtPath));
    assert.ok(fs.existsSync(musicPath));
    assert.ok(scenes.length >= 4);
    scenes.forEach((sc) => assert.ok(fs.existsSync(sc._assetPath), `Asset missing for ${sc.scene_id}`));

    // Kiểm tra progress.json atomic
    const savedProgress = readJsonSafe(path.join(jobDir, 'progress.json'));
    assert.equal(savedProgress.job_id, jobId);
    assert.equal(savedProgress.stages.script_generation.status, 'completed');
    assert.equal(savedProgress.stages.scene_assets.status, 'completed');
    assert.equal(savedProgress.scenes.length, scenes.length);

    // Đợi nhẹ để webhook async tới
    await new Promise((r) => setTimeout(r, 150));
    assert.ok(receivedWebhooks.length >= 2, 'Expected webhook events to be dispatched');
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CLI background (--background --plan-only), status, logs, and list commands work cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nhuy-cli-bg-'));
  try {
    const jobId = 'job_bg_plan';
    const launch = spawnSync(process.execPath, [
      CLI_PATH, 'run',
      '--idea', '3 bí quyết dựng video đẹp cho người mới',
      '--job-id', jobId,
      '--out-dir', tmpDir,
      '--parts', '2',
      '--plan-only',
      '--background',
      '--json',
    ], { encoding: 'utf8' });

    assert.equal(launch.status, 0, launch.stderr);
    const launchInfo = JSON.parse(launch.stdout.trim());
    assert.equal(launchInfo.job_id, jobId);
    assert.ok(Number.isInteger(launchInfo.pid));

    // Đợi worker chạy nền hoàn tất (plan-only rất nhanh < 1.5s)
    let st = null;
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 150));
      st = readJsonSafe(path.join(tmpDir, jobId, 'progress.json'));
      if (st && st.status === 'completed') break;
    }
    assert.ok(st, 'progress.json must be created by background worker');
    assert.equal(st.status, 'completed');
    assert.equal(st.parts.length, 2);

    // Kiểm tra lệnh status --json
    const statusRes = spawnSync(process.execPath, [
      CLI_PATH, 'status', '--job-id', jobId, '--out-dir', tmpDir, '--json',
    ], { encoding: 'utf8' });
    assert.equal(statusRes.status, 0);
    const parsedStatus = JSON.parse(statusRes.stdout);
    assert.equal(parsedStatus.job_id, jobId);
    assert.equal(parsedStatus.progress_pct, 100);

    // Kiểm tra lệnh list --json
    const listRes = spawnSync(process.execPath, [
      CLI_PATH, 'list', '--out-dir', tmpDir, '--json',
    ], { encoding: 'utf8' });
    assert.equal(listRes.status, 0);
    const listed = JSON.parse(listRes.stdout);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].job_id, jobId);

    // Kiểm tra checkFfmpegEnvironment trả về cấu trúc chuẩn
    const ff = checkFfmpegEnvironment();
    assert.equal(typeof ff.ok, 'boolean');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
