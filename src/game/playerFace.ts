// PlayerFace.cs の移植。被弾したときの苦悶の表情。
//
// 痛みを「眉を寄せる（angry）＋眉を上げる（sad）＋口を開ける（aa）＋目を細める（blink）」の重ね合わせで作る。
// 顔ヒットと腹パンでは配合を分け、拘束中・馬乗り中は専用の表情（怯え・朦朧・失神）に切り替える。
// 平常時はまばたきだけを動かす。倒れている間は苦悶を保ち、立ち上がるときにゆっくり戻す。
//
// VRM 本体（Vrm10Instance の Expression とブレンドシェイプ）への書き込みは FaceSink に、
// 彼女・拘束・アニメーター・馬乗りの状態は PlayerFaceEnv に注入する。ここは「どの重みをいつ書くか」だけを持つ。
import { StaggerTier, GrappleKind, type HitResult } from '../core';
import { Mathf } from '../unity/math';
import { SfxId } from './feel/proceduralSfx';
import type { SfxAudioBuffer } from './feel/webAudioSfx';

// ---------------------------------------------------------------- 配合
export interface PainShape { angry: number; sad: number; mouth: number; grit: number; blink: number }

/** 顔を殴られたときの既定の配合。目を強くつぶり、眉を下げて寄せ、口を結んで歯を食いしばる（苦痛に耐える顔）。 */
export const DefaultFacePain: PainShape = { angry: 0.95, sad: 0.18, mouth: 0.10, grit: 1.00, blink: 1.00 };
/** 腹パンの既定の配合。眉を寄せたまま口を開け、目を強くつぶって息を漏らす。 */
export const DefaultBellyPain: PainShape = { angry: 0.93, sad: 0.24, mouth: 0.52, grit: 0.40, blink: 1.00 };

export function lerpPain(a: PainShape, b: PainShape, t: number): PainShape {
  t = Mathf.clamp01(t);
  return {
    angry: Mathf.lerp(a.angry, b.angry, t), sad: Mathf.lerp(a.sad, b.sad, t), mouth: Mathf.lerp(a.mouth, b.mouth, t),
    grit: Mathf.lerp(a.grit, b.grit, t), blink: Mathf.lerp(a.blink, b.blink, t),
  };
}

/** 被弾の顔で直接動かすブレンドシェイプ（表情シートも同じ名前を使う）。 */
export const HurtShapeNames = ['Fcl_EYE_Close', 'Fcl_EYE_Angry', 'Fcl_BRW_Angry', 'Fcl_BRW_Sorrow', 'Fcl_MTH_A', 'Fcl_MTH_U', 'Fcl_MTH_O'] as const;
/** どの Expression にも割り当てられていないので、直接書いても上書きされないシェイプ。 */
export const DirectHurtShapes = ['Fcl_EYE_Angry', 'Fcl_BRW_Angry', 'Fcl_BRW_Sorrow'] as const;

/** 見比べ用の配合（voice_faces.png）。 */
export function hurtFaceSheet(): [string, Record<string, number>][] {
  const F = (squeeze: number, browAngry: number, browSorrow: number, a: number, u: number, o: number): Record<string, number> => ({
    Fcl_EYE_Close: 1, Fcl_EYE_Angry: squeeze, Fcl_BRW_Angry: browAngry, Fcl_BRW_Sorrow: browSorrow, Fcl_MTH_A: a, Fcl_MTH_U: u, Fcl_MTH_O: o,
  });
  const sq = 0.8, ba = 0.7, bs = 0.45;
  return [
    ['閉じるだけ（以前）', F(0, 0, 0, 0, 0, 0)],
    ['強く閉じる', F(sq, ba, bs, 0, 0, 0)],
    ['う（hurt_small）', F(sq, ba, bs, 0, 0.8, 0)],
    ['あ（hurt_large）', F(sq, ba, bs, 0.85, 0, 0)],
    ['お（hurt_belly）', F(sq, ba, bs, 0, 0, 0.8)],
    ['ふ（hurt_belly 後半）', F(sq, ba, bs, 0, 0.45, 0)],
    ['拘束中 お', F(sq, ba * 0.5, 0.65, 0, 0, 0.8)],
    ['拘束中 あ', F(sq, ba * 0.5, 0.65, 0.85, 0, 0)],
  ];
}

export enum Vowel { None, A, U, O }

// ---------------------------------------------------------------- 声の音量の推移
/** 声の音量の推移（20ms ごと、最大 1 に正規化）。「お」→「ふ」のように 2 つの山がある声は、2 つ目の山から母音を切り替える。 */
export class VoiceEnvelope {
  static readonly Step = 0.02;
  level: number[] = [];
  /** 声が出始める秒（冒頭の無音を飛ばす）。 */
  soundStart = 0;
  /** 声が消える秒。 */
  soundEnd = 0;
  /** 2 つ目の山の始まり（無ければ負）。 */
  secondPeak = -1;

  at(t: number): number {
    if (this.level.length === 0 || t < 0) return 0;
    const f = t / VoiceEnvelope.Step;
    const i = Math.floor(f);
    if (i >= this.level.length - 1) return i === this.level.length - 1 ? this.level[i] : 0;
    return Mathf.lerp(this.level[i], this.level[i + 1], f - i);
  }

