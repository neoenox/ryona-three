// RyonaConfig.cs / ConfigurableMonoBehaviour.cs（Unity: RyonaGame/Runtime/Config）の移植。
//
// ゲーム全体の調整値。設定の真実源は Unity では Resources/RyonaConfig.asset 1 つ。
// three.js 版では、その .asset を tools/asset-to-json.ts で RyonaConfig.json に書き出して読む。
//
// ルール（Unity 版と同じ）
// - アセット（JSON）に無い項目は、ここの既定値で動く。Unity も ScriptableObject に保存されていない
//   フィールドは C# の初期化子の値になる。
// - 既定値は「移行時点のシーンで実際に効いていた値」。勝手に変えないこと。
// - 実行時の差し替えは起動引数（LaunchOptions）だけ。「アセット → 起動引数」の順。
import assetJson from './RyonaConfig.json';

export interface Vec3 { x: number; y: number; z: number }
export interface Color { r: number; g: number; b: number; a: number }

const color = (r: number, g: number, b: number, a = 1): Color => ({ r, g, b, a });

/** 既定値（RyonaConfig.cs のフィールド初期化子と同じ値）。型はここから作る。 */
function createDefaults() {
  return {
    /** 三人称カメラ（ThirdPersonCamera）の調整値。 */
    Camera: {
      PivotOffset: { x: 0, y: 1.45, z: 0 } as Vec3,
      Distance: 5.2,
      /** ベアハッグ中は密着した敵が前に出るので、通常より引いて二人を描く */
      BearHugDistanceScale: 1.32,
      MinDistance: 1.2,
      MaxDistance: 6,
      MouseSensitivity: 2.2,
      MinPitch: -15,
      MaxPitch: 60,
      FollowSharpness: 16,
      /** ベルトアクション用の固定カメラ。マウスでは回さず、ステージ軸（X）に沿ってだけ追う */
      BeltMode: true,
      /** 敵が見切れすぎないよう、ベルトカメラの手動ズームをここまでにする（m） */
      BeltMinZoomDistance: 3.8,
      /** 腹パン・顔パンなど、顔と拳を見せる寄りの演出で許す最短距離（m） */
      BeltCloseUpMinDistance: 0.82,
      /** 見下ろし角。0 で真横、大きいほど俯瞰 */
      BeltPitch: 14,
      /** カメラの向き（0 で画面奥が +Z） */
      BeltYaw: 0,
      /** 画面の中心を合わせる高さ（m） */
      BeltPivotHeight: 0.86,
      /** 進行方向へ先回りして見る量（m） */
      BeltLookAhead: 1.8,
      /** 追従の速さ。小さいほどゆったり構える */
      BeltFollowSharpness: 8,
      /** 倒れている間の追従の速さ */
      DownFollowSharpness: 16,
      /** カメラが動ける X の範囲（ステージの端） */
      BeltMinX: -16,
      BeltMaxX: 34,
      /** カメラが付いてくる距離。画面の端までは自分で歩ける */
      BeltDeadZone: 1,
      /** 演出倍率の減衰カーブの強さ */
      EffectDecay: 4,
      /** 倒れたときに見る高さ。腰の高さまで下げる */
      DownPivotHeight: 0.45,
      /** 倒れたときの距離の倍率 */
      DownDistanceScale: 0.85,
      /** 切り替えにかかる秒数 */
      DownBlendSeconds: 0.45,
      /** 倒れたときにカメラを回す角度（度） */
      DownYawBias: 0,
      /** 倒れたときに見下ろす角度（度）。仰向けの顔は上を向くので、上から覗く */
      DownPitchBias: 20,
    },

    /** 横移動（PlayerMotor）の調整値。 */
    Motor: {
      BaseSpeed: 4.2,
      Acceleration: 28,
      TurnSpeed: 14,
      Gravity: -22,
      /** ベルト用の向き。奥行きに動くときは向きを変えず、左右入力でだけ向き直る */
      BeltFacing: true,
    },

    /** VRM の差し替え（VrmCharacterSlot）の調整値。 */
    VrmSlot: {
      YawOffset: 0,
      Scale: 1,
    },

    /** プレイヤーの攻撃（PlayerCombat）の調整値。 */
    Combat: {
      AutoAimRange: 2.2,
      AutoAimMaxDegrees: 70,
      /** 硬直後、踏み込みで出た足が戻るまで次の攻撃を受け付けない許容量 */
      SettleEpsilon: 0.001,
      /** 硬直中に押された攻撃を覚えておく時間（先行入力） */
      InputBufferSeconds: 0.15,
      /** 3 段コンボの受付時間 */
      ComboWindowSeconds: 0.45,
    },

    /** 敵 AI（EnemyBrain）の調整値。 */
    Enemy: {
      /** 敵 1 体の最大 HP。3 体 × 100 では彼女の火力（軽 8）で倒しきれないため低め */
      MaxHp: 48,
      /** 歩き（追跡）の速度 m/s */
      MoveSpeed: 2.6,
      /** 攻撃間合いの基準値。実間合いは AttackRange * 0.85 */
      AttackRange: 1.45,
      /** 攻撃別の予備動作が 0 以下のときのフォールバック秒数 */
      WindupSeconds: 0.45,
      /** 攻撃後の硬直秒数 */
      RecoverSeconds: 0.7,
      /** 旋回の速さ（Slerp 係数） */
      TurnSpeed: 8,
      JabSeconds: 0.35,
      JabRange: 1.45,
      HeavySeconds: 0.75,
      HeavyRange: 1.7,
      BreakSeconds: 0.55,
      BreakRange: 1.55,
      /** 掴みの予備動作秒数。長めにして「来る」と分かるようにする */
      GrabSeconds: 0.55,
      /** 掴みが届く距離 m。至近距離でだけ出る */
      GrabRange: 1.15,
      /** 掴み自体のダメージ。本命は掴んだ後のレバガチャ */
      GrabDamage: 3,
      /** 着弾判定の余裕 m */
      StrikeTolerance: 0.35,
      /** 予備動作まで見せてから振らずに引く確率（0..1） */
      FeintChance: 0.22,
      /** フェイント後に再び踏み込むまでの秒数 */
      FeintDelaySeconds: 0.45,
      /** 彼女の体との最小距離（m）。0 以下なら押し出さない */
      MinPlayerGap: 0,
      JabDamage: 3,
      /** Heavy のダメージ。ひるみは AttackLibrary.heavy の値を使う */
      HeavyDamage: 7,
      BreakDamage: 5,
      /** 横回りを続ける秒数の基準値（0.75〜1.25 倍でばらつく） */
      StrafeSeconds: 1.1,
      /** 横回り中の移動速度倍率 */
      StrafeSpeedScale: 0.75,
      /** 横回りに入るたび、間合いを詰め直す確率（0..1） */
      StrafeCloseInChance: 0.35,
      /** 間合いを詰め直すときの距離倍率 */
      StrafeCloseInScale: 0.85,
      /** 順番待ちの敵が立つ距離（間合いの何倍か） */
      WaitingRingScale: 2,
      TelegraphStartScale: 0.35,
      TelegraphMaxScale: 3.5,
      TelegraphMaxHoldSeconds: 0.1,
      TelegraphStartColor: color(0.45, 0.45, 0.45),
      TelegraphColor: color(1, 0.28, 0.18),
      /** 硬直・怯みが明けてから次の予備動作に入るまでの間隔 */
      AttackCooldown: 1.4,
      StaggerSecondsSmall: 0.2,
      StaggerSecondsMedium: 0.4,
      StaggerSecondsLarge: 0.8,
      /** 立ち上がりにかける秒数 */
      RiseSeconds: 1.6,
      JabFaceChance: 0.65,
      HeavyFaceChance: 0.35,
      /** 拳が狙いの座標にこの距離まで届いたら当たり（m） */
      PunchHitRadius: 0.3,
    },

    /** 敵の被弾演出（EnemyReaction）の調整値。 */
    EnemyReaction: {
      FlashSeconds: 0.08,
      SquashSeconds: 0.12,
      KnockbackDistance: 0.06,
      FlashColor: color(1, 1, 1),
    },

    /** 敵の同時攻撃の制限（EnemyGroup）。 */
    Group: {
      /** 同時に予備動作〜攻撃に入れる敵の数。SPEC §5 の上限は 2 */
      MaxAttackers: 2,
    },

    /** 捕まえられ方（拘束）の調整値。 */
    Grapple: {
      /** 足取りを振りほどくのに必要な入力回数（1 以上） */
      AnkleMashInputs: 8,
      /** 足取りの拘束時間（秒）。振りほどけないと前へ転ぶ */
      AnkleLimitSeconds: 1.6,
      /** 掴んだ側と彼女の距離（m） */
      AnkleStandoff: 0.85,
      /** 走って逃げる彼女を背後から掴んだとき、足取りになる割合（0..1） */
      AnkleChance: 0.5,
    },

    /** ウェーブ進行（EncounterDirector）の調整値。 */
    Encounter: {
      /** アリーナ中心の間隔（m）。-screenspan=N で上書き */
      ArenaPitch: 10,
      /** 1 アリーナに入る波の数（1 以上） */
      WavesPerArena: 2,
      /** アリーナの数（1 以上） */
      ArenaCount: 5,
      /** この X に近づいたらアリーナをロックする（中心との差 m） */
      EntryOffset: 2,
      /** 同じアリーナで次の波が出るまでの秒 */
      WaveGap: 1.2,
      /** プレイヤーの目の前に出ないための最小距離（m） */
      MinSpawnGap: 2.2,
      /** 倒れてから「倒れる音」を鳴らすまでの秒数 */
      BodyDropDelay: 0.7,
      BodyDropVolume: 0.95,
    },

    /** 画面ロック（BeltScreenLock）の調整値。 */
    BeltLock: {
      /** ロック時に見せる画面の半幅（m）。カメラから測れないときだけ使う予備値 */
      HalfWidth: 3.2,
      /** 画面端の余白（m） */
      EdgeMargin: 0.5,
      /** ロック中にカメラが動ける範囲（m） */
      GateRange: 0.5,
    },

    Feel: {
      HitHitStop: 0.065,
      ReceivedHitStop: 0.07,
      HitShake: 0.06,
      HitShakeSeconds: 0.16,
      ReceivedShake: 0.12,
      ReceivedShakeSeconds: 0.26,
      /** Heavy のときの揺れ倍率 */
      HeavyShakeScale: 1.4,
      /** Heavy のときのヒットストップ倍率 */
      HeavyHitStopScale: 1.3,
      /** 予備動作の残り何秒で回避を始めるか */
      EvadeLeadSeconds: 0.42,
      /** 拘束役が z+ へ回避する距離（m） */
      EvadeDistance: 0.90,
      /** 回避の所要秒 */
      EvadeSeconds: 0.30,
      /** 彼女が膝を崩す秒・沈みの深さ（m） */
      BuckleSeconds: 0.30,
      BuckleDepth: 0.15,
      /** 回避開始から命中が来ないときの保険（秒） */
      DodgeHitGrace: 0.40,
      /** 回避の横成分（m） */
      EvadeLateral: 0.35,
      /** 命中後に回避位置を保つ秒 */
      EvadeHoldSeconds: 1.10,
      /** 顔トドメで倒れる瞬間の小さな launch（m / m） */
      FinisherLaunchDistance: 0.45,
      FinisherLaunchHeight: 0.08,
      /** 被弾の声を続けて出さない間隔（秒） */
      HurtVoiceInterval: 0.55,
    },

    Pinball: {
      Chance: 0.35,
      CooldownSeconds: 20,
      Rounds: 3,
      WindowHalfSeconds: 0.12,
      WindowNarrowing: 0.02,
      Distance: 1.15,
      DistanceGain: 0.18,
      Speed: 3.2,
      SpeedGain: 0.5,
    },

    /** 被弾時のカメラワーク（CameraDirector）の調整値。 */
    CameraDirection: {
      PushInScale: 0.9,
      PushInSeconds: 0.2,
      HitPullScale: 1.1,
      HitPullSeconds: 0.3,
      HitPivotDrop: -0.1,
      HitPivotSeconds: 0.3,
      StaggerPullScale: 1.16,
      StaggerPullSeconds: 0.45,
      StaggerPivotDrop: -0.18,
      StaggerPivotSeconds: 0.45,
      DeathPullScale: 1.25,
      DeathPivotDrop: -0.85,
      DeathPivotSeconds: 0.5,
      DeathHoldSeconds: 0.5,
    },

    WristLock: {
      Chance: 0,
      Duration: 4,
      InputsToBreak: 8,
      MoveScale: 0.7,
      EscapeNeedScale: 1.3,
      Cooldown: 25,
      Grace: 1.5,
    },
  };
}

