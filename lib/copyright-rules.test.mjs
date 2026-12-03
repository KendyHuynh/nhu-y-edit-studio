import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getAspectDimensions,
  mergeCopyrightVerdict,
  runLocalCopyrightPrecheck,
  sanitizeSvgMarkup,
  sanitizeUserPromptForCopyright,
} from './copyright-rules.js';

test('getAspectDimensions returns expected presets and fallback', () => {
  assert.deepEqual(getAspectDimensions('16:9'), { w: 1280, h: 720, label: '16:9 Ngang (YouTube)' });
  assert.deepEqual(getAspectDimensions('9:16'), { w: 720, h: 1280, label: '9:16 Dọc (TikTok / Reels / Shorts)' });
  assert.equal(getAspectDimensions('unknown').w, 1280);
});

test('sanitizeUserPromptForCopyright detects copyrighted franchises', () => {
  const flagged = sanitizeUserPromptForCopyright('Vẽ Doraemon và Naruto đi uống trà sữa');
  assert.equal(flagged.hasCopyrightedIpMention, true);
  assert.equal(flagged.matchedIps.length, 2);
  assert.match(flagged.safetyDirective, /DO NOT depict any copyrighted characters/);

  const clean = sanitizeUserPromptForCopyright('Cô gái anime tóc ngắn uống trà sữa bên cửa sổ mưa');
  assert.equal(clean.hasCopyrightedIpMention, false);
  assert.equal(clean.matchedIps.length, 0);
});

test('runLocalCopyrightPrecheck flags watermark, IP, and commercial audio files', () => {
  const tikTokClip = runLocalCopyrightPrecheck({ filename: 'snaptik_tiktok_dance.mp4', mediaType: 'video' });
  assert.equal(tikTokClip.verdict, 'high');
  assert.ok(tikTokClip.issues.length > 0);

  const animeImg = runLocalCopyrightPrecheck({ filename: 'doraemon_wallpaper.png', mediaType: 'image' });
  assert.equal(animeImg.verdict, 'high');

  const commercialSong = runLocalCopyrightPrecheck({ filename: 'Son Tung MTP - Official MV.mp3', mediaType: 'audio' });
  assert.equal(commercialSong.verdict, 'high');

  const unknownAudio = runLocalCopyrightPrecheck({ filename: 'nhac_nen_123.mp3', mediaType: 'audio' });
  assert.equal(unknownAudio.verdict, 'warning');

  const aiOriginal = runLocalCopyrightPrecheck({ filename: 'anime_scene_1.png', mediaType: 'image', source: 'ai-anime-original' });
  assert.equal(aiOriginal.verdict, 'safe');
  assert.equal(aiOriginal.score, 98);
});

test('mergeCopyrightVerdict preserves stricter local high-risk verdict', () => {
  const localHigh = runLocalCopyrightPrecheck({ filename: 'tiktok_reup_clip.mp4', mediaType: 'video' });
  const merged = mergeCopyrightVerdict(localHigh, {
    verdict: 'safe',
    score: 90,
    youtubeRisk: 'Thấp',
    tiktokRisk: 'Thấp',
    summary: 'Không thấy watermark rõ',
    issues: [],
    recommendations: ['Thay bằng cảnh gốc'],
    safeAnimePrompt: 'Cô gái anime nhảy hiện đại trên sân thượng',
  });
  assert.equal(merged.verdict, 'high');
  assert.equal(merged.youtubeRisk, 'Cao');
  assert.equal(merged.safeAnimePrompt, 'Cô gái anime nhảy hiện đại trên sân thượng');
});

test('sanitizeSvgMarkup strips scripts, event handlers, foreignObject, and external links', () => {
  const malicious = `Here is your SVG:
    <svg viewBox="0 0 1280 720" onload="alert(1)">
      <script>alert('xss')</script>
      <foreignObject><body><iframe src="https://evil.test"></iframe></body></foreignObject>
      <rect width="1280" height="720" fill="#1e293b" onclick="steal()" />
      <image href="https://evil.test/track.png" width="10" height="10" />
      <circle cx="640" cy="360" r="120" fill="#f472b6" />
    </svg>`;
  const clean = sanitizeSvgMarkup(malicious, 1280, 720);
  assert.ok(clean);
  assert.doesNotMatch(clean, /<script/i);
  assert.doesNotMatch(clean, /foreignObject/i);
  assert.doesNotMatch(clean, /onload=/i);
  assert.doesNotMatch(clean, /onclick=/i);
  assert.doesNotMatch(clean, /https:\/\/evil\.test/i);
  assert.match(clean, /<circle cx="640" cy="360" r="120" fill="#f472b6"/);
  assert.match(clean, /xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
});
