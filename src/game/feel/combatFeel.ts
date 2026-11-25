// Feel/CombatFeel.cs の移植。戦闘の「手触り」をまとめる演出ディレクター。
// 判定（PlayerCombat / PlayerStats）には一切干渉せず、イベントを見てヒットストップ・カメラ揺れ・SE を再生するだけに留める。数値を変えたいときはここだけ触ればよい。
import { AttackData, AttackKind, HitResult, StaggerTier } from '../../core';
import { RyonaConfig } from '../config/ryonaConfig';
import { PlayerStats, PunchZone } from '../playerStats';
import { Signal } from '../signal';
import { SfxId } from './proceduralSfx';

/** 演出の受け口（実体は CameraShake / HitStop / HitFlash / WebAudioSfx）。 */
export interface CombatFeelEnv {
  shake(amplitude: number, duration: number): void;
  hitStop(seconds: number): void;
  /** 画面の縁を赤く光らせる。 */
  flash?(alpha: number): void;
  playSfx(id: SfxId, volume?: number): void;
  /** Time.time。 */
  time(): number;
  random(): number;
  /** 床での攻撃（馬乗り）が拳を当てている最中か（GroundMount.IsApplyingPunch）。 */
  isApplyingGroundPunch?(): boolean;
}

/** プレイヤーの戦闘のうち、演出が購読する部分。 */
export interface CombatFeelCombat {
  readonly attackStarted: Signal<AttackData>;
  readonly hitLanded: Signal<HitResult>;
}

export class CombatFeel {
  // --- 調整値（RyonaConfig.Feel が真実源） ---
  hitHitStop = 0.065;
  receivedHitStop = 0.07;
  hitShake = 0.06;
  hitShakeSeconds = 0.16;
  receivedShake = 0.12;
  receivedShakeSeconds = 0.26;
  /** Heavy のときの揺れ倍率。 */
  heavyShakeScale = 1.4;
  /** Heavy のときのヒットストップ倍率。 */
  heavyHitStopScale = 1.3;
  /** 被弾の声を続けて出さない間隔（秒）。連続で殴られても「あっあっあっ」にしない。 */
  hurtVoiceInterval = 0.55;

  private nextHurtVoiceAt = 0;
  // HitLanded には攻撃データが乗ってこないので、直近の攻撃種別を覚えておく
  private lastKind = AttackKind.Light;
  private readonly unsubscribers: (() => void)[] = [];

  constructor(private readonly env: CombatFeelEnv, readonly combat: CombatFeelCombat | null, readonly stats: PlayerStats<any> | null) {
    this.applyConfig();
    RyonaConfig.onChanged(() => this.applyConfig());
    if (combat) {
      this.unsubscribers.push(combat.attackStarted.on(a => this.onAttackStarted(a)));
      this.unsubscribers.push(combat.hitLanded.on(r => this.onHitLanded(r)));
    }
    if (stats) this.unsubscribers.push(stats.hitReceived.on(r => this.onHitReceived(r)));
  }

  dispose(): void {
    for (const u of this.unsubscribers) u();
    this.unsubscribers.length = 0;
  }

  applyConfig(): void {
    const s = RyonaConfig.instance.Feel as Record<string, number>;
    this.hitHitStop = s.HitHitStop;
    this.receivedHitStop = s.ReceivedHitStop;
    this.hitShake = s.HitShake;
    this.hitShakeSeconds = s.HitShakeSeconds;
    this.receivedShake = s.ReceivedShake;
    this.receivedShakeSeconds = s.ReceivedShakeSeconds;
    this.heavyShakeScale = s.HeavyShakeScale;
    this.heavyHitStopScale = s.HeavyHitStopScale;
    if (typeof s.HurtVoiceInterval === 'number') this.hurtVoiceInterval = s.HurtVoiceInterval;
  }

  // ------------------------------------------------------------------ 購読ハンドラ
  private onAttackStarted(attack: AttackData | null): void {
    if (attack) this.lastKind = attack.kind;
    this.env.playSfx(SfxId.Swing, 1);
  }

