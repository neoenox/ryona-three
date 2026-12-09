// Feel/CameraDirector.cs の移植。戦闘の瞬間にカメラの「寄り引き」と「見下ろし」を付ける演出。
// 判定（PlayerCombat / PlayerStats）には一切干渉せず、イベントを見て ThirdPersonCamera の PushDistance / PushPivot を押し込むだけに留める。
// Distance そのものは触らないので、プレイヤーのホイール操作は常にそのまま効く。
// 空振り（攻撃を始めてから 0.25 秒以内に HitLanded が来ない場合）では何もしない。演出はすべて「当たった／殴られた」の結果だけを起点にしている。
import { HitResult, StaggerTier } from '../../core';
import { RyonaConfig } from '../config/ryonaConfig';
import { PlayerStats } from '../playerStats';
import { Signal } from '../signal';
import { Mathf } from '../../unity/math';

/** カメラ（ThirdPersonCamera）のうち、演出が押し込む部分。 */
export interface CameraRig {
  /** 距離を scale 倍にする要求を、seconds 秒だけ保つ（強い方を採用して合成する）。 */
  pushDistance(scale: number, seconds: number): void;
  /** 注視点を m だけ動かす要求を、seconds 秒だけ保つ。 */
  pushPivot(offset: number, seconds: number): void;
  /** 死亡の見下ろしが効いている間 true（他の演出の寄りを抑える）。 */
  deathFramingActive: boolean;
}

export interface CameraDirectorCombat { readonly hitLanded: Signal<HitResult> }

export class CameraDirector {
  // --- 自分が当てた ---
  pushInScale = 0.90;
  pushInSeconds = 0.20;
  // --- 自分が殴られた ---
  hitPullScale = 1.10;
  hitPullSeconds = 0.30;
  hitPivotDrop = -0.10;
  hitPivotSeconds = 0.30;
  // --- Large 以上の怯み ---
  staggerPullScale = 1.16;
  staggerPullSeconds = 0.45;
  staggerPivotDrop = -0.18;
  staggerPivotSeconds = 0.45;
  // --- 倒れたら戻さない ---
  deathPullScale = 1.25;
  deathPivotDrop = -0.85;
  deathPivotSeconds = 0.5;
  deathHoldSeconds = 0.5;
  /**
   * 死亡カメラの構図（three.js 版の値）。null にすると Unity の deathPullScale / deathPivotDrop に戻る。
   * Unity の既定（引き 1.25 / 見下ろし -0.85）だと頭まで 6.3m で彼女が小さく、うつ伏せ死では
   * 足が HUD パネルの下に隠れていた（実測 2026-12-05）。引きは通常距離（1.0）に詰め、
   * 見下ろしを -1.3m にして死体を画面の中段へ上げる（960×540 の画素実測で HUD との隙間
   * うつ伏せ 66px / 仰向け 60px）。
   */
  deathPullOverride: number | null = 1.0;
  deathPivotOverride: number | null = -1.3;

  /** 腹パンの連撃（HeldBellyPunchDirector）が自分でカメラを動かしているか。 */
  isHeldPunchCameraActive: () => boolean = () => false;

  private dead = false;
  private deathElapsed = 0;
  private unsubscribers: (() => void)[] = [];

  constructor(readonly rig: CameraRig | null, readonly stats: PlayerStats<any> | null, readonly combat: CameraDirectorCombat | null) {
    this.applyConfig();
    RyonaConfig.onChanged(() => this.applyConfig());
    this.subscribe();
  }

  applyConfig(): void {
    const s = RyonaConfig.instance.CameraDirection;
    this.pushInScale = s.PushInScale;
    this.pushInSeconds = s.PushInSeconds;
    this.hitPullScale = s.HitPullScale;
    this.hitPullSeconds = s.HitPullSeconds;
    this.hitPivotDrop = s.HitPivotDrop;
    this.hitPivotSeconds = s.HitPivotSeconds;
    this.staggerPullScale = s.StaggerPullScale;
    this.staggerPullSeconds = s.StaggerPullSeconds;
    this.staggerPivotDrop = s.StaggerPivotDrop;
    this.staggerPivotSeconds = s.StaggerPivotSeconds;
    this.deathPullScale = s.DeathPullScale;
    this.deathPivotDrop = s.DeathPivotDrop;
    this.deathPivotSeconds = s.DeathPivotSeconds;
    this.deathHoldSeconds = s.DeathHoldSeconds;
  }