export type RyonaConfigData = ReturnType<typeof createDefaults>;
export type EnemySettings = RyonaConfigData['Enemy'];

/**
 * 既定値に、書き出した .asset の値を重ねる。
 * - 既定値に無い項目は捨てて warnings に積む（C# 側で消えた・名前が変わったフィールド）。
 * - bool は Unity の YAML では 0 / 1 なので、既定値が bool の項目は数値を bool に直す。
 * - Vector3 / Color のような入れ子は項目ごとに重ねる（足りない成分は既定値のまま）。
 */
export function mergeConfig(source: unknown, warnings: string[] = []): RyonaConfigData {
  const result = createDefaults();
  overlay(result as unknown as Record<string, unknown>, source, '', warnings);
  return result;
}

function overlay(target: Record<string, unknown>, source: unknown, path: string, warnings: string[]): void {
  if (source == null || typeof source !== 'object') return;
  for (const [k, v] of Object.entries(source as Record<string, unknown>)) {
    const here = path ? `${path}.${k}` : k;
    if (!(k in target)) {
      warnings.push(`未知の項目: ${here}`);
      continue;
    }
    const current = target[k];
    if (current !== null && typeof current === 'object') {
      overlay(current as Record<string, unknown>, v, here, warnings);
    } else if (typeof current === 'boolean') {
      if (typeof v === 'boolean') target[k] = v;
      else if (typeof v === 'number') target[k] = v !== 0;
      else warnings.push(`型が違う: ${here}（bool に ${JSON.stringify(v)}）`);
    } else if (typeof current === 'number') {
      if (typeof v === 'number' && Number.isFinite(v)) target[k] = v;
      else warnings.push(`型が違う: ${here}（数値に ${JSON.stringify(v)}）`);
    } else {
      target[k] = v;
    }
  }
}

