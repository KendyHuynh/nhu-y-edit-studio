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

test('transient high-demand / 429 overload waits, retries on EXACT same pinned model, and recovers without switching model', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nhuy-cli-wait-'));
  const pinnedModel = 'gemini-3.8-flash';
  const calledUrls = [];
  const sleepCalls = [];
  let attemptCount = 0;

  const mockFetch = async (url) => {
    calledUrls.push(String(url));
    attemptCount += 1;
    if (attemptCount === 1) {
      return {
        ok: false,
        status: 503,
        json: async () => ({ error: { message: 'This model is currently experiencing high demand. Spikes in demand are usually temporary.' } }),
      };
    }
    if (attemptCount === 2) {
      return {
        ok: false,
        status: 429,
        json: async () => ({ error: { message: 'RESOURCE_EXHAUSTED: Rate limit exceeded' } }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                svgMarkup: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720"><rect width="1280" height="720" fill="#1e3a8a"/></svg>',
              }),
            }],
          },
        }],
      }),
    };
  };

  try {
    const jobId = 'job_wait_recover';
    const jobDir = path.join(tmpDir, jobId);
    const tracker = new JobProgressTracker({
      jobId,
      jobDir,
      pinnedModel,
      jsonLogs: true,
    });

    const sb = normalizeAndClampStoryboard({
      title: 'Test High Demand Waiting',
      parts: [{
        part_id: 'part_1',
        title: 'Phần 1',
        scenes: [{ scene_id: 'p1_s1', title: 'Cảnh 1', duration_sec: 4, narration: 'Xin chào', visual_prompt: 'Cozy room' }],
      }],
    }, { jobId, aspect: '16:9', style: 'lofi', targetDuration: 4 });
    tracker.registerStoryboard(sb);

    const observedEvents = [];
    let waitingSnapshot = null;
    tracker.on('progress', (ev) => {
      observedEvents.push(ev.event);
      if (ev.event === 'scene:waiting' && !waitingSnapshot) {
        waitingSnapshot = readJsonSafe(path.join(jobDir, 'progress.json'));
      }
    });

    tracker.startStage('scene_assets', 'Sinh tài nguyên');
    const res = await generateAllSceneAssets({
      storyboard: sb,
      jobDir,
      opts: {
        model: pinnedModel,
        apiKey: 'AIzaTestFakeKey1234567890',
        useVideoModel: false,
        voice: 'none',
        music: 'none',
        maxRetries: 4,
        retryDelays: '5,10,20,30',
        resume: false,
        fetchFn: mockFetch,
        sleepFn: async (ms) => { sleepCalls.push(ms); },
      },
      tracker,
    });
    tracker.completeStage('scene_assets');

    // 1. Đã gọi đúng 3 lần (503 -> 429 -> 200) và MỌI lần đều dùng ĐÚNG 1 model cố định
    assert.equal(calledUrls.length, 3);
    assert.ok(calledUrls.every((u) => u.includes(`/models/${pinnedModel}:generateContent`)), 'Must never switch away from pinned model');

    // 2. Backoff delays đúng 5s -> 10s
    assert.deepEqual(sleepCalls, [5000, 10000]);

    // 3. Trạng thái waiting đã được ghi rõ vào progress.json
    assert.ok(waitingSnapshot, 'progress.json must capture waiting state');
    assert.equal(waitingSnapshot.status, 'waiting');
    assert.equal(waitingSnapshot.pinned_model, pinnedModel);
    assert.equal(waitingSnapshot.wait_info.attempt, 1);
    assert.equal(waitingSnapshot.wait_info.wait_seconds, 5);
    assert.ok(waitingSnapshot.wait_info.next_retry_at);
    assert.match(waitingSnapshot.wait_info.reason, /high demand/i);

    // 4. Có đủ event waiting & resumed và cảnh cuối cùng hoàn thành tài nguyên
    assert.ok(observedEvents.includes('scene:waiting'));
    assert.ok(observedEvents.includes('scene:resumed'));
    assert.ok(fs.existsSync(res.scenes[0]._assetPath));
    assert.ok(fs.existsSync(path.join(jobDir, 'assets', 'p1_s1.svg')));
    const finalState = readJsonSafe(path.join(jobDir, 'progress.json'));
    assert.equal(finalState.stages.scene_assets.status, 'completed');
    assert.ok(finalState.scenes[0].asset_path);
    assert.equal(finalState.wait_info, null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('exhausting retries pauses job with can_resume=true preserving scene 1, and --resume skips scene 1 and completes scene 2 on same model', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nhuy-cli-pause-resume-'));
  const pinnedModel = 'gemini-3.8-flash';
  const receivedWebhooks = [];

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
    const jobId = 'job_pause_resume';
    const jobDir = path.join(tmpDir, jobId);
    const sb = normalizeAndClampStoryboard({
      title: 'Test Pause And Resume',
      parts: [{
        part_id: 'part_1',
        title: 'Phần 1',
        scenes: [
          { scene_id: 'p1_s1', title: 'Cảnh 1 Xong Trước', duration_sec: 4, narration: 'Cảnh 1', visual_prompt: 'Scene 1' },
          { scene_id: 'p1_s2', title: 'Cảnh 2 Quá Tải', duration_sec: 4, narration: 'Cảnh 2', visual_prompt: 'Scene 2' },
        ],
      }],
    }, { jobId, aspect: '16:9', style: 'anime', targetDuration: 8 });

    // RUN 1: Scene 1 succeeds; Scene 2 hits 503 high demand repeatedly -> pauses with can_resume=true
    const tracker1 = new JobProgressTracker({
      jobId,
      jobDir,
      pinnedModel,
      webhookUrl: `http://127.0.0.1:${port}/hook`,
      jsonLogs: true,
    });
    tracker1.registerStoryboard(sb);
    tracker1.startStage('scene_assets', 'Sinh tài nguyên lần 1');

    let run1Calls = 0;
    const run1Fetch = async (url, init) => {
      run1Calls += 1;
      assert.ok(String(url).includes(`/models/${pinnedModel}:generateContent`));
      const bodyStr = String(init?.body || '');
      if (bodyStr.includes('Scene 1')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{ content: { parts: [{ text: JSON.stringify({ svgMarkup: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720"><rect width="1280" height="720" fill="#0f766e"/></svg>' }) }] } }],
          }),
        };
      }
      return {
        ok: false,
        status: 503,
        json: async () => ({ error: { message: 'This model is currently experiencing high demand.' } }),
      };
    };

    let caughtErr = null;
    try {
      await generateAllSceneAssets({
        storyboard: sb,
        jobDir,
        opts: {
          model: pinnedModel,
          apiKey: 'AIzaTestFakeKey1234567890',
          useVideoModel: false,
          voice: 'none',
          music: 'none',
          maxRetries: 2,
          retryDelays: '5,10',
          resume: false,
          fetchFn: run1Fetch,
          sleepFn: async () => {},
        },
        tracker: tracker1,
      });
    } catch (err) {
      caughtErr = err;
      tracker1.markPaused(err, err.sceneId);
    }

    assert.ok(caughtErr, 'Run 1 must pause when retries are exhausted');
    assert.equal(caughtErr.code, 'MODEL_OVERLOAD_PAUSED');
    assert.equal(caughtErr.canResume, true);
    assert.equal(caughtErr.sceneId, 'p1_s2');
    assert.equal(run1Calls, 4); // 1 call for p1_s1 + 1 initial + 2 retries for p1_s2

    const pausedState = readJsonSafe(path.join(jobDir, 'progress.json'));
    assert.equal(pausedState.status, 'paused');
    assert.equal(pausedState.can_resume, true);
    assert.equal(pausedState.pinned_model, pinnedModel);
    assert.ok(pausedState.scenes[0].asset_path, 'Scene 1 asset_path must stay recorded');
    assert.equal(pausedState.scenes[1].status, 'paused');
    assert.ok(fs.existsSync(path.join(jobDir, 'assets', 'p1_s1.svg')), 'Scene 1 asset must be preserved');

    // RUN 2 (RESUME): Scene 1 MUST be skipped, only Scene 2 calls the exact same pinned model!
    const tracker2 = new JobProgressTracker({
      jobId,
      jobDir,
      resume: true,
      pinnedModel,
      webhookUrl: `http://127.0.0.1:${port}/hook`,
      jsonLogs: true,
    });
    assert.equal(tracker2.state.pinned_model, pinnedModel);
    assert.equal(tracker2.state.resume_count, 1);

    const run2Prompts = [];
    const run2Fetch = async (url, init) => {
      assert.ok(String(url).includes(`/models/${pinnedModel}:generateContent`));
      run2Prompts.push(String(init?.body || ''));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ svgMarkup: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720"><rect width="1280" height="720" fill="#f97316"/></svg>' }) }] } }],
        }),
      };
    };

    tracker2.startStage('scene_assets', 'Tiếp tục sinh tài nguyên');
    const resumedRes = await generateAllSceneAssets({
      storyboard: sb,
      jobDir,
      opts: {
        model: pinnedModel,
        apiKey: 'AIzaTestFakeKey1234567890',
        useVideoModel: false,
        voice: 'none',
        music: 'none',
        maxRetries: 2,
        retryDelays: '5,10',
        resume: true,
        fetchFn: run2Fetch,
        sleepFn: async () => {},
      },
      tracker: tracker2,
    });
    tracker2.completeStage('scene_assets');

    // Chỉ gọi đúng 1 lần cho Cảnh 2 — Cảnh 1 đã hoàn thành được bỏ qua hoàn toàn!
    assert.equal(run2Prompts.length, 1);
    assert.match(run2Prompts[0], /Scene 2/);
    assert.equal(resumedRes.scenes.length, 2);
    assert.ok(fs.existsSync(path.join(jobDir, 'assets', 'p1_s1.svg')));
    assert.ok(fs.existsSync(path.join(jobDir, 'assets', 'p1_s2.svg')));

    const doneState = readJsonSafe(path.join(jobDir, 'progress.json'));
    assert.equal(doneState.stages.scene_assets.status, 'completed');
    assert.ok(doneState.scenes[0].asset_path);
    assert.ok(doneState.scenes[1].asset_path);

    await new Promise((r) => setTimeout(r, 150));
    const webhookEvents = receivedWebhooks.map((w) => w.event);
    assert.ok(webhookEvents.includes('scene:waiting'), 'Webhook should receive scene:waiting');
    assert.ok(webhookEvents.includes('job:paused'), 'Webhook should receive job:paused');
    assert.ok(webhookEvents.includes('job:resumed'), 'Webhook should receive job:resumed');
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