  /** 波形（先頭チャンネル）から作る。読めなければ「鳴っている間ずっと半開き」で代用する。 */
  static fromSamples(samples: Float32Array | null, sampleRate: number, duration: number): VoiceEnvelope {
    const env = new VoiceEnvelope();
    if (!samples || samples.length === 0) {
      env.level = [0.6, 0.6];
      env.soundStart = 0;
      env.soundEnd = duration;
      return env;
    }
    const window = Math.max(1, Math.round(sampleRate * VoiceEnvelope.Step));
    const frames = samples.length;
    const count = Math.ceil(frames / window);
    const level: number[] = new Array(count);
    let peak = 1e-5;
    for (let w = 0; w < count; w++) {
      let sum = 0, n = 0;
      const end = Math.min(frames, (w + 1) * window);
      for (let f = w * window; f < end; f++) { sum += samples[f] * samples[f]; n++; }
      const rms = n > 0 ? Math.sqrt(sum / n) : 0;
      level[w] = rms;
      peak = Math.max(peak, rms);
    }
    // 最大で 1 に揃え、小さい雑音は 0 に落とす
    for (let w = 0; w < count; w++) level[w] = Mathf.clamp01((level[w] / peak - 0.08) / 0.92);
    env.level = level;

    const first = level.findIndex(v => v > 0.12);
    let last = -1;
    for (let i = level.length - 1; i >= 0; i--) if (level[i] > 0.12) { last = i; break; }
    env.soundStart = first >= 0 ? first * VoiceEnvelope.Step : 0;
    env.soundEnd = last >= 0 ? (last + 1) * VoiceEnvelope.Step : duration;

    // 2 つ目の山: 1 つ目の山のあと、いったん 0.15 未満まで落ちてから 0.15 を超えた所
    if (first >= 0) {
      let dipped = false;
      for (let w = first + 1; w < count; w++) {
        if (!dipped && level[w] < 0.15) dipped = true;
        else if (dipped && level[w] > 0.15) { env.secondPeak = w * VoiceEnvelope.Step; break; }
      }
    }
    return env;
  }
}

// ---------------------------------------------------------------- 注入
/** VRM への書き込み先。 */
export interface FaceSink {
  setExpression(key: 'angry' | 'sad' | 'aa' | 'ih' | 'blink' | 'ou' | 'oh' | 'surprised', weight: number): void;
  /** Fcl_EYE_Angry（0-100）。無ければ何もしない。 */
  setEyeAngry(weight: number): void;
  /** Fcl_BRW_Angry（0-100）。 */
  setBrowAngry(weight: number): void;
  /** Fcl_BRW_Sorrow（0-100、困り眉）。 */
  setWorriedBrow(weight: number): void;
  /** 困り眉のメッシュがあるか。ある間は Sad の表情（眉込み）を使わず、眉はこのシェイプで作る。 */
  readonly hasWorriedBrow: boolean;
  /** 困り眉の現在の重み（0-100）。 */
  worriedBrow(): number;
}

export interface FaceGrapple {
  isGrappled: boolean;
  isHandingOff: boolean;
  kind: GrappleKind;
  isBearHugContact: boolean;
  isWallPin: boolean;
  frontEscapePoseWeight: number;
  frontEscapeEffort: number;
  wallEntranceSurprise: number;
  kneeResetLift: number;
}

export enum FaceAnimState { Other, Down, GetUp }

export interface FaceAnim {
  state: FaceAnimState;
  stateTime: number;
  stateDuration: number;
  heldFacePunchImpulse: number;
  heldFacePunchBrace: number;
  heldComboDangle: number;
  isHeldBellyPunch: boolean;
  isHeldFacePunch: boolean;
  heldBellyPunchFold: number;
  heldBellyPunchAge: number;
  heldBellyPunchFatigue: number;
  heldBellyCaptorLift: number;
  heldFacePunchFatigue: number;
  dreadLook: number;
  finisherHoistWeight: number;
}

export interface FaceMount { fear: number; headRecoil: number; mountFatigue: number; isMountKnockedOut: boolean }

export interface PlayerFaceEnv {
  /** unscaled の現在時刻（秒）。 */
  now(): number;
  random(): number;
  readonly isDead: boolean;
  grapple(): FaceGrapple | null;
  anim(): FaceAnim | null;
  mount(): FaceMount | null;
  log?(message: string): void;
}

/** 被弾の文脈（PlayerStats が OnHit の前に立てる値）。 */
export interface HitContext {
  /** 殴られた場所が腹か。 */
  belly: boolean;
  /** 直前の攻撃者が、いまの拘束役か（締め付けは密着のタイミングで表情を作る）。 */
  attackerIsCaptor: boolean;
}

