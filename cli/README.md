# Như Ý Edit Studio — Background CLI Video Pipeline

Pipeline dòng lệnh (Node.js 22 ESM, **không cần cài thêm thư viện ngoài**) giúp tự động lập dàn ý nhiều phần, phân rã cảnh, sinh tài nguyên, dựng video MP4 bằng FFmpeg ở chế độ chạy ngầm (`--background`) và theo dõi tiến trình theo thời gian thực qua `progress.json` / HTTP Webhook / `/api/jobs`.

## Kiến trúc mã nguồn

```text
cli/
├── video-cli.mjs          # Entrypoint CLI: run | status | logs | stop | list
├── config.mjs             # Cấu hình mặc định, tỉ lệ khung hình, giới hạn an toàn, arg parser
├── retry-policy.mjs       # Giữ 1 model cố định, nhận diện quá tải (high demand/429/503), backoff waiting & paused
├── tracker.mjs            # EventEmitter + ghi progress.json atomic + events.jsonl + Webhook POST
├── story-planner.mjs      # Tự động chia nhiều phần (part_1..N) + style_bible + phân rã cảnh (p1_s1..)
├── asset-generator.mjs    # Sinh ảnh HD/Clip từng cảnh, phụ đề SRT, nhạc Ambient WAV & Gemini TTS
├── video-builder.mjs      # Kiểm tra FFmpeg, dựng Ken Burns MP4 từng cảnh, ghép xfade + audio + SRT
└── cli-pipeline.test.mjs  # Kiểm thử tự động toàn bộ quy trình CLI (bao gồm waiting/paused/resume)
```

## Ví dụ lệnh chạy thực tế

### 1. Chạy ngầm tự động hoàn toàn từ 1 ý tưởng (tự chia phần & chia cảnh -> xuất MP4)
```bash
GEMINI_API_KEY="AIza..." node cli/video-cli.mjs run \
  --idea "Hành trình một cô gái trẻ mở tiệm trà sữa ấm cúng giữa phố mưa" \
  --model gemini-3.8-flash \
  --max-retries 5 \
  --retry-delays 5,10,20,30,45 \
  --target-duration 30 \
  --parts 3 \
  --style lofi \
  --aspect 9:16 \
  --music ambient \
  --background
```

### 2. Chỉ lập dàn ý đa phần & xuất `storyboard.json` để xem trước (`--plan-only`)
```bash
node cli/video-cli.mjs run \
  --idea "3 mẹo dựng video mượt cho người mới bắt đầu" \
  --parts 3 \
  --aspect 16:9 \
  --plan-only
```

### 3. Cơ chế giữ nguyên 1 model & tự chờ (`waiting`) / tạm dừng (`paused`) khi gặp quá tải
- Luôn dùng cố định đúng 1 model đã cấu hình (`--model` hoặc biến môi trường `GEMINI_MODEL`, mặc định `gemini-3.8-flash`) — **KHÔNG** tự ý chuyển sang model khác khi gặp lỗi `"This model is currently experiencing high demand"` hoặc HTTP `429`/`503`.
- Khi quá tải tạm thời, cảnh chuyển sang trạng thái `waiting` (ghi rõ `wait_reason`, `retry_count`, `wait_seconds`, `next_retry_at` vào `progress.json` và đẩy webhook `scene:waiting`), sau đó tự thử lại theo lịch giãn cách (`--retry-delays` / `AI_RETRY_DELAYS_SEC`, tối đa `--max-retries` / `AI_MAX_RETRIES`).
- Nếu vượt quá số lần thử tối đa mà model chưa hồi phục, job và cảnh đó chuyển sang `paused` (`can_resume: true`) — **giữ nguyên toàn bộ các cảnh đã `completed`** để khi chạy `--resume` sẽ tiếp tục ngay tại cảnh đang dở mà không làm lại cảnh cũ.

### 4. Theo dõi tiến trình, xem log real-time và dừng tác vụ chạy ngầm
```bash
# Liệt kê tất cả job
node cli/video-cli.mjs list

# Xem trạng thái chi tiết từng giai đoạn / từng phần / từng cảnh (thêm --watch để cập nhật liên tục)
node cli/video-cli.mjs status --job-id job_20261203_143000_ab12 --watch

# Xuất JSON tiến trình cho script/dashboard bên ngoài
node cli/video-cli.mjs status --job-id job_20261203_143000_ab12 --json

# Xem log real-time của worker ngầm
node cli/video-cli.mjs logs --job-id job_20261203_143000_ab12 --follow

# Dừng an toàn tác vụ đang chạy ngầm
node cli/video-cli.mjs stop --job-id job_20261203_143000_ab12
```

### 5. Chạy tiếp (`--resume`) từ cảnh bị `paused` / gián đoạn + gửi Webhook
```bash
node cli/video-cli.mjs run \
  --job-id job_20261203_143000_ab12 \
  --resume \
  --webhook-url "https://your-dashboard.example.com/api/video-progress" \
  --background
```

### 6. Giới hạn an toàn (tránh phình quá nhiều phần/cảnh)
Mặc định: `--max-parts 6`, `--max-scenes-per-part 5`, `--max-total-scenes 24` (có thể tùy chỉnh qua flag).

## Cấu trúc `progress.json` mẫu

```json
{
  "job_id": "job_20261203_143000_ab12",
  "pid": 48120,
  "pinned_model": "gemini-3.8-flash",
  "status": "waiting",
  "can_resume": true,
  "resume_count": 0,
  "current_stage": "scene_assets",
  "progress_pct": 42,
  "message": "Cảnh p1_s2 đang chờ model gemini-3.8-flash (lần 2/5, chờ 10s)",
  "wait_info": {
    "model": "gemini-3.8-flash",
    "scene_id": "p1_s2",
    "attempt": 2,
    "max_retries": 5,
    "wait_seconds": 10,
    "next_retry_at": "2026-12-03T14:30:35.000Z",
    "reason": "This model is currently experiencing high demand"
  },
  "started_at": "2026-12-03T14:30:00.120Z",
  "updated_at": "2026-12-03T14:30:25.000Z",
  "ended_at": null,
  "output_video_path": null,
  "storyboard_path": "/path/to/jobs/job_20261203_143000_ab12/storyboard.json",
  "error": null,
  "stages": {
    "script_generation": { "status": "completed", "progress_pct": 100 },
    "scene_assets":      { "status": "waiting", "progress_pct": 50 },
    "video_rendering":   { "status": "pending", "progress_pct": 0 }
  },
  "parts": [
    { "part_id": "part_1", "title": "Phần 1: Mở đầu & Hook", "status": "waiting", "progress_pct": 50 }
  ],
  "scenes": [
    {
      "scene_key": "scene_1",
      "scene_id": "p1_s1",
      "part_id": "part_1",
      "title": "Mở đầu quán nhỏ",
      "status": "completed",
      "progress_pct": 100,
      "retry_count": 0,
      "output_path": "/path/to/jobs/job_20261203_143000_ab12/assets/p1_s1.svg",
      "error": null
    },
    {
      "scene_key": "scene_2",
      "scene_id": "p1_s2",
      "part_id": "part_1",
      "title": "Chi tiết pha chế",
      "status": "waiting",
      "progress_pct": 30,
      "retry_count": 2,
      "wait_reason": "This model is currently experiencing high demand",
      "wait_seconds": 10,
      "next_retry_at": "2026-12-03T14:30:35.000Z",
      "error": null
    }
  ]
}
```
