#!/usr/bin/env node
/**
 * Script nạp toàn bộ dữ liệu mẫu (data/*.json) lên Firebase Cloud Firestore qua CLI.
 *
 * Cách chạy:
 *   1. Cài firebase-admin:  npm install firebase-admin
 *   2. Tải Service Account JSON từ Firebase Console -> lưu thành ./serviceAccountKey.json
 *      (hoặc đặt biến môi trường GOOGLE_APPLICATION_CREDENTIALS=/path/to/key.json)
 *   3. Chạy: npm run seed:firebase
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');

function loadJson(filename) {
  return JSON.parse(readFileSync(resolve(__dirname, filename), 'utf8'));
}

async function main() {
  let admin;
  try {
    admin = await import('firebase-admin');
  } catch {
    console.error('Chưa cài firebase-admin. Hãy chạy: npm install firebase-admin');
    process.exit(1);
  }

  const keyPath = process.env.GOOGLE_APPLICATION_CREDENTIALS || resolve(rootDir, 'serviceAccountKey.json');
  if (!existsSync(keyPath)) {
    console.error(`Không tìm thấy file khóa dịch vụ tại: ${keyPath}`);
    console.error('Mẹo: Bạn cũng có thể nạp dữ liệu mẫu trực tiếp ngay trên giao diện web (nút Cloud & Data -> tab Firebase -> Nạp Data mẫu) mà không cần file khóa!');
    process.exit(1);
  }

  const serviceAccount = JSON.parse(readFileSync(keyPath, 'utf8'));
  const app = admin.default.initializeApp({
    credential: admin.default.credential.cert(serviceAccount)
  });
  const db = admin.default.firestore(app);

  const datasets = [
    { col: 'templates', items: loadJson('templates.json') },
    { col: 'brandKits', items: loadJson('brand-kits.json') },
    { col: 'musicPresets', items: loadJson('music-presets.json') },
    { col: 'projects', items: loadJson('sample-projects.json').map((p) => ({ ...p, updatedAt: Date.now() })) }
  ];

  let total = 0;
  for (const { col, items } of datasets) {
    const batch = db.batch();
    for (const item of items) {
      batch.set(db.collection(col).doc(item.id), item, { merge: true });
      total++;
    }
    await batch.commit();
    console.log(`✓ Đã nạp ${items.length} bản ghi vào collection "${col}"`);
  }

  console.log(`\n🎉 Hoàn tất! Đã nạp tổng cộng ${total} bản ghi dữ liệu mẫu lên Firestore.`);
  process.exit(0);
}

main().catch((err) => {
  console.error('Lỗi khi nạp dữ liệu:', err);
  process.exit(1);
});