// ---------------------------------------------------------------- 本体
export class PlayerFace {
  // --- 苦悶の作り ---
  facePain: PainShape = { ...DefaultFacePain };
  bellyPain: PainShape = { ...DefaultBellyPain };
  /** 腹ヒットで表情の濃さを底上げする量。 */
  bellyPeakBonus = 0.10;
  /** 腹ヒットで苦悶を保つ追加時間（秒）。 */
  bellyHoldExtraSeconds = 0.18;
  // --- 速さ ---
  raiseSeconds = 0.05;
  releaseSeconds = 0.35;
  holdExtraSeconds = 0.12;
  // --- 倒れている間 ---
  downPain = 0.80;
  getUpPain = 0.45;
  closeEyesWhenDown = true;
  /** ダメージを受けたあとの表情は目を閉じるのを標準にする（ユーザー指定 2026-11-23）。 */
  closeEyesWhenHurt = true;
  /** 最後にダメージを受けてから、この秒数は目を閉じたままにする。 */
  hurtEyesClosedSeconds = 0.6;
  eyeCloseAtDown = 0.38;
  /**
   * 倒れている／起き上がっている間のまぶたの下がり具合（0 = 開く、1 = 閉じる）。殴られた直後（hurtEyesClosedSeconds）は閉じる。
   * 以前は倒れている間ずっと閉じていた（苦痛の表情の強さ 0.80 で目を閉じる形が上限に達し、さらに eyeCloseAtDown で閉じた）。
   * 顔が読めないので、半目でぼうっとしている形にする（サンドボックスで指摘、2026-11-27）。
   */
  downEyeLid = 0.35;
  eyeOpenAtGetUp = 0.55;
  eyeCloseSeconds = 0.22;
  // --- まばたき ---
  blinkEnabled = true;
  blinkIntervalMin = 2.6;
  blinkIntervalMax = 5.2;
  blinkSeconds = 0.16;
  // --- 被弾の瞬間 ---
  squeezeSeconds = 0.45;
  heldSqueezeSeconds = 0.32;
  eyeSqueeze = 0.8;
  squeezeBrowAngry = 0.7;
  squeezeBrowSorrow = 0.45;
  voiceMouthA = 0.85;
  voiceMouthU = 0.8;
  voiceMouthO = 0.8;

  /** 0 以上にすると、その濃さで固定する（撮影・確認用）。負で通常動作。 */
  previewAmount = -1;
  /** 0-1 で腹パンの配合へ寄せる（撮影・確認用）。負なら通常動作。 */
  previewBelly = -1;

  private lastHurtAt = -10;
  private _squeeze = 0;
  private squeezeUntil = 0;

  private voiceActive = false;
  private voiceId: SfxId = SfxId.HurtSmall;
  private voiceStart = 0;
  private voicePitch = 1;
  private voiceEnv: VoiceEnvelope | null = null;
  private _voiceOpen = 0;
  private _voiceWeight = 0;
  private _voiceVowel = Vowel.None;
  private envelopes = new WeakMap<object, VoiceEnvelope>();

  private pain = 0;
  private peak = 0;
  private holdUntil = 0;
  private _bellyBlend = 0;
  private bellyTarget = 0;

  private mountFearActive = false;
  private originalBrowWeight = 0;
  private heldFaceActive = false;
  private heldImpact = 0;
  private heldImpactUntil = 0;
  private heldGenericHit = false;
  private wroteSorrow = false;

  private blinkTimer = 2;
  private blinkT = -1;
  private eyeClose = 0;
  private eyesShut = false;

  constructor(readonly env: PlayerFaceEnv, readonly sink: FaceSink | null) {}

  private log(m: string) { this.env.log?.(m); }

  // --- 読み取り（テスト・ログ用） ---
  get squeeze(): number { return this._squeeze; }
  get voiceOpen(): number { return this._voiceOpen * this._voiceWeight; }
  get voiceVowel(): Vowel { return this._voiceWeight > 0.001 ? this._voiceVowel : Vowel.None; }
  get bellyBlend(): number { return this._bellyBlend; }
  get currentShape(): PainShape { return lerpPain(this.facePain, this.bellyPain, this._bellyBlend); }
  get painNow(): number { return this.pain; }

  private get recentlyHurt(): boolean { return this.closeEyesWhenHurt && this.env.now() - this.lastHurtAt < this.hurtEyesClosedSeconds; }

  private usesHeldFace(): boolean {
    const g = this.env.grapple();
    return !this.env.isDead && !!g && g.isGrappled && !g.isHandingOff;
  }

  // ------------------------------------------------------------------ 声
  /** 被弾の声が鳴った（WebAudioSfx.hurtVoicePlayed）。口の形をその声の母音にし、開きを音量に合わせる。 */
  onHurtVoice(id: SfxId, clip: SfxAudioBuffer | null, pitch: number): void {
    if (!clip || this.env.isDead) return;
    this.voiceActive = true;
    this.voiceId = id;
    this.voiceStart = this.env.now();
    this.voicePitch = Math.max(0.1, pitch);
    this.voiceEnv = this.envelopeOf(clip);

    // 声が出ている間は目を開けない。ただし拘束中は連撃の合間に目を開けるので延ばさない。
    if (this.voiceEnv && !this.usesHeldFace()) {
      this.squeezeUntil = Math.max(this.squeezeUntil, this.voiceStart + this.voiceEnv.soundEnd / this.voicePitch);
    }
  }

