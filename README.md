# Như Ý Edit Studio

Ứng dụng dựng video trực quan dành cho người **không rành edit video**, kết hợp bố cục trực quan **2 màn hình (`XEM TRƯỚC` / `KẾT QUẢ VIDEO`) + Deck cảnh phim + Mixer 4 kênh** với các nguyên lý xưởng phim Motion Graphics (Spring Physics, `window.seek(t)`, lưới nhịp BPM, Brand Kit chống kiểu "AI rẻ tiền", tự chấm 8 tiêu chí đạt 8/10 và Contact Sheet), tích hợp sẵn **Firebase Cloud Firestore** và **kho dữ liệu mẫu**.

---

## Tính năng nổi bật

- **Hướng dẫn từng bước (`BƯỚC KẾ TIẾP + GO`):** Tự động nhắc thao tác tiếp theo cho người mới.
- **2 màn hình Xem trước & Kết quả trực tiếp:** Cắt đầu/cuối, chỉnh màu 1 chạm, tốc độ phát, phụ đề ngắn và nút đỏ **`ĐƯA LÊN (Enter)`**.
- **Chuyển động lò xo (`Spring Physics`) & hợp đồng `window.seek(t)`:** Công thức lò xo đóng (`Mềm 170/18`, `Dứt khoát`, `Nảy vui`), đảm bảo mượt và xác định 100% theo mốc thời gian `t`.
- **Khớp lưới nhịp BPM (`Khớp lưới nhịp`):** Tự động căn độ dài mọi cảnh vào đúng nhịp trống theo BPM nhạc nền (`76–128 BPM`).
- **Tự hạ nhạc (`Auto-Ducking`) & Mixer 4 kênh + SFX `F1–F8`:** Tự nhỏ nhạc nền khi có tiếng nói, tích hợp bộ giới hạn chống vỡ tiếng `-1 dBFS` và 8 hiệu ứng (`Whoosh`, `Riser`, `Ting`, `Clap`, `Kick`, `Pop`, `Mở chốt`, `Nhấn ý`).
- **Brand Kit & Xuất `brand.md`:** Tải logo thật + chọn 3 màu thương hiệu áp dụng xuyên suốt mọi Slide và Tiêu đề, bật chế độ chống hiệu ứng rẻ tiền.
- **Tự chấm 8 tiêu chí (chuẩn ≥ 8/10) & `Contact Sheet`:** Tự chấm 8 tiêu chí, sửa 3 điểm yếu nhất bằng 1 bấm và xuất ảnh tổng hợp 12 khung hình (`.png`).
- **Xuất đa tỉ lệ từ 1 nguồn:** Xuất trực tiếp `16:9` (YouTube), `9:16` (TikTok/Reels), `1:1` (Facebook), `4:5` (Instagram) ở chế độ Nháp nhanh (`540p`) hoặc Chuẩn đẹp (`HD`).
- **Firebase Cloud Firestore & Kho Dữ Liệu (`Cloud & Data`):** Lưu/mở dự án, chuyển nhanh 4 Brand Kit, lưu lịch sử xuất video — tự động đồng bộ Firestore hoặc chạy offline với `LocalStorage`.

---

## Cấu trúc thư mục

