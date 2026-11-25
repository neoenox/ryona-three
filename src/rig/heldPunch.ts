// CharacterAnimator.HeldPunch.cs の移植。拘束中に殴られたときの「折れ」「首の振れ」「グロッキー」の状態と、その読み取り口。
// 姿勢（PoseGrabbed）が読む。Unity では CharacterAnimator のフィールドだったものを 1 つのクラスに寄せた。
import * as THREE from 'three';
import { Mathf } from '../unity/math';

/** 腹パンの連打を指揮する側（HeldBellyPunchDirector）から読むもの。 */
export interface PunchDirectorView {
  /** 腹パンの連続（コンボ）中か。 */
  readonly isBodySequence: boolean;
  /** 顔パンの連続中か。 */
  readonly isFaceCombo: boolean;
  /** 腹を殴っている敵の位置（Unity 空間）。 */
  readonly bellyPuncherPosition?: THREE.Vector3 | null;
  /** 彼女が不安そうに見る敵がいるか。 */
  readonly hasDreadEnemy?: boolean;
  /** その敵の顔の位置（首の角度を取る点）。 */
  readonly dreadStartPoint?: THREE.Vector3 | null;
  /** その敵が拳を出す直前（視線を外す）か。 */
  readonly dreadBracing?: boolean;
}

/** 1 フレームに外から渡す文脈。 */
export interface HeldPunchContext {
  frameCount: number;
  /** 後ろ拘束（羽交い締め）で掴まれているか（引き渡し中を除く）。 */
  backHold: boolean;
  /** 掴みが外れている（未拘束か引き渡し中）か。 */
  released: boolean;
  /** 顔トドメ回避の崩れ中か。 */
  buckling: boolean;
}

export class HeldPunchState {
  /** 決めの抱え上げで腰を構えより何 m 持ち上げるか。足先も一緒に上げないと脚が伸びるだけで床から離れない。 */
  HoistHipRise = 0.095;
  /** 決めの抱え上げで足先の IK 目標を持ち上げる量（m）。腰より大きくすると膝が曲がって「ぶら下がっている」形になる。 */
  HoistFootRise = 0.125;

  // --- 腹パン ---
  private bellyRemaining = 0;
  private bellyTotal = 0;
  private bellyFatigue = 0;
  private bellyImpact = 1;
  private bellyCarry = 0;
  private bellyHoldSeconds = 0;
  private bellyFinalHit = false;

  // --- 顔パン ---
  private faceRemaining = 0;
  private faceTotal = 0;
  private faceStartFrame = -1;
  private faceStrength = 1;
  private faceFatigue = 0;
  private faceFinalHit = false;
  /** パンチの向き（彼女のローカル XZ）が渡されているか。 */
  hasFacePunchDirection = false;
  /** 拳が頭を押す向き（彼女のローカル）。x = 左右、z = 前後。 */
  facePunchLocalX = 0;
  facePunchLocalZ = 0;

  // --- グロッキー・投げ・抱え上げ ---
  private rearHoldGroggy = 0;
  private finisherHoistTarget = false;
  FinisherHoistWeight = 0;
  private throwLeadOn = false;
  private throwLead = 0;
  /** 顔パンのコンボ中に顔を上げておく度合い（0..1）。 */
  faceComboLift = 0;

  // --- 殴りに来る敵を見る ---
  private dreadLookWeight = 0;
  dreadYaw = 0;
  dreadPitch = 0;
  hasDreadAngles = false;
  private dreadTarget = false;
  HeldFaceCaptorBrace = 0;

  punchDirector: PunchDirectorView | null = null;
  /** 後ろ拘束のグロッキー判定が読む（Unity では Grapple を直接見ている）。 */
  isBackHold: () => boolean = () => false;