  private envelopeOf(clip: SfxAudioBuffer): VoiceEnvelope {
    const cached = this.envelopes.get(clip);
    if (cached) return cached;
    let samples: Float32Array | null = null;
    try { samples = clip.getChannelData(0); } catch { samples = null; }
    const sampleRate = clip.duration > 0 ? clip.length / clip.duration : 44100;
    const env = VoiceEnvelope.fromSamples(samples, sampleRate, clip.duration);
    this.envelopes.set(clip, env);
    this.log(`[Face] voice envelope: sound ${env.soundStart.toFixed(2)}-${env.soundEnd.toFixed(2)}s second=${env.secondPeak.toFixed(2)}s`);
    return env;
  }

  /** この声のこの時刻の母音。「おふっ」は 2 つ目の山から「う」にする。 */
  private vowelAt(t: number): Vowel {
    switch (this.voiceId) {
      case SfxId.HurtSmall: return Vowel.U;
      case SfxId.HurtLarge: return Vowel.A;
      case SfxId.HurtBelly:
        return this.voiceEnv && this.voiceEnv.secondPeak > 0 && t >= this.voiceEnv.secondPeak - 0.02 ? Vowel.U : Vowel.O;
      default: return Vowel.A;
    }
  }

  /** 目を強く閉じる重みと、声に合わせた口を毎フレーム進める。 */
  private updateHurtFace(dt: number): void {
    const now = this.env.now();
    const squeezing = now < this.squeezeUntil && !this.env.isDead;
    // 閉じるのは一瞬（反射）、開けるのはゆっくり
    this._squeeze = Mathf.moveTowards(this._squeeze, squeezing ? 1 : 0, dt / (squeezing ? 0.03 : 0.15));

    let targetOpen = 0, targetWeight = 0;
    if (this.voiceActive && this.voiceEnv) {
      const t = (now - this.voiceStart) * this.voicePitch; // 声の中の秒
      if (t <= this.voiceEnv.soundEnd + 0.05) {
        // 声が出る少し前から口の形を作る（冒頭の無音のあいだは苦悶の口のまま）
        if (t >= this.voiceEnv.soundStart - 0.04) {
          targetWeight = 1;
          targetOpen = this.voiceEnv.at(t + 0.02); // 口は音より少しだけ先に開く
          this._voiceVowel = this.vowelAt(t);
        }
      } else {
        this.voiceActive = false;
      }
    }

    // 開きは音量どおり速く追い、閉じはわずかに遅らせる（パクパクしない）
    this._voiceOpen = Mathf.moveTowards(this._voiceOpen, targetOpen, dt / (targetOpen > this._voiceOpen ? 0.03 : 0.07));
    this._voiceWeight = Mathf.moveTowards(this._voiceWeight, targetWeight, dt / (targetWeight > 0 ? 0.04 : 0.12));
    if (this._voiceWeight <= 0.001) this._voiceVowel = Vowel.None;
  }

  // ------------------------------------------------------------------ 被弾
  onHitReceived(result: HitResult, ctx: HitContext): void {
    const now = this.env.now();
    if (result.damage > 0) this.lastHurtAt = now;

    const held = this.usesHeldFace();
    const grapple = this.env.grapple();
    // 締め付けは密着のタイミングで表情を作る。
    if (held && grapple && grapple.isBearHugContact && ctx.attackerIsCaptor) return;

    // 殴られたら反射で目を強く閉じる（拘束中も、腹でも顔でも）。
    if (result.damage > 0) this.squeezeUntil = Math.max(this.squeezeUntil, now + (held ? this.heldSqueezeSeconds : this.squeezeSeconds));

    const belly = ctx.belly;
    if (held && grapple && grapple.kind !== GrappleKind.BearHug && result.damage > 0) {
      // 拘束中の腹への一撃は短く反応し、次の一撃までに目を開ける。
      this.heldGenericHit = !belly;
      this.heldImpactUntil = belly ? now + 0.12 : 0;
      if (belly) return;
    }

    // 腹パンは顔ヒットと別の配合にする。
    this.bellyTarget = belly ? 1 : 0;

    let peak: number;
    switch (result.stagger) {
      case StaggerTier.Small: peak = 0.66; break;
      case StaggerTier.Medium: peak = 0.88; break;
      case StaggerTier.Large: peak = 1; break;
      default: peak = 0.45;
    }
    // 表情の保持は硬直＋0.12 秒。目を閉じる時間（closeEyesWhenHurt）より長くすると
    // 「痛みが引いたのに顔が耐えたまま」になるので、自然な方を選ぶ。
    let hold = result.stunSeconds + this.holdExtraSeconds;

    // 腹パンは同じ段でも重く見せる。
    if (belly) { peak += this.bellyPeakBonus; hold += this.bellyHoldExtraSeconds; }

    // 連続で殴られたときは、強いほうを残す（弱い一撃で上書きしない）
    this.peak = Math.max(this.peak, Mathf.clamp01(peak));
    this.holdUntil = Math.max(this.holdUntil, now + hold);
    this.log(`[Face] hit tier=${StaggerTier[result.stagger]} zone=${belly ? 'belly' : 'face'} peak=${peak.toFixed(2)} hold=${hold.toFixed(2)}`);
  }

