// Feel/FootstepSfx.cs の移植。足音と倒れたときの「ドサッ」。
// ProceduralSfx / CharacterAnimator / CameraShake 依存は入力（コールバック）で受け取る。
import { Mathf } from '../../unity/math';

/** 音の種類（ProceduralSfx.SfxId のうちここで使うもの）。 */
export type FootstepSfxId = 'step' | 'bodyDrop';

export interface FootstepSfxEnv {
  play(id: FootstepSfxId, volume: number, pitch: number): void;
  shake(amplitude: number, duration: number): void;
  log?(message: string): void;
}

/** 足音と着地音（VRM のロードを待って購読し直す必要は three.js 側では無いので、明示的な通知で動かす）。 */
export class FootstepSfx {
  /** 着地通知が来なかったときの代わりの秒数（既定 1.6）。 */
  bodyDropDelay = 1.6;
  private pendingBody = 0;
  private landedThisDown = false;
  private sawDown = false;
  private active = false;

  constructor(private readonly env: FootstepSfxEnv) {}

  /** ダウン状態の変化を毎フレーム渡す（C# の Update の判定部分）。 */
  update(dt: number, isDown: boolean): void {
    if (isDown && !this.sawDown) {
      this.sawDown = true;
      this.landedThisDown = false;
      this.pendingBody = this.bodyDropDelay;
    } else if (!isDown) {
      this.sawDown = false;
    }

    if (this.pendingBody > 0) {
      this.pendingBody -= dt;
      if (this.pendingBody <= 0 && !this.landedThisDown) {
        this.env.play('bodyDrop', 1, 1);
        this.landedThisDown = true;
      }
    }
  }

  /** 体が床に着いた瞬間（C# の OnBodyLanded）。音と画面の揺れを同時に出す。 */
  onBodyLanded(strength: number): void {
    if (this.landedThisDown) return;
    this.landedThisDown = true;
    this.pendingBody = 0;
    this.env.play('bodyDrop', Mathf.lerp(0.7, 1, strength), 1);
    this.env.shake(0.05 * strength, 0.14);
  }

  /** 歩行の接地（C# の OnFootstep）。速いほど強く、左右で少し高さを変える。 */
  onFootstep(side: number, planarSpeed: number, canPlay: boolean): void {
    if (!canPlay) return;
    const speed = Mathf.inverseLerp(0.5, 4.5, planarSpeed);
    const volume = Mathf.lerp(0.45, 1, speed);
    const pitch = side === 0 ? 1.03 : 0.97;
    this.env.play('step', volume, pitch);
  }

  reset(): void {
    this.pendingBody = 0;
    this.landedThisDown = false;
    this.sawDown = false;
    this.active = false;
  }

  get isPending(): boolean { return this.pendingBody > 0; }
  get hasLanded(): boolean { return this.landedThisDown; }
  get isActive(): boolean { return this.active; }
  setActive(v: boolean): void { this.active = v; }
}