  // ------------------------------------------------------------ 開始
  /** 拘束中に顔面を殴られた反応。localDir は彼女のローカルの押す向き（XZ）。省略するとカメラ側へ背ける。 */
  playFacePunch(seconds: number, frameCount: number, localDir: THREE.Vector3 | null = null, strength = 1,
    fatigue = 0, finalHit = false, keepGroggy = false): void {
    if (seconds <= 0) return;
    if (!keepGroggy) {
      this.clearGroggy();
    } else {
      this.bellyFinalHit = false;
      this.faceFinalHit = false;
    }
    this.faceFinalHit = finalHit;
    this.faceFatigue = Mathf.clamp01(fatigue);
    this.faceTotal = seconds;
    this.faceRemaining = seconds;
    this.faceStartFrame = frameCount;
    this.faceStrength = Mathf.clamp(strength, 0.2, 1.5);

    if (localDir) {
      const x = localDir.x, z = localDir.z;
      const len2 = x * x + z * z;
      this.hasFacePunchDirection = len2 > 1e-4;
      if (this.hasFacePunchDirection) {
        const len = Math.sqrt(len2);
        this.facePunchLocalX = x / len;
        this.facePunchLocalZ = z / len;
      }
    } else {
      this.hasFacePunchDirection = false;
    }
  }

  /** 腹パンの被弾姿勢を再生する。拘束の上に重ねるので、呼んでも状態は Grabbed のまま。 */
  playBellyPunch(seconds: number, fatigue = 0, impact = 1, holdSeconds = 0, finalHit = false, keepGroggy = false): void {
    if (seconds <= 0) return;
    const carry = this.HeldBellyPunchFold;
    // 反動の途中から次を受けたときは、一度真っ直ぐへ戻さず折れた位置を継ぐ。
    if (!keepGroggy) {
      this.clearGroggy();
    } else {
      this.bellyFinalHit = false;
      this.faceFinalHit = false;
    }
    this.bellyCarry = carry;
    this.bellyFatigue = Mathf.clamp01(fatigue);
    this.bellyImpact = Mathf.clamp(impact, 0.5, 2);
    this.bellyHoldSeconds = Math.max(0, holdSeconds);
    this.bellyFinalHit = finalHit;
    this.bellyTotal = seconds;
    this.bellyRemaining = seconds;
  }

  /** 投げられ、腹を差し出す体勢へ移る。上体は折らず、腰を引いて腹を前へ出す。 */
  playThrowLead(): void {
    this.clearGroggy();
    this.throwLeadOn = true;
  }

  endThrowLead(): void { this.throwLeadOn = false; }

  clearGroggy(): void {
    this.bellyFinalHit = false;
    this.faceFinalHit = false;
    this.rearHoldGroggy = 0;
  }

  setFinisherHoist(active: boolean): void { this.finisherHoistTarget = active; }

  // ------------------------------------------------------------ 毎フレーム
  tick(dt: number, ctx: HeldPunchContext): void {
    this.bellyRemaining = Math.max(0, this.bellyRemaining - dt);
    if (ctx.frameCount !== this.faceStartFrame) this.faceRemaining = Math.max(0, this.faceRemaining - dt);

    if (!ctx.buckling && !ctx.backHold) {
      // 即 0 にすると腹の折れが 1 コマで消える。短く残して減算に任せる。
      if (ctx.released) this.bellyRemaining = Math.min(this.bellyRemaining, 0.10);
      this.clearGroggy();
      this.finisherHoistTarget = false;
      // 下げ側は MoveTowards（0.10 秒）に任せる。即 0 だと吊り上がりが飛ぶ。
      this.faceFatigue = Mathf.moveTowards(this.faceFatigue, 0, dt / 0.12);
    } else {
      this.rearHoldGroggy = Math.max(this.rearHoldGroggy, Math.max(this.HeldBellyDangle, this.HeldFaceDangle));
      // 抱え上げは 0.45 秒かけて上がりきる（0.24 秒だと、持ち上がる前にトドメが入っていた）。
      this.FinisherHoistWeight = Mathf.moveTowards(this.FinisherHoistWeight, this.finisherHoistTarget ? 1 : 0,
        dt / (this.finisherHoistTarget ? 0.45 : 0.10));
    }
  }

  /** 投げの崩れ。引き込まれる動きなので、パンチの折れ（0.07 秒）よりゆっくり入れる。 */
  tickThrowLead(dt: number, grappled: boolean): void {
    if (!grappled) this.throwLeadOn = false;
    this.throwLead = Mathf.moveTowards(this.throwLead, this.throwLeadOn ? 1 : 0, dt / (this.throwLeadOn ? 0.10 : 0.16));
  }

