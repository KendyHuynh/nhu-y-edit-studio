import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from './server.js';

let server;
let baseUrl;

test.before(async () => {
  const app = createApp(undefined, {
    generateAnimeCartoonScenes: async ({ prompt, style, aspect, sceneCount }) => ({
      model: 'gemini-4-hydrogen',
      style,
      aspect,
      promptAdjustedForIp: false,
      matchedCopyrightedIps: [],
      copyrightNotice: 'Ảnh gốc 100%',
      scenes: Array.from({ length: sceneCount }, (_, i) => ({
        title: `Cảnh ${i + 1}`,
        caption: prompt,
        color: '#3b82f6',
        durationBeats: 6,
        styleNote: 'Anime cel-shading',
        originalityNote: 'OC 100%',
        svgMarkup: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720" width="1280" height="720"><rect width="1280" height="720" fill="#0f172a"/></svg>',
        width: 1280,
        height: 720,
        copyright: { verdict: 'safe', score: 98, youtubeRisk: 'Thấp', tiktokRisk: 'Thấp', issues: [], recommendations: [] },
      })),
    }),
    checkAssetCopyright: async ({ filename }) => ({
      verdict: filename.includes('tiktok') ? 'high' : 'safe',
      score: filename.includes('tiktok') ? 20 : 95,
      youtubeRisk: filename.includes('tiktok') ? 'Cao' : 'Thấp',
      tiktokRisk: filename.includes('tiktok') ? 'Cao' : 'Thấp',
      summary: 'Kết quả kiểm thử bản quyền',
      issues: filename.includes('tiktok') ? ['Có watermark TikTok'] : [],
      recommendations: ['Dùng ảnh anime AI gốc'],
      safeAnimePrompt: 'Cô gái anime gốc dễ thương',
      aiVerified: true,
    }),
  });
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

test.after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('serves index.html at root', async () => {
  const res = await fetch(`${baseUrl}/`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Như Ý Edit Studio/);
});

test('serves client scripts and JSON catalogs', async () => {
  for (const asset of [
    '/firebase-config.js',
    '/js/firebase-service.js',
    '/data/templates.json',
    '/data/brand-kits.json',
    '/data/music-presets.json',
    '/data/sample-projects.json',
  ]) {
    const res = await fetch(`${baseUrl}${asset}`);
    assert.equal(res.status, 200, `Expected 200 for ${asset}`);
  }
});

test('blocks sensitive and server-only files', async () => {
  for (const blocked of [
    '/server.js',
    '/package.json',
    '/data/seed-firestore.mjs',
    '/firestore.rules',
    '/.gitignore',
    '/lib/gemini-service.js',
  ]) {
    const res = await fetch(`${baseUrl}${blocked}`);
    assert.equal(res.status, 404, `Expected 404 for ${blocked}`);
  }
});

test('validates and serves /api/ai/generate-anime', async () => {
  const bad = await fetch(`${baseUrl}/api/ai/generate-anime`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'a', style: 'anime', aspect: '16:9', sceneCount: 1 }),
  });
  assert.equal(bad.status, 400);

  const ok = await fetch(`${baseUrl}/api/ai/generate-anime`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'Cô gái anime uống trà sữa', style: 'anime', aspect: '16:9', sceneCount: 2 }),
  });
  assert.equal(ok.status, 200);
  const data = await ok.json();
  assert.equal(data.scenes.length, 2);
  assert.equal(data.model, 'gemini-4-hydrogen');
});

test('validates and serves /api/ai/check-copyright', async () => {
  const bad = await fetch(`${baseUrl}/api/ai/check-copyright`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mediaType: 'exe', filename: 'bad.exe' }),
  });
  assert.equal(bad.status, 400);

  const ok = await fetch(`${baseUrl}/api/ai/check-copyright`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mediaType: 'video', filename: 'tiktok_clip.mp4', durationSec: 12 }),
  });
  assert.equal(ok.status, 200);
  const data = await ok.json();
  assert.equal(data.verdict, 'high');
  assert.equal(data.aiVerified, true);
});