```text
nhu-y-edit-studio/
├── firebase.json                 # Cấu hình Firebase Hosting + Firestore
├── .firebaserc                   # Khai báo Project ID mặc định cho Firebase CLI
├── firestore.rules               # Luật bảo mật Firestore cho 5 collections
├── firestore.indexes.json        # Index tối ưu truy vấn projects & renderLogs
├── package.json                  # Các lệnh chạy local, seed Firestore và deploy
├── .github/workflows/
│   └── deploy-pages.yml          # Tự động triển khai lên GitHub Pages
├── data/                         # Nguồn dữ liệu mẫu & script nạp Firestore
│   ├── templates.json            # 6 kịch bản dựng video chuẩn xưởng phim
│   ├── brand-kits.json           # 4 bộ nhận diện thương hiệu mẫu
│   ├── music-presets.json        # 6 preset nhạc nền theo BPM
│   ├── sample-projects.json      # 3 dự án mẫu hoàn chỉnh (16:9, 9:16, 4:5)
│   └── seed-firestore.mjs        # Script CLI nạp toàn bộ data/*.json lên Firestore
└── public/                       # Thư mục web tĩnh (Firebase Hosting / GitHub Pages)
    ├── index.html                # Ứng dụng Như Ý Edit Studio
    ├── firebase-config.js        # Điền firebaseConfig của dự án Firebase tại đây
    ├── js/firebase-service.js    # Module kết nối Firebase Auth + Firestore + Local fallback
    └── data/*.json               # Bản sao dữ liệu tĩnh cho trình duyệt tải nhanh
```

---

## Chạy thử ngay trên máy (Local)

```bash
npm run dev
```

Mở trình duyệt tại `http://localhost:5173`. Ứng dụng chạy ngay lập tức với đầy đủ dữ liệu mẫu và lưu trình duyệt (`LocalStorage`) mà không cần cấu hình gì thêm.

---

## Kết nối Firebase & Nạp dữ liệu mẫu

### Bước 1: Tạo dự án Firebase miễn phí
1. Truy cập [Firebase Console](https://console.firebase.google.com/) → **Add project** (ví dụ `nhu-y-edit-studio`).
2. Vào **Build → Firestore Database → Create database** (chọn vùng `asia-southeast1` Singapore cho tốc độ nhanh tại Việt Nam).
3. Vào **Build → Authentication → Sign-in method** → bật **Anonymous** (Đăng nhập ẩn danh).
4. Vào **Project Settings → Your apps → Add Web App (`</>`)** để lấy đoạn `firebaseConfig`.

### Bước 2: Kết nối & Nạp Data mẫu (2 cách)

**Cách 1 — Trực tiếp trên giao diện web (không cần gõ lệnh):**
1. Mở ứng dụng → bấm nút **`Cloud & Data`** trên thanh công cụ → chọn tab **`Kết nối Firebase`**.
2. Dán JSON `firebaseConfig` vào ô nhập → bấm **`Kết nối Firebase`**.
3. Bấm **`Nạp Data mẫu lên Firestore`** — toàn bộ 6 kịch bản, 4 Brand Kit, 6 nhạc BPM và 3 dự án mẫu sẽ được nạp ngay vào Cloud Firestore.

**Cách 2 — Cấu hình cố định trong repo & nạp bằng CLI:**
1. Dán cấu hình vào [`public/firebase-config.js`](public/firebase-config.js) và cập nhật Project ID trong [`.firebaserc`](.firebaserc).
2. Triển khai luật Firestore & Hosting:
   ```bash
   npm install -g firebase-tools
   firebase login
   firebase deploy
   ```
3. (Tùy chọn) Nạp data mẫu qua CLI bằng Service Account:
   ```bash
   npm install firebase-admin
   # Đặt file tải từ Project Settings -> Service accounts thành ./serviceAccountKey.json
   npm run seed:firebase
   ```

---

## Cấu trúc Cloud Firestore

| Collection | Mục đích | Dữ liệu mẫu kèm theo |
|---|---|---|
| `templates` | Kho kịch bản 1 chạm (BPM, Spring, khung hình) | 6 kịch bản (`data/templates.json`) |
| `brandKits` | Bộ logo & bảng màu thương hiệu | 4 Brand Kits (`data/brand-kits.json`) |
| `musicPresets` | Thư viện nhạc nền khớp lưới nhịp | 6 preset 76–128 BPM (`data/music-presets.json`) |
| `projects` | Dự án video của người dùng & dự án mẫu | 3 dự án mẫu 16:9 / 9:16 / 4:5 (`data/sample-projects.json`) |
| `renderLogs` | Lịch sử tự chấm 8/10 & xuất video | Tự ghi nhận khi xuất video |
