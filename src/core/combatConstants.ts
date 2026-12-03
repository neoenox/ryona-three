// CombatConstants.cs の移植。値・コメントは Unity 版と同じ（仕様書 SPEC.md §4）。
// ここを書き換えるだけでゲーム全体のバランスが変わる。
import { StaggerTier } from './types';

// --- 掴み・抵抗（他の定数から参照されるので先に置く） ---
const MashBasePin = 12;
const FrontGrappleEscapeSeconds = 2.7;
const EnemyCapsuleRadius = 0.40;
const PlayerBodyRadius = 0.30;
const WallSplitPunchCount = 6;
const WallSplitOpeningHits = 3;
const WallSplitBuildHits = WallSplitPunchCount - 1;
const WallGangStrikes = 15;
const WallGangOpeningHits = 4;

/** 3 人がかりの段階。0 = 序盤 / 1 = 中盤 / 2 = 締め（最後の 1 発）。 */
function wallGangStage(index: number): number {
  return index < WallGangOpeningHits ? 0 : index < WallGangStrikes - 1 ? 1 : 2;
}

const bySplitStage = (index: number, opening: number, build: number, finisher: number) =>
  index < WallSplitOpeningHits ? opening : index < WallSplitBuildHits ? build : finisher;

const byGangStage = (index: number, s0: number, s1: number, s2: number) => {
  const s = wallGangStage(index);
  return s === 0 ? s0 : s === 1 ? s1 : s2;
};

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

  // --- 壁・二体がかり（Y字拘束） ---
  /** 二人がかりのときの腹パンの回数（左右の敵が 3 発ずつ交互）。 */
  WallSplitPunchCount,
  /** 腹パンの間隔（秒）。 */
  WallSplitPunchInterval: 0.55,
  /** 腹パン 1 発の HP ダメージ。 */
  WallSplitPunchDamage: 4,
  /** 腹パン 1 発で溜まる腹ダメージ。 */
  WallSplitPunchBelly: 10,
  /** 序盤（軽い腹パンを速いテンポで交互に）の発数。 */
  WallSplitOpeningHits,
  /** 締めの 1 発を除いた、中盤の終わりまでの発数。 */
  WallSplitBuildHits,
  /** 腹パン i 発目の間隔。序盤は軽く速く、中盤は標準、最後の 1 発だけ重く遅い。 */
  wallSplitHitInterval: (index: number) => bySplitStage(index, 0.50, 0.65, 0.95),
  /** 振りかぶりの秒数。締めは大きく溜める。 */
  wallSplitHitWindup: (index: number) => bySplitStage(index, 0.22, 0.26, 0.45),
  /** ダメージ・腹ダメージの倍率。締めは約 2 倍。 */
  wallSplitHitScale: (index: number) => bySplitStage(index, 0.75, 1.0, 2.0),
  /** 被弾姿勢の重さ。序盤は浅く、締めは深く崩れる。 */
  wallSplitHitImpact: (index: number) => bySplitStage(index, 0.85, 1.1, 1.7),
  /** カメラの寄り（0..1）。 */
  wallSplitCameraPush: (index: number) => bySplitStage(index, 0, 0.10, 0.15),
  /** 締めの 1 発か。 */
  isWallSplitFinisher: (index: number) => index >= WallSplitBuildHits,

  /** 壁拘束の段階の間に、連打で逃げられる猶予（秒）。 */
  WallPauseSeconds: 1.5,
  /** 膝蹴りのあとの猶予で、脱出に必要な連打数。 */
  WallPauseInputsAfterKnees: 10,
  /** 二人がかりのあとの猶予で、脱出に必要な連打数。 */
  WallPauseInputsAfterSplit: 14,

  // --- 3 人がかり ---
  /** 3 人が順番に打つ回数。 */
  WallGangStrikes,
  /** 序盤の打撃数。ここまでは「速く・軽く」で畳みかける。 */
  WallGangOpeningHits,
  wallGangStage,
  /** 殴る・顔パンの振りかぶり（秒）。 */
  wallGangWindup: (index: number) => byGangStage(index, 0.12, 0.15, 0.20),
  /** 1 発ぶんの間隔（秒）。 */
  wallGangInterval: (index: number) => byGangStage(index, 0.34, 0.44, 0.60),
  /** 脚（膝・蹴り）の振りかぶり（秒）。 */
  wallGangLegWindup: (index: number) => byGangStage(index, 0.26, 0.36, 0.48),
  /** 脚（膝・蹴り）の間隔（秒）。 */
  wallGangLegInterval: (index: number) => byGangStage(index, 0.52, 0.78, 1.05),
  /** 段階ごとの威力・揺れの倍率。 */
  wallGangImpactScale: (index: number) => byGangStage(index, 0.75, 1.0, 1.25),

  /** 3 人目の持ち場（彼女の中心から +X 側へ / 前へ、m）。Unity の座標（+X = 画面右）。 */
  WallGangThirdLateral: 0.70,
  WallGangThirdDepth: 0.70,
  /** 3 人がかりでの拘束役の持ち場。 */
  WallGangCaptorLateral: 0.55,
  WallGangCaptorDepth: 0.30,
  /** 威力の倍率（二人がかりの 1 発 = 1.0）。 */
  WallGangBellyScale: 0.45,
  WallGangFaceScale: 0.40,
  WallGangKneeScale: 0.8,
  WallGangFinisherScale: 1.4,
  /** 3 人がかりの間、カメラを引く量（m）。 */
  WallGangCameraBack: 0.55,
  /** 3 人がかりの間、カメラの狙いを 3 人目の側へ寄せる量（m）。0.15 で顔が読めるコマ 79〜80%（Unity 実測）。 */
  WallGangCameraShift: 0.15,
  /** 3 人目の蹴りの威力の倍率。 */
  WallGangKickScale: 0.9,
  /** 二人がかりのときの脱出に必要な連打数（通常の 1.5 倍）。 */
  WallSplitEscapeInputs: MashBasePin * 1.5,
  /** Y 字に広げたときの手首の横位置（m、中心から）。 */
  WallSplitHandHalf: 0.40,
  /** 二体目が彼女の横に立つ距離（m）。 */
  WallSplitAssistGap: 0.62,
  /** 二人がかりで二人が彼女の正面側に立つときの、横のずれ（m）。 */
  WallSplitStandGap: 0.45,
  /** 二人がかりで二人が彼女の正面側に立つときの、前への距離（m）。 */
  WallSplitStandFront: 0.55,
  /** 締めの膝入れで、打つ側が踏み込む位置の横のずれ（m）。 */
  WallSplitKneeGap: 0.30,
  /** 締めの膝入れで、打つ側が踏み込む位置の前への距離（m）。 */
  WallSplitKneeFront: 0.34,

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