  private onHitLanded(_result: HitResult): void {
    // 重い一撃は少しだけ強くする
    const heavy = this.lastKind === AttackKind.Heavy;
    this.env.playSfx(SfxId.Impact, 1);
    this.env.shake(this.hitShake * (heavy ? this.heavyShakeScale : 1), this.hitShakeSeconds);
    this.env.hitStop(this.hitHitStop * (heavy ? this.heavyHitStopScale : 1));
  }

  /** 被弾。強い一撃ほど重く止める（弱い一撃まで長く止めると、殴られるたびに操作が重くなる）。 */
  onHitReceived(result: HitResult): void {
    const stats = this.stats;
    const weight = result.stagger === StaggerTier.Small ? 0.75 : result.stagger === StaggerTier.Large ? 1.35 : 1;

    const heldFace = result.damage > 0 && !!stats && stats.lastHitWasTagPunch && stats.lastHitZone === PunchZone.Face;
    // 顔の寄り画では、細かく長く揺らすより命中の短い衝撃を見せる。顔面パンチは「当たった」ことが分かるよう、揺れを強め・短くする。
    this.env.shake(this.receivedShake * (heldFace ? 1.55 : weight), heldFace ? this.receivedShakeSeconds * 0.60 : this.receivedShakeSeconds);
    const stopSeconds = this.env.isApplyingGroundPunch?.() ? 0.025 : this.receivedHitStop;
    // タッグ顔面は演出側の短いストップを汎用被弾の長さで上書きしない。
    this.env.hitStop(heldFace ? 0.035 : stopSeconds * weight);

    // 敵は素手。重い被弾も金属音ではなく打撃音を使う。
    this.env.playSfx(SfxId.Impact, heldFace || weight > 1.1 ? 1 : 0.8);
    this.env.playSfx(SfxId.Stagger, 0.7);

    // 拘束中の腹パン・膝蹴りは、腹用と強い被弾用の声を半々で鳴らす。
    if (stats && stats.lastHitZone === PunchZone.Body) {
      this.playHurtVoice(stats.lastHitWasHeldBelly && this.env.random() < 0.5 ? SfxId.HurtLarge : SfxId.HurtBelly);
      return;
    }

    // 軽い被弾は hurt_small、重い被弾は hurt_large。中くらいは半々。
    let voice: SfxId;
    switch (result.stagger) {
      case StaggerTier.Small: voice = SfxId.HurtSmall; break;
      case StaggerTier.Large:
      case StaggerTier.GuardBreak: voice = SfxId.HurtLarge; break;
      default: voice = this.env.random() < 0.5 ? SfxId.HurtSmall : SfxId.HurtLarge;
    }
    this.playHurtVoice(voice);
  }

  // ------------------------------------------------------------------ 壁の演出（WallDirector の feel）
  onWallSlam(): void { this.env.shake(0.22, 0.30); }

  /** 3 人がかりの 1 発ごとの手応え。weight が大きいほど、揺れ・止まり・フラッシュが強い。受けた被弾の汎用の反応に上乗せする。 */
  onWallGangHit(weight: number): void {
    this.env.shake(0.08 + 0.16 * weight, 0.20);
    this.env.hitStop(0.04 + 0.05 * weight);
    if (weight >= 0.7) this.env.flash?.(0.25 + 0.25 * weight);
  }

  /** 壁の二人がかりの締めの一撃。大きく揺れ、一瞬止まり、画面の縁が赤く光る。 */
  onWallSplitFinisher(): void {
    this.env.shake(0.30, 0.45);
    this.env.hitStop(0.16);
    this.env.flash?.(0.7);
  }

  /** WallDirector の feel にそのまま渡せる形。 */
  get wallFeel() {
    return {
      onWallSlam: () => this.onWallSlam(),
      onWallSplitFinisher: () => this.onWallSplitFinisher(),
      onWallGangHit: (w: number) => this.onWallGangHit(w),
    };
  }

  private playHurtVoice(id: SfxId): void {
    const t = this.env.time();
    if (t < this.nextHurtVoiceAt) return;
    this.nextHurtVoiceAt = t + Math.max(0, this.hurtVoiceInterval);
    this.env.playSfx(id, 1);
  }
}
