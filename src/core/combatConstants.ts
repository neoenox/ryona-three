// CombatConstants.cs の移植。値・コメントは Unity 版と同じ（仕様書 SPEC.md §4）。
// ここを書き換えるだけでゲーム全体のバランスが変わる。
import { StaggerTier } from './types';

// --- 掴み・抵抗（他の定数から参照されるので先に置く） ---
const MashBasePin = 12;
const FrontGrappleEscapeSeconds = 2.7;
const EnemyCapsuleRadius = 0.40;
const PlayerBodyRadius = 0.30;
export const CombatConstants = {
  // --- リソース ---
  MaxHp: 100,
  PartMax: 100,

  // --- 部位ダメージの劣化下限（0=無傷, 100=限界） ---
  LegsSpeedFloor: 0.70,
  ArmsDamageFloor: 0.75,

  // --- 怯み・ダウン（秒） ---
  StunSmall: 0.20,
  StunMedium: 0.40,
  StunLarge: 0.80,
  /** 旧・ガードブレイク用の怯み秒。ゲームプレイでは発生しないが、Editor のプレビューが使うため値だけ残している。 */
  StunGuardBreak: 1.20,
  DownDuration: 2.00,
  GetUpVulnerable: 0.60,

  // --- 体の寸法と、拘束中の間合い（m） ---
  /** 敵のカプセルの半径。体が重ならない下限の計算に使う。 */
  EnemyCapsuleRadius,
  /** 彼女の体の半径（肩幅の半分より少し小さい）。 */
  PlayerBodyRadius,
  /** 互いの体が重ならない最小の間合い（半径の和）。 */
  BodyGap: EnemyCapsuleRadius + PlayerBodyRadius,
  /** 押さえつけ・ベアハッグで彼女を立たせる、拘束者からの距離（m）。 */
  GrabStandoff: 0.60,
  /** ベアハッグの基準距離（離れ気味のとき）。締め付けでここから 0.16m 詰めて密着する。 */
  BearHugStandoff: 0.54,
  /** 羽交い締めで立たせる距離（m）。胸を相手の背中に付けて組む。 */
  BackGrabStandoff: 0.38,

  // --- 掴み・抵抗 ---
  /** 背後からの掴み（羽交い締め）を振りほどくのに必要な入力回数。 */
  MashBaseBack: 10,
  /** 押さえつけ（仕様書 §4.3 の 3 種目）の入力回数。 */
  MashBasePin,
  /** ベアハッグを振りほどくのに必要な入力回数。 */
  MashBaseBearHug: 12,
  // 足取りの値は RyonaConfig.Grapple が真実源（ResistanceMath.ankleMashInputs 経由で渡る）。

  /** 押さえつけで掴まれてから解放されるまでの猶予（秒）。 */
  GrappleLimitSeconds: FrontGrappleEscapeSeconds + 3.1,
  /** 正面拘束で、膝蹴りや締め付けが始まる前にもがける秒数。 */
  FrontGrappleEscapeSeconds,
  BearHugLimitSeconds: FrontGrappleEscapeSeconds + 3.6,
  /** 振りほどいた直後、掴んでいた側がよろける時間（反撃の隙）。 */
  GrappleEscapeStun: 0.70,

  // --- 押さえつけ（Pin）の入口と膝蹴り ---
  /** 正面の掴み（Pin / BearHug）を始める間合いの下限（m）。これより近いと殴る。 */
  PinMinDistance: 0.80,
  /** 正面の掴み（Pin / BearHug）を始める間合いの上限（m）。 */
  PinMaxDistance: 1.30,
  /** 前回の押さえつけから次を始めるまで空ける秒。 */
  PinCooldown: 2.5,
  /** 押さえつけ中に入れる膝蹴りの回数。 */
  PinKneeCount: 5,
  /** 膝蹴りの間隔（秒）。 */
  PinKneeInterval: 0.65,
  /** 膝蹴り 1 発のダメージ。 */
  PinKneeDamage: 4.0,

  // --- ベアハッグ ---
  /** 正面の掴みのうち、ベアハッグを選ぶ割合。 */
  BearHugChance: 0.5,
  /** ベアハッグ中に締め付ける間隔と 1 回のダメージ。 */
  BearHugSqueezeInterval: 0.65,
  BearHugSqueezeDamage: 2.0,
  /** 締め付けで加算するひるみ（ダウンはさせない程度）。 */
  BearHugSqueezeFlinch: 3.0,
  /** 掴まれている最中に、掴んでいる相手以外から受けるダメージの倍率。 */
  GrabbedDamageFromOthers: 0.5,
  /** 押さえつけが時間切れで解放された直後、他の敵が攻撃を控える時間（秒）。 */
  GrappleReleaseGraceSeconds: 0.70,
  /** 怯んだ直後この秒数は、次の怯みで怯み時間を上書きしない（ダメージは受ける）。 */
  HitStunGrace: 0.35,

  // --- ひるみ（ダウンゲージ） ---
  /** ひるみの上限。ここに達するとダウンする。 */
  MaxFlinch: 100,
  /** 最後の被弾からこの秒数は減衰しない。 */
  FlinchDecayDelay: 1.5,
  /** 減衰の速さ（1 秒あたり）。 */
  FlinchDecayPerSecond: 10,
  /** 通常のひるみとは別に、拘束中の腹パンと膝蹴りだけで溜まる値の上限。 */
  MaxHeldBellyDamage: 100,
  HeldBellyPunchDamage: 16,
  HeldKneeBellyDamage: 12,

  /** 起き上がり完了後、この秒数はダウンしない（無限ダウンの防止）。 */
  DownImmunitySeconds: 1.0,
  /** ダウン時に後ろへ下がる水平距離（m）。1.6m だと「吹き飛びすぎ」に見えた。 */
  DownLaunchDistance: 0.35,
  /** ダウン時に浮く高さ（m）。低く抑えるのが大事（0.5m 級は爆発に見える）。 */
  DownLaunchHeight: 0.16,

  stunSeconds(tier: StaggerTier): number {
    switch (tier) {
      case StaggerTier.Small: return CombatConstants.StunSmall;
      case StaggerTier.Medium: return CombatConstants.StunMedium;
      case StaggerTier.Large: return CombatConstants.StunLarge;
      case StaggerTier.GuardBreak: return CombatConstants.StunGuardBreak;
      default: return 0;
    }
  },
} as const;