  /**
   * 殴りに来る敵を不安そうに見る重みを進める（UpdateDreadLook）。
   * headToTarget は、首の角度を取る敵の顔の方向（彼女のローカル）。最初に気づいた瞬間だけ使う。
   */
  tickDread(dt: number, backHold: boolean, captureLocal: (point: THREE.Vector3) => THREE.Vector3 | null): void {
    const pd = this.punchDirector;
    const active = !!pd && backHold;
    const hasTarget = active && !!pd!.hasDreadEnemy;
    const faceCombo = active && pd!.isFaceCombo;
    this.HeldFaceCaptorBrace = Mathf.moveTowards(this.HeldFaceCaptorBrace, faceCombo ? 1 : 0, Math.max(0, dt) / 0.14);

    if (hasTarget !== this.dreadTarget) {
      this.dreadTarget = hasTarget;
      this.hasDreadAngles = false;
    }
    if (hasTarget && !this.hasDreadAngles && pd!.dreadStartPoint) {
      const local = captureLocal(pd!.dreadStartPoint);
      if (local) {
        const flat = Math.hypot(local.x, local.z);
        if (flat >= 0.05) {
          this.dreadYaw = Mathf.clamp(Math.atan2(local.x, local.z) * (180 / Math.PI), -70, 70);
          // 敵の顔が高くても顎を大きく上げると不自然になる。上向きは控えめにする。
          this.dreadPitch = Mathf.clamp(-Math.atan2(local.y, flat) * (180 / Math.PI), -12, 25);
          this.hasDreadAngles = true;
        }
      }
    }
    const bracing = hasTarget && !!pd!.dreadBracing;
    const look = hasTarget && this.hasDreadAngles && !bracing;
    // 拳が出る前だけ視線を外す。被弾姿勢から戻るときは最初の角度へ戻す。
    const seconds = look ? 0.18 : bracing ? 0.085 : 0.35;
    this.dreadLookWeight = Mathf.moveTowards(this.dreadLookWeight, look ? 1 : 0, Math.max(0, dt) / seconds);
  }

  /** 顔パンのコンボ中は顔を上げたままにする（うつむくと前髪が落ちて表情が読めない）。 */
  tickFaceComboLift(dt: number): void {
    const target = this.punchDirector?.isFaceCombo && this.HeldComboDangle < 0.2 ? 1 : 0;
    this.faceComboLift = Mathf.moveTowards(this.faceComboLift, target, dt / 0.20);
  }

  // ------------------------------------------------------------ 読み取り
  get RearHoldGroggy(): number { return this.rearHoldGroggy; }
  get DreadLook(): number { return this.dreadLookWeight; }
  get IsHeldBellyPunch(): boolean { return this.bellyRemaining > 0; }
  get IsHeldFacePunch(): boolean { return this.faceRemaining > 0; }
  get IsHeldThrowLead(): boolean { return this.throwLeadOn || this.throwLead > 0.001; }
  get HeldThrowLead(): number { return this.throwLead; }
  get HeldFacePunchFatigue(): number { return this.faceFatigue; }
  get HeldBellyPunchFatigue(): number { return this.bellyFatigue; }
  /** 腹パンの重さ（1 = 標準）。壁の二体がかりで、序盤は浅く、締めは深く折る。 */
  get HeldBellyPunchImpact(): number { return this.bellyImpact; }
  get bellyElapsed(): number { return this.bellyTotal - this.bellyRemaining; }
  get bellyHold(): number { return this.bellyHoldSeconds; }
  get bellyCarryFold(): number { return this.bellyCarry; }
  get faceElapsed(): number { return this.faceTotal - this.faceRemaining; }

  /** いまの腹パンが当たってからの秒。当たった瞬間の揺れの位相に使う。反応が終わっていれば 0。 */
  get HeldBellyPunchAge(): number {
    return this.bellyTotal > 0 && this.bellyRemaining > 0 ? this.bellyTotal - this.bellyRemaining : 0;
  }

  /** 腹パンの反動の強さ（0..1）。素早く押し戻され、時間をかけて立て直す。 */
  get HeldBellyPunchFold(): number {
    if (this.bellyTotal <= 0 || this.bellyRemaining <= 0) return 0;
    const t = this.bellyTotal - this.bellyRemaining;
    // 締めの膝入れ（重さ 1.2 以上）は、膝がまだ腹にある間に素早く折れると膝へ食い込むので、膝が引くまでゆっくり折れる。
    const inSeconds = Mathf.lerp(0.055, 0.14, Mathf.inverseLerp(1.2, 1.7, this.bellyImpact));
    const startFold = Math.max(0.52, this.bellyCarry);
    const inT = Mathf.smoothStep(startFold, 1, t / inSeconds);
    const recoverAt = this.bellyHoldSeconds > 0
      ? this.bellyHoldSeconds
      : this.bellyTotal * Mathf.lerp(0.26, 0.72, this.bellyFatigue);
    const outT = 1 - Mathf.smoothStep(0, 1, Mathf.inverseLerp(recoverAt, this.bellyTotal, t));
    return Mathf.clamp01(inT * outT);
  }

