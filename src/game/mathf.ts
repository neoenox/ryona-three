// UnityEngine.Mathf のうち、移植したコードが使う関数だけを同じ意味で持つ。
// Unity の定義に合わせる（Lerp は t を 0..1 に丸める、SmoothStep は from/to の間をエルミート補間）。

export const Mathf = {
  clamp(value: number, min: number, max: number): number {
    return value < min ? min : value > max ? max : value;
  },

  clamp01(value: number): number {
    return value < 0 ? 0 : value > 1 ? 1 : value;
  },

  /** t は 0..1 に丸める（Unity の Lerp と同じ。丸めない版は lerpUnclamped）。 */
  lerp(a: number, b: number, t: number): number {
    return a + (b - a) * Mathf.clamp01(t);
  },

  lerpUnclamped(a: number, b: number, t: number): number {
    return a + (b - a) * t;
  },

  /** Unity の Mathf.SmoothStep。t を 0..1 に丸めてから 3t² − 2t³ で補間する。 */
  smoothStep(from: number, to: number, t: number): number {
    t = Mathf.clamp01(t);
    t = -2 * t * t * t + 3 * t * t;
    return to * t + from * (1 - t);
  },

  /** current を target へ最大 maxDelta だけ近づける（行き過ぎない）。 */
  moveTowards(current: number, target: number, maxDelta: number): number {
    if (Math.abs(target - current) <= maxDelta) return target;
    return current + Math.sign(target - current) * maxDelta;
  },
};
