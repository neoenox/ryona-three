// Feel/HitFlash.cs の移植。被弾した瞬間、画面の縁が赤くにじむ（中央は空ける）。
// IMGUI の代わりに、描画用の値（色・アルファ・ビネットの 1 チャンネル画像）を返す。
import { Mathf } from '../../unity/math';

/** ビネットの 1 チャンネル画像（0..255）。C# の BuildVignette と同じ式。 */
export function buildVignetteAlpha(size = 128): Uint8Array {
  const px = new Uint8Array(size * size);
  const half = size * 0.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x + 0.5 - half) / half;
      const dy = (y + 0.5 - half) / half;
      // 円ではなく「四角い枠」で濃くする
      const r = Math.max(Math.abs(dx), Math.abs(dy));
      let a = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.55, 1.02, r));
      a *= a;
      px[y * size + x] = Math.round(a * 255);
    }
  }
  return px;
}

export interface HitFlashTuning {
  hitAlpha: number;
  fadeSeconds: number;
  tint: { r: number; g: number; b: number };
}

export const defaultHitFlashTuning: HitFlashTuning = {
  hitAlpha: 0.40,
  fadeSeconds: 0.40,
  tint: { r: 0.62, g: 0.05, b: 0.05 },
};

/** 被弾フラッシュ。 */
export class HitFlash {
  private peak = 0;
  private remaining = 0;
  readonly tuning: HitFlashTuning;
  readonly vignette: Uint8Array;

  constructor(tuning: Partial<HitFlashTuning> = {}, size = 128) {
    this.tuning = { ...defaultHitFlashTuning, ...tuning };
    this.vignette = buildVignetteAlpha(size);
  }

  /** 検証用。いま最大の濃さで光らせる。 */
  flashNow(alpha: number): void {
    this.peak = Mathf.clamp01(alpha);
    this.remaining = this.tuning.fadeSeconds;
  }

  /** 被弾（C# の OnHitReceived）。連打では濃い方を採用する（足し算しない）。 */
  onHitReceived(): void {
    const live = this.remaining > 0
      ? this.peak * Mathf.clamp01(this.remaining / this.tuning.fadeSeconds) : 0;
    this.peak = Math.max(live, this.tuning.hitAlpha);
    this.remaining = this.tuning.fadeSeconds;
  }

  /** ヒットストップ中（timeScale 0）でも消えるよう unscaled 秒で進める。 */
  update(unscaledDelta: number): void {
    if (this.remaining <= 0) return;
    this.remaining = Math.max(0, this.remaining - unscaledDelta);
  }

  /** 現在の描画アルファ（0 なら描画しない）。 */
  get alpha(): number {
    if (this.remaining <= 0) return 0;
    const t = Mathf.clamp01(this.remaining / this.tuning.fadeSeconds);
    return this.peak * t * t;
  }

  get isActive(): boolean { return this.remaining > 0; }
}
