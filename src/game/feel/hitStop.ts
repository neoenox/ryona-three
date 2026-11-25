// Feel/HitStop.cs の移植。当たった瞬間だけ時計を止めて打撃の重さを作る。
// Unity の Time.timeScale / MonoBehaviour / PauseMenu / TitleGate 依存は、入力（timeScale の getter/setter とフラグ）で受け取る。

export interface HitStopEnv {
  timeScale(): number;
  setTimeScale(v: number): void;
  isPaused(): boolean;
  hasTitleGate(): boolean;
  log?(message: string): void;
}

/** ヒットストップ。残り時間は unscaled 秒で測る。 */
export class HitStop {
  private remaining = 0;
  private restoreScale = 1;
  private running = false;
  constructor(private readonly env: HitStopEnv) {}

  get isActive(): boolean { return this.remaining > 0; }

  /** seconds 秒だけ時間を止める。連打では残り時間の長い方を採用する。 */
  play(seconds: number): void {
    if (seconds <= 0) return;
    if (this.remaining <= 0) {
      const s = this.env.timeScale();
      this.restoreScale = s > 0 ? s : 1;
    }
    this.remaining = Math.max(this.remaining, seconds);
    this.env.setTimeScale(0);
    this.running = true;
  }

  /** unscaled の経過秒で計時する。false を返したら復帰させる。 */
  tick(unscaledDelta: number): boolean {
    if (this.remaining <= 0) return false;
    this.remaining = Math.max(0, this.remaining - unscaledDelta);
    return this.remaining > 0;
  }

  /** 保存しておいた timeScale へ戻す（何度呼んでも安全）。 */
  restoreNow(): void {
    this.remaining = 0;
    this.running = false;
    if (this.env.isPaused() || this.env.hasTitleGate()) return;
    this.env.setTimeScale(this.restoreScale);
  }

  /** ドライバの毎フレーム処理（C# の HitStopRunner.ResumeRoutine 相当）。 */
  update(unscaledDelta: number): void {
    if (!this.running) return;
    if (!this.tick(unscaledDelta)) this.restoreNow();
  }

  /** 無効化・アプリ終了時に止まったままにならないようにする。 */
  disable(): void { this.restoreNow(); }
}