  // ------------------------------------------------------------------ 毎フレーム
  /** dt は unscaled の経過秒。 */
  update(dt: number): void {
    // 顔ヒット ⇔ 腹パンの配合は、痛みが引くのと同じ速さで戻す。一瞬で切り替えると、連続で殴られたときに顔がパタパタ変わる。
    const blendSeconds = this.bellyTarget > this._bellyBlend ? this.raiseSeconds : this.releaseSeconds;
    this._bellyBlend = Mathf.moveTowards(this._bellyBlend, this.bellyTarget, dt / Math.max(0.01, blendSeconds));

    // 目を強く閉じる・声に合わせた口も、VRM が無くても進める（テストが読めるように）。
    this.updateHurtFace(dt);

    if (!this.sink) return;
    const now = this.env.now();

    if (this.previewAmount >= 0) {
      this.clearMountFear();
      this.clearHeldFace();
      this.pain = Mathf.clamp01(this.previewAmount);
      if (this.previewBelly >= 0) this._bellyBlend = Mathf.clamp01(this.previewBelly);
      this.apply(this.pain, 0);
      return;
    }

    this.updateBlink(dt);
    this.updateEyesClosed(dt);
    this.holdWhileDown();

    if (now < this.holdUntil) this.pain = Mathf.moveTowards(this.pain, this.peak, dt / Math.max(0.01, this.raiseSeconds));
    else this.pain = Mathf.moveTowards(this.pain, 0, dt / Math.max(0.01, this.releaseSeconds));

    // 溜め終わったら次のヒットに備えてピークを戻す
    if (this.pain <= 0.001) this.peak = 0;

    const mount = this.env.mount();
    if (mount && mount.fear > 0) {
      this.applyMountFear(mount, mount.fear, mount.headRecoil);
      return;
    }
    this.clearMountFear();

    const held = this.usesHeldFace();
    if (!held) {
      this.heldImpactUntil = 0;
      this.heldGenericHit = false;
    }

    if (held && (!this.heldGenericHit || this.pain <= 0.001)) {
      this.applyHeldFace(dt);
    } else {
      this.clearHeldFace();
      // 苦悶が強いあいだはまばたきを止める（目を細めているので二重になる）。
      this.apply(this.pain, Mathf.clamp01(1 - this.pain * 2));
    }
  }

  /** 倒れている／立ち上がっている間は、怯みが切れても顔を歪ませておく。 */
  private holdWhileDown(): void {
    const anim = this.env.anim();
    if (!anim) return;
    const floor = anim.state === FaceAnimState.Down ? this.downPain : anim.state === FaceAnimState.GetUp ? this.getUpPain : 0;
    if (floor <= 0) return;
    this.peak = Math.max(this.peak, floor);
    this.holdUntil = Math.max(this.holdUntil, this.env.now() + 0.08);
  }

  private updateBlink(dt: number): void {
    if (!this.blinkEnabled) { this.blinkT = -1; return; }
    if (this.blinkT >= 0) {
      this.blinkT += dt;
      if (this.blinkT >= this.blinkSeconds) {
        this.blinkT = -1;
        this.blinkTimer = this.blinkIntervalMin + this.env.random() * (this.blinkIntervalMax - this.blinkIntervalMin);
      }
      return;
    }
    this.blinkTimer -= dt;
    if (this.blinkTimer <= 0) this.blinkT = 0;
  }

  /** まばたきの閉じ具合（0=開いている、1=閉じている）。 */
  blinkAmount(): number {
    if (this.blinkT < 0) return 0;
    const u = Mathf.clamp01(this.blinkT / Math.max(0.01, this.blinkSeconds));
    if (u < 0.35) return u / 0.35;
    if (u < 0.55) return 1;
    return 1 - (u - 0.55) / 0.45;
  }

  /** 倒れたら目を閉じる。倒れきる手前で閉じ、立ち上がりの途中で開ける。 */
  private updateEyesClosed(dt: number): void {
    let target = 0;
    const anim = this.env.anim();
    if (this.closeEyesWhenDown && anim) {
      if (anim.state === FaceAnimState.Down) target = this.progress(anim) > this.eyeCloseAtDown ? this.downEyeLid : 0;
      else if (anim.state === FaceAnimState.GetUp) target = this.progress(anim) < this.eyeOpenAtGetUp ? this.downEyeLid : 0;
    }
    // グロッキー〜抱え上げの間は目を閉じる。半眼のまま殴られ続けるより、意識が遠のいて晒されているように見える。
    if (anim && (anim.heldComboDangle > 0.5 || anim.finisherHoistWeight > 0.4)) target = 1;

    this.eyeClose = Mathf.moveTowards(this.eyeClose, target, dt / Math.max(0.01, this.eyeCloseSeconds));

    if (target > 0.5 && !this.eyesShut) { this.eyesShut = true; this.log('[Face] eyes shut'); }
    else if (target < 0.5 && this.eyesShut) { this.eyesShut = false; this.log('[Face] eyes open'); }
  }

  private progress(anim: FaceAnim): number {
    return anim.stateDuration <= 0.01 ? 0 : Mathf.clamp01(anim.stateTime / anim.stateDuration);
  }

  /** いまの目を閉じる重み（0=開 1=閉）。テスト用。 */
  get eyeCloseWeight(): number { return this.eyeClose; }

