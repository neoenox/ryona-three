// BeltScreenLock.cs の移植。アリーナ（ウェーブ）の画面ロック。中心は lockAt で外から決める。
// 歩ける範囲はカメラの投影から毎回測る（奥行きで見える幅が変わるため、固定値だと画面外まで歩ける）。
import { RyonaConfig } from './config/ryonaConfig';

export interface BeltLockCamera {
  gateMaxX: number;
  gateMinX: number;
  snapTo(x: number): void;
  screenHalfWidth(z: number): number;
}
export interface BeltLockMotor {
  forwardLimitX: number;
  backLimitX: number;
  readonly position: { readonly z: number };
}

export class BeltScreenLock {
  /** カメラから測れないときだけ使う予備値（画面の半幅 m）。 */
  halfWidth = 3.2;
  /** 画面の端からこれだけ内側まで歩ける（m）。 */
  edgeMargin = 0.5;
  /** ロック中にカメラが動ける範囲（m）。 */
  gateRange = 0.5;

  private _lockX = Number.NaN;
  private widthLogged = false;

  constructor(readonly camera: BeltLockCamera | null, readonly motor: BeltLockMotor | null, private readonly log: (m: string) => void = () => {}) {
    this.applyConfig();
    RyonaConfig.onChanged(() => this.applyConfig());
  }

  applyConfig(): void {
    const s = RyonaConfig.instance.BeltLock;
    this.halfWidth = s.HalfWidth;
    this.edgeMargin = s.EdgeMargin;
    this.gateRange = s.GateRange;
  }

  get isLocked(): boolean { return !Number.isNaN(this._lockX); }
  get lockX(): number { return this._lockX; }

  /** アリーナをロックする。initial=true のときだけカメラを即座に中心へ寄せる。 */
  lockAt(centerX: number, initial = false): void {
    this._lockX = centerX;
    this.widthLogged = false;
    if (initial && this.camera) this.camera.snapTo(this._lockX);
    this.log(`[Screen] lock x=${this._lockX.toFixed(2)} initial=${initial}`);
  }

  /** ロックを外し、歩行とカメラの制限を戻す。 */
  release(): void {
    if (!this.isLocked) return;
    this._lockX = Number.NaN;
    if (this.motor) {
      this.motor.forwardLimitX = Number.POSITIVE_INFINITY;
      this.motor.backLimitX = Number.NEGATIVE_INFINITY;
    }
    if (this.camera) {
      this.camera.gateMaxX = Number.POSITIVE_INFINITY;
      this.camera.gateMinX = Number.NEGATIVE_INFINITY;
    }
    this.log('[Screen] unlock');
  }

  /** 毎フレーム（LateUpdate）。ロック中だけ、歩ける幅とカメラのゲートを更新する。 */
  lateUpdate(): void {
    if (!this.isLocked) return;
    const center = this._lockX;
    const half = this.camera ? this.camera.screenHalfWidth(this.motor ? this.motor.position.z : 0) : this.halfWidth;
    const inner = Math.max(0.2, half - Math.max(0, this.edgeMargin));
    if (!this.widthLogged) {
      this.widthLogged = true;
      this.log(`[Screen] walkable=${(2 * inner).toFixed(2)}m half=${half.toFixed(2)} margin=${this.edgeMargin.toFixed(2)}`);
    }
    if (this.motor) {
      this.motor.forwardLimitX = center + inner;
      this.motor.backLimitX = center - inner;
    }
    if (this.camera) {
      // カメラのゲートは「歩ける幅」まで開ける（それに従来の揺れ幅を足す）。
      // 中心 ±gateRange（0.5m）に固定していたため、レーンの端まで歩かれるとカメラが彼女の真横に残り、
      // 体が画面の端で切れていた（実測: 腰の表示 x=0.03）。歩ける幅は画面幅から測っているので、
      // 同じ幅までカメラが横に追えば必ず画に収まる（ロック中でもレーンの端でカメラが追従する）。
      const range = Math.max(0.5, this.gateRange);
      this.camera.gateMaxX = center + inner + range;
      this.camera.gateMinX = center - inner - range;
    }
  }
}
