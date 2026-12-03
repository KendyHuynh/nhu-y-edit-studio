/**
 * Như Ý Edit Studio — Single-Model Wait & Controlled Backoff Retry Policy
 *
 * Nguyên tắc cốt lõi:
 * - Khi gặp lỗi quá tải tạm thời (429 / 503 / "This model is currently experiencing high demand" / overload),
 *   TUYỆT ĐỐI KHÔNG tự ý đổi sang model khác và KHÔNG hủy các cảnh đã hoàn thành.
 * - Đưa cảnh/job vào trạng thái `waiting` với lý do, lần thử hiện tại, thời gian chờ kế tiếp & thời điểm thử lại.
 * - Tự động thử lại theo lịch backoff giãn cách (mặc định: 5s, 10s, 20s, 30s, 45s; tùy chỉnh qua flag/env).
 * - Nếu quá số lần thử tối đa mà model vẫn chưa hồi phục -> ném ModelOverloadPausedError (canResume: true).
 */

export const DEFAULT_RETRY_DELAYS_SEC = [5, 10, 20, 30, 45];
export const DEFAULT_MAX_RETRIES = 5;

export function parseRetryDelaysSec(raw) {
  if (Array.isArray(raw)) {
    const nums = raw.map((x) => Number(x)).filter((n) => Number.isFinite(n) && n >= 0);
    return nums.length ? nums : [...DEFAULT_RETRY_DELAYS_SEC];
  }
  if (typeof raw === 'string' && raw.trim()) {
    const nums = raw.split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n >= 0);
    if (nums.length) return nums;
  }
  return [...DEFAULT_RETRY_DELAYS_SEC];
}

export function isTransientOverloadError(errOrStatus, maybeMessage = '') {
  const status = typeof errOrStatus === 'number'
    ? errOrStatus
    : Number(errOrStatus?.status || errOrStatus?.statusCode || 0);
  const msg = typeof errOrStatus === 'string'
    ? errOrStatus
    : String(maybeMessage || errOrStatus?.message || errOrStatus || '');

  if (status === 429 || status === 503 || status === 502 || status === 504 || status === 500) {
    return true;
  }
  return /experiencing high demand|high demand|overloaded|temporarily unavailable|service unavailable|RESOURCE_EXHAUSTED|rate.?limit|too many requests|try again later|capacity|ECONNRESET|ETIMEDOUT|fetch failed/i.test(msg);
}

export class ModelOverloadPausedError extends Error {
  constructor({ model, attempts, maxRetries, reason, sceneId = null }) {
    super(`Model "${model}" vẫn đang quá tải sau ${attempts}/${maxRetries} lần thử (${reason}). Tác vụ đã chuyển sang trạng thái tạm dừng (paused) và có thể chạy tiếp (resume) mà không mất các cảnh đã hoàn thành.`);
    this.name = 'ModelOverloadPausedError';
    this.code = 'MODEL_OVERLOAD_PAUSED';
    this.canResume = true;
    this.model = model;
    this.attempts = attempts;
    this.maxRetries = maxRetries;
    this.reason = reason;
    this.sceneId = sceneId;
  }
}

function sleepAbortable(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Tác vụ đã bị hủy trong lúc chờ model.'));
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(new Error('Tác vụ đã bị hủy trong lúc chờ model.'));
    };
    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Thực thi 1 lời gọi AI trên DUY NHẤT 1 model cố định với cơ chế chờ (waiting) + backoff có kiểm soát.
 */
export async function executePinnedModelWithRetry({
  model,
  sceneId = null,
  maxRetries = DEFAULT_MAX_RETRIES,
  retryDelaysSec = DEFAULT_RETRY_DELAYS_SEC,
  signal = null,
  sleepFn = null,
  onWaiting = null,
  onResumed = null,
  fn,
}) {
  const delays = parseRetryDelaysSec(retryDelaysSec);
  const limit = Math.max(0, Math.floor(Number(maxRetries ?? DEFAULT_MAX_RETRIES)));
  const doSleep = sleepFn || ((ms) => sleepAbortable(ms, signal));

  let retryCount = 0;
  while (true) {
    try {
      const result = await fn(retryCount);
      return result;
    } catch (err) {
      if (signal?.aborted) throw err;
      const transient = isTransientOverloadError(err);
      if (!transient) {
        throw err;
      }

      const reason = String(err?.message || err || 'Model đang quá tải tạm thời').slice(0, 260);
      if (retryCount >= limit) {
        throw new ModelOverloadPausedError({
          model,
          attempts: retryCount,
          maxRetries: limit,
          reason,
          sceneId,
        });
      }

      retryCount++;
      const waitSeconds = delays[Math.min(retryCount - 1, delays.length - 1)];
      const nextRetryAt = new Date(Date.now() + waitSeconds * 1000).toISOString();

      onWaiting?.({
        model,
        sceneId,
        attempt: retryCount,
        maxRetries: limit,
        waitSeconds,
        nextRetryAt,
        reason,
      });

      await doSleep(waitSeconds * 1000);

      onResumed?.({
        model,
        sceneId,
        attempt: retryCount,
        maxRetries: limit,
      });
    }
  }
}