  // ------------------------------------------------------------------ 拘束中
  private applyHeldFace(dt: number): void {
    const sink = this.sink as FaceSink;
    const g = this.env.grapple() as FaceGrapple;
    const anim = this.env.anim();
    const now = this.env.now();
    const worry = g.frontEscapePoseWeight;
    const effort = g.frontEscapeEffort * worry;
    // 拘束中の顔面パンチ: 当たった直後に目を閉じ、合間は怯えて見つめつつ打数とともに朦朧とする。
    const impulse = anim ? anim.heldFacePunchImpulse : 0;
    const brace = anim ? anim.heldFacePunchBrace : 0;
    const dangle = anim ? anim.heldComboDangle : 0;
    const heldBelly = !!anim && anim.isHeldBellyPunch;
    const heldFacePunch = !!anim && anim.isHeldFacePunch;
    const bellyFold = heldBelly && anim ? Mathf.clamp01(anim.heldBellyPunchFold) : 0;
    const bellyAge = heldBelly && anim ? anim.heldBellyPunchAge : 0;
    const bellyFatigue = heldBelly && anim ? anim.heldBellyPunchFatigue : 0;
    const bellyLift = heldBelly && anim ? anim.heldBellyCaptorLift : 0;
    const faceFatigue = heldFacePunch && anim ? anim.heldFacePunchFatigue : 0;
    const dread = anim && g.kind === GrappleKind.Back ? anim.dreadLook : 0;

    if (sink.hasWorriedBrow && !this.heldFaceActive) this.originalBrowWeight = sink.worriedBrow();
    this.heldFaceActive = true;

    const reacting = g.isBearHugContact || now < this.heldImpactUntil || impulse > 0.02;
    this.heldImpact = Mathf.moveTowards(this.heldImpact, reacting ? 1 : 0, dt / (reacting ? 0.04 : 0.12));

    const wb = sink.hasWorriedBrow;
    let brow = Mathf.lerp(65 + 17 * worry + 6 * effort, 34, brace);
    // 膝の予備動作では眉をはっきり上げる（フレーム間隔で 74 を割らないように）。
    if (g.kind === GrappleKind.Pin && !g.isWallPin) brow = Math.max(brow, Mathf.lerp(76, 92, worry));
    let angry: number, sad: number, mouth: number, grit: number, blink: number, squeeze: number;
    let surprised = 0;

    if (heldFacePunch && impulse > 0.08) {
      // 顔面パンチ被弾瞬間: 目を強く瞑り、歯を食いしばった激しい苦悶。
      brow = 92; angry = 0.88; sad = wb ? 0 : 0.90; mouth = 0.58; grit = 0.88; blink = 1; squeeze = 0.92;
    } else if (heldBelly && bellyAge < 0.36 && bellyFold > 0.15) {
      // 腹パン二段苦悶: 初動は息が漏れて口が大きく開き、拳のめり込みで目を固く閉じて歯を食いしばる。
      const gritPhase = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.11, 0.25, bellyAge));
      brow = 95;
      angry = Mathf.lerp(0.84, 0.92, gritPhase);
      sad = wb ? 0 : 0.92;
      mouth = Mathf.lerp(0.76, 0.44, gritPhase);
      grit = Mathf.lerp(0.42, 0.92, gritPhase);
      blink = 1; squeeze = 0.96;
    } else if (this.heldImpact > 0.05) {
      // 汎用打撃の被弾瞬間: 目をぎゅっと閉じ、息が詰まる苦悶で口を大きく開ける。
      brow = 92; angry = 0.88; sad = wb ? 0 : 0.90; mouth = 0.65; grit = 0.85; blink = 1; squeeze = 0.92;
    } else if (g.isWallPin && this.heldImpact <= 0.05 && g.wallEntranceSurprise > 0.05) {
      // 二人目に手首を掴まれた瞬間の「えっ？（なにするの？）」。眉を上げ、目を丸くして、口が小さく「え」の形に開く。
      const shock = Mathf.clamp01(g.wallEntranceSurprise);
      brow = Math.max(brow, Mathf.lerp(80, 100, shock));
      angry = 0; sad = wb ? 0 : 0.30 * shock; mouth = Mathf.lerp(0.10, 0.26, shock); grit = 0; blink = 0; squeeze = 0;
      surprised = 0.85 * shock;
    } else if (dangle >= 0.2) {
      // フィニッシュ前のグロッキー／引き起こし晒し: 半目で意識朦朧、引き起こし時は無防備に薄く目と口が開く。
      const hoist = anim ? anim.finisherHoistWeight : 0;
      brow = Mathf.lerp(Mathf.lerp(95, 68, dangle), 80, hoist);
      angry = 0.15 * (1 - 0.5 * dangle);
      sad = wb ? 0 : Mathf.lerp(0.55, 0.72, hoist);
      mouth = Mathf.lerp(Mathf.lerp(0.42, 0.26, dangle), 0.36, hoist);
      grit = 0.10;
      blink = this.closeEyesWhenHurt ? 1 : Mathf.lerp(0.78 * dangle, 0.58, hoist);
      squeeze = 0;
    } else if (heldFacePunch && brace > 0.02) {
      // 顔面パンチの合間: 序盤は怯えて相手を見つめ、打数とともに目がトロンと朦朧としていく。
      brow = Mathf.lerp(92, 76, faceFatigue);
      angry = Mathf.lerp(0.45, 0.20, faceFatigue);
      sad = wb ? 0 : Mathf.lerp(0.85, 0.70, faceFatigue);
      mouth = Mathf.lerp(0.32, 0.44, faceFatigue);
      grit = Mathf.lerp(0.60, 0.25, faceFatigue);
      blink = this.closeEyesWhenHurt ? 1 : Mathf.lerp(this.heldImpact, 0.42 * faceFatigue, brace);
      // 目を閉じたまま、序盤は痛みで力が入り、打数とともに抜けていく。
      squeeze = this.closeEyesWhenHurt ? Math.max(this.heldImpact, 0.35 * (1 - faceFatigue)) : this.heldImpact;
      surprised = 0.22 * (1 - faceFatigue) * (1 - blink);
    } else if (heldBelly || dread > 0.1) {
      // 予見・引き起こし中: 目を開けて攻撃側の敵を不安・恐怖で見つめる（苦悶を残しつつ怯える）。
      const dreadOrLift = Mathf.clamp01(Math.max(dread, bellyLift, heldBelly ? 0.75 : 0));
      brow = Math.max(brow, Mathf.lerp(80, 96, dreadOrLift));
      angry = Math.max(0.62 * brace, 0.42 * (heldBelly ? 1 : dread * 0.5));
      sad = wb ? 0 : Mathf.lerp(0.65, 0.90, dreadOrLift);
      mouth = Mathf.lerp(0.18, 0.38 + 0.10 * bellyFatigue, dreadOrLift);
      grit = Math.max(0.70 * brace, heldBelly ? 0.55 : 0.25 * dread);
      // 腹パンの合間（ダメージの後）は目を閉じたまま耐える。予見（殴られる前）は目を開けて相手を見る。
      const hurtClosed = this.closeEyesWhenHurt && heldBelly;
      blink = hurtClosed ? 1 : this.heldImpact;
      squeeze = hurtClosed ? Math.max(this.heldImpact, 0.40 * (1 - 0.5 * bellyFatigue)) : this.heldImpact;
      surprised = 0.26 * dreadOrLift * (1 - blink);
    } else if (g.kind === GrappleKind.AnkleGrab) {
      // 足取り: 振り返りざまの驚きと怯えの表情。
      brow = 90; angry = 0.25; sad = wb ? 0 : 0.85; mouth = 0.34; grit = 0.25;
      blink = this.heldImpact; squeeze = this.heldImpact;
      surprised = 0.24 * (1 - blink);
    } else {
      const agony = this.heldImpact;
      mouth = Mathf.lerp(0.14 + 0.035 * worry + 0.035 * effort, 0.55, agony) + 0.10 * brace;
      sad = wb ? 0 : 0.60 + 0.18 * worry;
      angry = 0.62 * brace;
      grit = 0.70 * brace;
      blink = agony; squeeze = agony;
      surprised = g.kind === GrappleKind.Pin && !g.isWallPin ? 0.22 * g.kneeResetLift * (1 - blink) : 0;
    }

    // ダメージの直後は、どの表情でも目を閉じたまま（連打の合間に目が開かない）。
    if (this.recentlyHurt) { blink = 1; surprised = 0; }

    this.writeShape({ angry, sad, mouth, grit, blink: Math.max(blink, squeeze) }, 1, blink, squeeze);
    if (wb) sink.setWorriedBrow(brow);
    sink.setExpression('surprised', surprised);
  }

  // ------------------------------------------------------------------ 馬乗り
  private applyMountFear(mount: FaceMount, fear: number, hit: number): void {
    const sink = this.sink as FaceSink;
    if (!this.mountFearActive && sink.hasWorriedBrow) this.originalBrowWeight = sink.worriedBrow();
    this.mountFearActive = true;

    const fatigue = mount.mountFatigue;
    const ko = mount.isMountKnockedOut;
    const wb = sink.hasWorriedBrow;
    let brow: number, angry: number, sad: number, mouth: number, grit: number, blink: number, squeeze: number;
    let surprised = 0;

    if (ko && hit < 0.1) {
      // 5発目後の失神・虚脱: 半目で口元の力が抜ける。
      brow = Mathf.lerp(this.originalBrowWeight, 68, fear);
      angry = 0.10 * fear; sad = wb ? 0 : 0.55 * fear; mouth = 0.28 * fear; grit = 0.08 * fear;
      blink = Mathf.lerp(this.eyeClose, this.closeEyesWhenHurt ? 1 : 0.78, fear);
      squeeze = 0;
    } else if (hit >= 0.08) {
      // 被弾瞬間: 目を強く瞑り、激しい苦悶で口を開ける。
      const impact = Mathf.clamp01(hit * 1.6);
      brow = Mathf.lerp(this.originalBrowWeight, 95, fear);
      angry = 0.88 * impact * fear; sad = wb ? 0 : 0.90 * fear;
      mouth = (0.30 + 0.38 * impact) * fear; grit = 0.82 * impact * fear;
      blink = Mathf.lerp(this.eyeClose, Mathf.clamp01(hit * 1.85), fear);
      squeeze = impact * fear;
    } else {
      // 跨られ・振りかぶりへの恐怖見上げ（被弾が進むと徐々に目がトロンとする）。
      brow = Mathf.lerp(this.originalBrowWeight, Mathf.lerp(94, 80, fatigue), fear);
      angry = 0.25 * fatigue * fear; sad = wb ? 0 : 0.82 * fear;
      mouth = (0.24 + 0.16 * fatigue) * fear; grit = (0.20 + 0.25 * fatigue) * fear;
      blink = Mathf.lerp(this.eyeClose, 0.35 * fatigue, fear);
      squeeze = 0;
      surprised = 0.30 * (1 - 0.7 * fatigue) * fear * (1 - blink);
    }

    // ダメージの直後は目を閉じたまま（振りかぶりを見上げるのは、間が空いてから）。
    if (this.recentlyHurt) {
      blink = Math.max(blink, Mathf.lerp(this.eyeClose, 1, fear));
      surprised = 0;
    }

    this.writeShape({ angry, sad, mouth, grit, blink: Math.max(blink, squeeze) }, 1, blink, squeeze);
    if (wb) sink.setWorriedBrow(brow);
    sink.setExpression('surprised', surprised);
  }

  private clearMountFear(): void {
    if (!this.mountFearActive || !this.sink) return;
    this.sink.setExpression('surprised', 0);
    if (this.sink.hasWorriedBrow) this.sink.setWorriedBrow(this.originalBrowWeight);
    this.mountFearActive = false;
  }

  private clearHeldFace(): void {
    if (!this.heldFaceActive || !this.sink) return;
    this.sink.setExpression('surprised', 0);
    if (this.sink.hasWorriedBrow) this.sink.setWorriedBrow(this.originalBrowWeight);
    this.heldFaceActive = false;
    this.heldImpact = 0;
  }

  // ------------------------------------------------------------------ 書き込み
  /** 濃さ 0-1 を表情に流し込む。blinkScale はまばたきを混ぜる割合（撮影時は 0 にして固定する）。 */
  apply(amount: number, blinkScale = 1): void {
    if (!this.sink) return;
    amount = Mathf.clamp01(amount);
    const shape = this.currentShape;
    // 痛みの濃さに比例させると、弱い一撃（濃さ 0.66）で 3 分の 2 しか閉じず「半開きで痛がっている」ように見える。ダメージを受けたらギュッと閉じる。
    let shapeBlink = shape.blink * Mathf.clamp01(amount * 1.45);
    // 倒れている間の苦痛の表情は、殴られた直後を除いて目を閉じきらない（downEyeLid）。
    const anim = this.env.anim();
    const lying = !!anim && (anim.state === FaceAnimState.Down || anim.state === FaceAnimState.GetUp);
    if (lying && !this.recentlyHurt) shapeBlink = Math.min(shapeBlink, this.downEyeLid);
    const blink = Mathf.clamp01(shapeBlink + this.blinkAmount() * blinkScale);
    this.writeShape(shape, amount, Math.max(blink, this.eyeClose));
  }

  private writeShape(shape: PainShape, amount: number, blink: number, squeezeOverride?: number): void {
    const sink = this.sink;
    if (!sink) return;

    // 声が出ている間は、口を声の母音に置き換える。Angry / Sad の表情は口の形も含むので、重ねると「う」の口が消える。
    const voice = this._voiceWeight;
    const open = this._voiceOpen;
    let a = 0, u = 0, o = 0;
    switch (this._voiceVowel) {
      case Vowel.A: a = open * this.voiceMouthA; break;
      case Vowel.U: u = open * this.voiceMouthU; break;
      case Vowel.O: o = open * this.voiceMouthO; break;
    }

    sink.setExpression('angry', shape.angry * amount * (1 - voice));
    sink.setExpression('sad', shape.sad * amount * (1 - voice));
    sink.setExpression('aa', Mathf.lerp(shape.mouth * amount, a, voice));
    sink.setExpression('ih', shape.grit * amount * (1 - voice));
    sink.setExpression('ou', u * voice);
    sink.setExpression('oh', o * voice);

    // 殴られたら目を強く閉じる。まぶたを閉じるだけだと眠っているように見えるので、目と眉に力を入れる。
    const squeeze = squeezeOverride ?? this._squeeze;
    sink.setExpression('blink', Math.max(blink, squeeze));
    sink.setEyeAngry(100 * this.eyeSqueeze * squeeze);
    sink.setBrowAngry(100 * this.squeezeBrowAngry * squeeze * (this.heldFaceActive ? 0.5 : 1));

    // 眉の内側を上げる。拘束中の困り眉（65）があればそれより弱めない。
    if (sink.hasWorriedBrow && (squeeze > 0.001 || this.wroteSorrow)) {
      const baseSorrow = this.heldFaceActive ? 65 : this.originalBrowWeight;
      sink.setWorriedBrow(Math.max(baseSorrow, 100 * this.squeezeBrowSorrow * squeeze));
      this.wroteSorrow = squeeze > 0.001;
    }
  }

  /** 無効化。残している表情を元に戻す。 */
  disable(): void {
    this.clearMountFear();
    this.clearHeldFace();
  }
}
