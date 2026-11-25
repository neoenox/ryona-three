// PauseMenu.cs の移植（状態機械の部分）。Esc（パッドはスタート）で一時停止。音量・カメラ感度・やり直し・終了をここにまとめる。
// タイトル表示中は動かない（あちらが timeScale を握っているため）。UI は呼び出し側で作り、ここは値と文言と時間の止め方を持つ。
import { Mathf } from '../unity/math';
import type { TimeScaleHost } from './titleGate';

/** そのフレームで押された操作（wasPressedThisFrame 相当）。 */
export interface PauseInput {
  toggle: boolean;
  left: boolean;
  right: boolean;
  up: boolean;
  down: boolean;
  restart: boolean;
  quit: boolean;
}

export interface PauseSfx { masterVolume: number; playStep(): void }
export interface PauseCamera { mouseSensitivity: number }

export interface PauseHost {
  readonly time: TimeScaleHost;
  /** タイトルが出ている間 true（触らない）。 */
  titleAlive(): boolean;
  /** ヒットストップが残っているか。残っているなら再開時に時間を 1 にしない。 */
  hitStopActive(): boolean;
  readonly sfx: PauseSfx | null;
  readonly camera: PauseCamera | null;
  restart(): void;
  quit(): void;
  log?(message: string): void;
}

export const VolumeStep = 0.1;
export const SensitivityStep = 0.5;
export const SensitivityMin = 0.5;
export const SensitivityMax = 8;
/** 音量・感度が取れないときの表示用の既定値。 */
const DefaultVolume = 0.4;
const DefaultSensitivity = 2.2;

export const PauseLines = {
  title: 'PAUSE',
  volume: '音量',
  sensitivity: 'カメラ感度',
  hint: 'R：はじめから　　Q：終了　　Esc：再開',
} as const;

export class PauseMenu {
  private _paused = false;
  /** 見た目の確認用（-pauseshot）: 2 秒後に自分で開いて撮り、0.4 秒後に閉じる。 */
  private shotPath: string | null;
  private resumeAt = 0;
  volumeText = `${Math.round(DefaultVolume * 100)} %`;
  sensitivityText = DefaultSensitivity.toFixed(1);

  constructor(private readonly host: PauseHost, shotPath: string | null = null, private readonly onShot: (path: string) => void = () => {}) {
    this.shotPath = shotPath;
  }

  /** いま一時停止中か（他のシステムが timeScale を触る前の判定に使う）。 */
  get isPaused(): boolean { return this._paused; }
  get visible(): boolean { return this._paused; }

  private log(m: string) { this.host.log?.(m); }

  /** unscaledTime は止まっていても進む経過時間（秒）。 */
  update(unscaledTime: number, input: PauseInput): void {
    // タイトルが出ている間は触らない
    if (this.host.titleAlive()) return;

    // 見た目の確認: 開く → 撮る → 自動で閉じる
    if (this.shotPath !== null && unscaledTime >= 2) {
      this.pause();
      this.onShot(this.shotPath);
      this.log(`[Pause] 撮影 ${this.shotPath}`);
      this.shotPath = null;
      this.resumeAt = unscaledTime + 0.4;
    }
    if (this.resumeAt > 0 && unscaledTime >= this.resumeAt) {
      this.resumeAt = 0;
      this.resume();
    }

    if (input.toggle) {
      if (this._paused) this.resume(); else this.pause();
      return;
    }
    if (!this._paused) return;

    if (input.left) this.stepVolume(-VolumeStep);
    if (input.right) this.stepVolume(VolumeStep);
    if (input.up) this.stepSensitivity(SensitivityStep);
    if (input.down) this.stepSensitivity(-SensitivityStep);
    if (input.restart) this.restart();
    if (input.quit) this.host.quit();
  }

  pause(): void {
    this._paused = true;
    this.host.time.timeScale = 0;
    this.refreshStatus();
    this.log('[Pause] 一時停止');
  }

  resume(): void {
    this._paused = false;
    // ヒットストップが残っているなら、そちらの復帰に任せる（ここで 1 にすると、止めている途中の打撃が止まったまま動き出す）。
    this.host.time.timeScale = this.host.hitStopActive() ? 0 : 1;
    this.log('[Pause] 再開');
  }

  restart(): void {
    this.host.time.timeScale = 1;
    this.log('[Pause] やり直し');
    this.host.restart();
  }

  stepVolume(delta: number): void {
    const sfx = this.host.sfx;
    if (!sfx) return;
    sfx.masterVolume = Mathf.clamp01(sfx.masterVolume + delta);
    sfx.playStep(); // 変わったことを耳で確認できるように
    this.refreshStatus();
  }

  stepSensitivity(delta: number): void {
    const cam = this.host.camera;
    if (!cam) return;
    cam.mouseSensitivity = Mathf.clamp(cam.mouseSensitivity + delta, SensitivityMin, SensitivityMax);
    this.refreshStatus();
  }

  refreshStatus(): void {
    const volume = this.host.sfx ? this.host.sfx.masterVolume : DefaultVolume;
    const sensitivity = this.host.camera ? this.host.camera.mouseSensitivity : DefaultSensitivity;
    this.volumeText = `${Math.round(volume * 100)} %`;
    this.sensitivityText = sensitivity.toFixed(1);
  }
}