  // ------------------------------------------------------------------ 購読
  /** 購読する。無効化 → 有効化（タイトルから戻ったときなど）では付け直す。 */
  subscribe(): void {
    this.unsubscribe();
    if (this.combat) this.unsubscribers.push(this.combat.hitLanded.on(() => this.onHitLanded()));
    if (this.stats) {
      this.unsubscribers.push(this.stats.hitReceived.on(r => this.onHitReceived(r)));
      this.unsubscribers.push(this.stats.staggered.on(r => this.onStaggered(r)));
    }
  }

  unsubscribe(): void {
    for (const u of this.unsubscribers) u();
    this.unsubscribers = [];
  }

  /** 無効化。死亡演出の監視も止める（再有効化で最初からやり直す）。 */
  disable(): void {
    this.unsubscribe();
    this.dead = false;
    this.deathElapsed = 0;
  }

  // ------------------------------------------------------------------ 毎フレーム
  /** dt は unscaled の経過秒（ヒットストップ中も進める）。 */
  update(unscaledDt: number): void {
    const stats = this.stats;
    if (!stats) return;

    if (!stats.isDead) {
      this.dead = false;
      this.deathElapsed = 0;
      if (this.rig) this.rig.deathFramingActive = false;
      return;
    }

    if (!this.dead) {
      this.dead = true;
      this.deathElapsed = 0;
    }

    this.deathElapsed += unscaledDt;
    this.applyDeathFraming(unscaledDt);
  }

  // ------------------------------------------------------------------ ハンドラ
  private onHitLanded(): void {
    this.rig?.pushDistance(this.pushInScale, this.pushInSeconds);
  }

  private onHitReceived(result: HitResult): void {
    if (!this.rig || this.isHeldPunchCameraActive()) return;
    // Large 以上の怯みは Staggered 側でより強く演出する。ここで弱い引きも積むと、倍率の合成で弱い方が残ってしまう。
    if (result.stagger >= StaggerTier.Large) return;
    this.rig.pushDistance(this.hitPullScale, this.hitPullSeconds);
    this.rig.pushPivot(this.hitPivotDrop, this.hitPivotSeconds);
  }

  private onStaggered(result: HitResult): void {
    if (!this.rig || this.isHeldPunchCameraActive()) return;
    if (result.stagger < StaggerTier.Large) return;
    this.rig.pushDistance(this.staggerPullScale, this.staggerPullSeconds);
    this.rig.pushPivot(this.staggerPivotDrop, this.staggerPivotSeconds);
  }

  /**
   * 倒れた瞬間から deathPivotSeconds かけて引き＋見下ろしへ持っていき、戦闘終了なのでそのまま保持する（戻さない）。
   * 演出は時間で減衰する前提なので、死んでいる間は毎フレーム押し直して保持する。寄る要求が同時に来ても、引き側は「強い方」を採用するので押し負けない。
   */
  private applyDeathFraming(unscaledDt: number): void {
    if (!this.rig) return;
    this.rig.deathFramingActive = true;

    const k = this.deathPivotSeconds > 0 ? Mathf.clamp01(this.deathElapsed / this.deathPivotSeconds) : 1;
    // 等速で動かすと機械的に見えるので smoothstep で効かせる
    const ease = k * k * (3 - 2 * k);

    // 押し直しの窓は最低 1 フレームぶん確保する（0 を渡すと「即座に戻す」の意味になる）
    const hold = Math.max(this.deathHoldSeconds, unscaledDt);

    // 設定値（移植時の値）はそのままに、three.js 版だけ deathPullOverride / deathPivotOverride で構図を詰める。
    const pull = this.deathPullOverride ?? this.deathPullScale;
    const drop = this.deathPivotOverride ?? this.deathPivotDrop;
    this.rig.pushDistance(Mathf.lerp(1, pull, ease), hold);
    this.rig.pushPivot(Mathf.lerp(0, drop, ease), hold);
  }
}