type Listener = (config: RyonaConfigData) => void;

export class RyonaConfig {
  /** Unity の Resources 上のアセット名（tools/asset-to-json.ts が読む元）。 */
  static readonly ResourcePath = 'RyonaConfig';

  private static _instance: RyonaConfigData | null = null;
  private static readonly listeners = new Set<Listener>();

  private constructor() {}

  /** 既定値だけの設定（アセットが無いとき・テスト用）。 */
  static defaults(): RyonaConfigData {
    return createDefaults();
  }

  /** 唯一の設定。初回に RyonaConfig.json（書き出したアセット）を既定値へ重ねて作る。 */
  static get instance(): RyonaConfigData {
    if (!RyonaConfig._instance) {
      const warnings: string[] = [];
      RyonaConfig._instance = mergeConfig(assetJson, warnings);
      for (const w of warnings) console.warn(`[RyonaConfig] ${w}`);
    }
    return RyonaConfig._instance;
  }

  /** テストや撮影で差し替える（Unity の internal set 相当）。null で読み直し。 */
  static setInstance(config: RyonaConfigData | null): void {
    RyonaConfig._instance = config;
  }

  /** 敵 1 体ぶんの実行時コピー（Unity の EnemySettings.Clone）。敵はアセットを直接書き換えない。 */
  static cloneEnemy(settings: EnemySettings = RyonaConfig.instance.Enemy): EnemySettings {
    return structuredClone(settings);
  }

  /**
   * 設定変更の購読（Unity の OnConfigChanged / ConfigurableMonoBehaviour）。戻り値で解除する。
   * Unity ではインスペクタの編集（OnValidate）で発火する。ここでは notifyChanged を呼んだときに発火する。
   */
  static onChanged(listener: Listener): () => void {
    RyonaConfig.listeners.add(listener);
    return () => { RyonaConfig.listeners.delete(listener); };
  }

  /** 設定の再適用を通知する。 */
  static notifyChanged(config?: RyonaConfigData): void {
    const c = config ?? RyonaConfig.instance;
    for (const l of RyonaConfig.listeners) l(c);
  }
}

// 開発中に RyonaConfig.json を書き換えたら、ページを読み直さずに再適用する（Unity の OnValidate 相当）。
if (import.meta.hot) {
  import.meta.hot.accept('./RyonaConfig.json', mod => {
    if (!mod) return;
    RyonaConfig.setInstance(mergeConfig(mod.default));
    RyonaConfig.notifyChanged();
  });
}
