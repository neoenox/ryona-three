// TitleGate.cs の移植（状態機械の部分）。起動直後にタイトルを出し、何か押されたら 0.3 秒でフェードして開始する。
// 既定では出さない（すぐ遊べるようにするため）。-title を付けたときだけ出す。UI（DOM / Canvas）は呼び出し側で作り、ここは表示する文言・不透明度・時間の止め方だけを持つ。
import type { LaunchOptions } from './launchOptions';

/** このどれかが付いていたらタイトルを出さない（計測・撮影用）。 */
export const SkipFlags = [
  '-sfxaudition', '-encountertest', '-grappletest',
  '-holdlight', '-holdright', '-holdattack', '-holdmove', '-holdmash',
  '-hudshot', '-statlog', '-occlog', '-camlog', '-vrmlog',
] as const;

/** タイトルを出すか。-title が付いていて、かつスキップ用の引数が無いときだけ。 */
export function shouldShowTitle(options: LaunchOptions): boolean {
  if (!options.has('-title')) return false;
  return !SkipFlags.some(flag => options.hasPrefix(flag));
}

/** ベストタイムの表示。0 以下なら null（出さない）。例: 83.4 → "ベスト 1:23.4"（秒は 2 桁・小数 1 桁）。 */
export function bestTimeLabel(bestSeconds: number): string | null {
  if (!(bestSeconds > 0)) return null;
  const minutes = Math.floor(bestSeconds / 60);
  const seconds = bestSeconds - minutes * 60;
  return `ベスト ${minutes}:${seconds.toFixed(1).padStart(4, '0')}`;
}

export const TitleLines = {
  logo: 'MIO',
  prompt: '何かキーを押して開始',
  controls: 'A / D または ← / →：移動　J 弱　K 強　L 崩し',
} as const;

/** 時間（timeScale）の持ち主。タイトルとポーズが交代で握る。 */
export interface TimeScaleHost { timeScale: number }

const FadeSeconds = 0.3;

export class TitleGate {
  /** 表示の不透明度（1 = 完全に覆う、0 = 消えた）。 */
  alpha = 1;
  /** 開始して消えたか。 */
  finished = false;

  private fade = -1; // -1 = 待機、0 以上 = フェード中
  private age = 0;
  private shotRequested = false;

  /**
   * @param shotPath -titleshot=... のときだけ、1 秒後に撮影を頼み、2.2 秒後に自動で開始する（押せない環境でも検証できる）
   * @param onShot 撮影の依頼（ScreenCapture 相当）
   */
  constructor(readonly time: TimeScaleHost, readonly shotPath: string | null = null,
    private readonly onShot: (path: string) => void = () => {}, private readonly log: (m: string) => void = () => {}) {
    // 押されるまで時間を止める（アニメーションも止まる）
    time.timeScale = 0;
    this.log('[Title] 表示（何かキー / パッドのボタンで開始）');
  }

  /** 待機中か（カーソルを毎フレーム戻すかの判定に使う）。 */
  get waiting(): boolean { return !this.finished && this.fade < 0; }

  /** unscaledDt は止まっていても進む経過秒。anyPressed はこのフレームに何か押されたか。 */
  update(unscaledDt: number, anyPressed: boolean): void {
    if (this.finished) return;

    if (this.fade < 0) {
      this.age += unscaledDt;

      if (this.shotPath !== null) {
        if (!this.shotRequested && this.age > 1.0) {
          this.shotRequested = true;
          this.onShot(this.shotPath);
          this.log(`[Title] 撮影 ${this.shotPath}`);
        }
        if (this.age > 2.2) {
          this.fade = 0;
          this.log('[Title] 自動で開始');
        }
        if (this.fade < 0) return;
      } else {
        if (!anyPressed) return;
        this.fade = 0;
        this.log('[Title] 開始');
      }
    }

    this.fade += unscaledDt / FadeSeconds;
    if (this.fade >= 1) {
      this.finish();
      return;
    }
    this.alpha = 1 - this.fade;
  }

  /** 自動テストからタイトルを飛ばす。タイトルは timeScale = 0 で止めるので、これを通さないとゲームが 1 フレームも進まない。 */
  skip(): void { this.finish(); }

  private finish(): void {
    this.time.timeScale = 1;
    this.alpha = 0;
    this.finished = true;
  }
}