  /** 拘束役が脇を引き上げ、体勢を引き起こして腹を前へ突き出させる度合い（腹パンのコンボ中だけ）。 */
  get HeldBellyCaptorLift(): number {
    if (this.bellyRemaining <= 0 || this.bellyFinalHit || this.rearHoldGroggy > 0.01
      || this.bellyTotal <= 0 || !this.punchDirector || !this.punchDirector.isBodySequence) return 0;
    const progress = 1 - this.bellyRemaining / this.bellyTotal;
    // 前半は「く」の字に折れ、後半で拘束役が体勢を引き起こして腹を前へ突き出させる。
    const pull = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.38, 0.68, progress));
    const release = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.92, 1, progress)) * 0.12;
    return pull * (1 - release);
  }

  get HeldBellyDangle(): number {
    if (!this.bellyFinalHit || this.bellyTotal <= 0 || !this.isBackHold()) return 0;
    const progress = 1 - this.bellyRemaining / this.bellyTotal;
    // 最終打の深い折れのあと、羽交い締めの腕の中で意識朦朧と脱力して項垂れる余韻を維持する。
    return Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.30, 0.58, progress));
  }

  get HeldFaceDangle(): number {
    if (!this.faceFinalHit || this.faceTotal <= 0 || !this.isBackHold()) return 0;
    const progress = 1 - this.faceRemaining / this.faceTotal;
    // 5 発目の反動と腕検査（0.55s）が終わった後半（0.42..0.76）で意識が飛んで項垂れる。
    return Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.42, 0.76, progress));
  }

  get HeldComboDangle(): number {
    return this.isBackHold() ? Math.max(this.rearHoldGroggy, Math.max(this.HeldBellyDangle, this.HeldFaceDangle)) : 0;
  }

  /** 拘束中に顔面を殴られたときの首の振れ（0..1）。約 0.03 秒で振り切る。 */
  get HeldFacePunchFlick(): number {
    if (this.faceTotal <= 0 || this.faceRemaining <= 0) return 0;
    const t = this.faceTotal - this.faceRemaining;
    const inT = Mathf.smoothStep(0.28, 1, t / 0.032);
    const outT = 1 - Mathf.smoothStep(0, 1, (t - 0.10) / 0.25);
    return Mathf.clamp01(inT * outT);
  }

  /** 顔面パンチの衝撃（0..1）。頭が一気に振れてから戻るまで。 */
  get HeldFacePunchImpulse(): number {
    if (this.faceTotal <= 0 || this.faceRemaining <= 0) return 0;
    const t = this.faceTotal - this.faceRemaining;
    // 接触の静止画にも小さな反応を出し、再開後に残りの振れへつなげる。
    const inT = Mathf.smoothStep(0.24, 1, t / 0.034);
    const outT = 1 - Mathf.smoothStep(0, 1, Mathf.clamp01((t - 0.13) / 0.26));
    return Mathf.clamp01(inT * outT) * this.faceStrength;
  }

  /** 顔面パンチを受けたあと、次の一発まで歯を食いしばって踏ん張る（0..1）。 */
  get HeldFacePunchBrace(): number {
    if (this.faceTotal <= 0 || this.faceRemaining <= 0) return 0;
    const t = this.faceTotal - this.faceRemaining;
    const up = Mathf.smoothStep(0, 1, Mathf.clamp01((t - 0.16) / 0.10));
    const downStart = Math.max(0.36, this.faceTotal - 0.25);
    const down = 1 - Mathf.smoothStep(0, 1, Mathf.clamp01((t - downStart) / 0.25));
    return Mathf.clamp01(up * down);
  }

  /** 検証用: 状態を空に戻す。 */
  reset(): void {
    this.bellyRemaining = this.bellyTotal = 0;
    this.faceRemaining = this.faceTotal = 0;
    this.clearGroggy();
    this.throwLeadOn = false;
    this.throwLead = 0;
  }
}
