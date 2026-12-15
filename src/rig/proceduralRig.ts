// ProceduralRig.cs（Unity: RyonaGame/Runtime/Rig）の移植。ボーンを「向き」で操作するための薄い層。
//
// 回転軸を決め打ちにするとモデルごとに破綻するので、「この骨を、この方向へ向ける」「この足を、この位置へ置く」という
// ベクトル指定だけでポーズを作れるようにしてある。軸（指を曲げる向き・肘の蝶番・脚を曲げる面）は、初期姿勢の形から求める。
//
// 数値は Unity 空間のまま計算する（UTransform が骨の読み書きで x を反転する。unity/transform.ts を参照）。
// Unity と違う点:
//   - 骨は three-vrm の正規化ボーン（初期姿勢が単位回転）から取る。Unity の生ボーンのローカル軸には依存しない作りなので差は出ない。
//   - 指の先（TipPosition）は、末節に子ボーンが無ければ末節の位置を使う。正規化ボーンには指先の端ボーンが無い。
//   - GameLog は log コールバックにした。
import * as THREE from 'three';
import {
  Mathf, add, angleAxis, angleBetween, cross, distance, dot, fromToRotation, lookRotation, normalized, projectOnPlane,
  qInv, qMul, reflect, rotate, signedAngle, slerp, sub, v3, Vec, mul, lerpV,
} from '../unity/math';
import { UTransform } from '../unity/transform';
import type { HumanBodyBones, HumanBoneSource } from './humanBones';

const bonesOf = (side: 'Left' | 'Right') => {
  const fingers = (['Index', 'Middle', 'Ring', 'Little'] as const).flatMap(f =>
    (['Proximal', 'Intermediate', 'Distal'] as const).map(j => `${side}${f}${j}` as HumanBodyBones));
  const thumb = (['Proximal', 'Intermediate', 'Distal'] as const).map(j => `${side}Thumb${j}` as HumanBodyBones);
  return { fingers, thumb };
};
const LEFT = bonesOf('Left');
const RIGHT = bonesOf('Right');

/** 指を曲げる角度（MCP / PIP / DIP）。浅いと指先が掌に届かず「C の字＝猫の手」になる。拳は MCP 90 度・PIP 100 度が目安。 */
export const CurlDegrees = [95, 105, 65];
/** 親指を人差し指の中節へ向ける強さ。0 = 曲げだけ（突き出る）/ 1 = 完全に狙い付け。 */
export const ThumbAim = 1;
/**
 * 握りが浅いとき（0.3〜0.6 の脱力した手）でも、親指を人差し指へ寄せる最低の割合。
 * 寄せを握りの量に比例させるだけだと、0.55 で半分しか寄らず、T ポーズ由来の外へ開いた親指が残って
 * 「親指だけ反っている」ように見えた（歩きの手、2026-11-26）。開いた手（0）と握り拳（1）は変えない。
 */
export const ThumbRelaxedAim = 0.8;
/**
 * 脱力した手の指の曲げの差（人差し指・中指・薬指・小指）。自然に下ろした手は小指側ほど丸まる。
 * 中間の握りでだけ効かせ、握り拳（1）と開いた手（0）では差を付けない。
 */
export const FingerCascade = [-0.25, 0, 0.15, 0.30];

export class ProceduralRig {
  /** 浅い握りで、親指の狙いを人差し指から親指側へずらす距離（m）。親指が人差し指の上に乗らないように。 */
  static ThumbRelaxedSide = 0.016;

  Hips: UTransform | null = null;
  Spine: UTransform | null = null;
  Chest: UTransform | null = null;
  Neck: UTransform | null = null;
  Head: UTransform | null = null;
  LUpperArm: UTransform | null = null;
  LLowerArm: UTransform | null = null;
  LHand: UTransform | null = null;
  RUpperArm: UTransform | null = null;
  RLowerArm: UTransform | null = null;
  RHand: UTransform | null = null;
  LUpperLeg: UTransform | null = null;
  LLowerLeg: UTransform | null = null;
  LFoot: UTransform | null = null;
  RUpperLeg: UTransform | null = null;
  RLowerLeg: UTransform | null = null;
  RFoot: UTransform | null = null;
  /** 足の指の付け根（かかとを上げるときの支点）。 */
  LToe: UTransform | null = null;
  RToe: UTransform | null = null;

  Ready = false;
  /** 足の初期位置（キャラクターのローカル座標）。 */
  RestFootL = v3();
  RestFootR = v3();
  /** 足の指の付け根の初期位置。前へ崩れるときの「爪先を支点にした転がり」に使う。 */
  RestToeL = v3();
  RestToeR = v3();
  RestHips = v3();
  /** 初期姿勢（T ポーズ）の肩の位置（root のローカル）。腕の「外へ」の向きを、体のねじれに左右されずに決めるのに使う。 */
  RestLUpperArm = v3();
  RestRUpperArm = v3();

  /** 指を握る向きの保険値。通常は capture 時に形態から求めた軸を使う。 */
  LeftFingerAxis = v3(0, 0, 1);
  RightFingerAxis = v3(0, 0, -1);

  log: ((message: string) => void) | null = null;

  private legLength = 0;
  private restHipHeight = 0;
  private readonly rest = new Map<UTransform, { pos: THREE.Vector3; rot: THREE.Quaternion }>();
  /** 初期姿勢（T ポーズ）の向きを root から見た回転で持つ（関節の可動域チェックが、モデル固有のボーン軸に依存せず測るために使う）。 */
  private readonly restRelativeToRoot = new Map<UTransform, THREE.Quaternion>();
  private readonly snapshot = new Map<UTransform, THREE.Quaternion>();
  private snapshotHips = v3();
  /** applyPose の末尾で控えた直近の実際の姿勢。描画側がボーンをリセットしても、遷移ブレンドの起点はこれを使う。 */
  private readonly lastApplied = new Map<UTransform, THREE.Quaternion>();
  private lastAppliedHips = v3();

  private readonly fingerRest = new Map<UTransform, THREE.Quaternion>();
  private readonly fingerAxis = new Map<UTransform, THREE.Vector3>();
  private readonly fingerAdductAxis = new Map<UTransform, THREE.Vector3>();
  /** 脚を曲げる軸（体の右）を、各ボーンの初期姿勢のローカルへ落としたもの。 */
  private readonly flexAxis = new Map<UTransform, THREE.Vector3>();
  private palmLocalL = v3();
  private palmLocalR = v3();
  private elbowHingeLocalL = v3();
  private elbowHingeLocalR = v3();
  private leftWristBasis = new THREE.Quaternion();
  private rightWristBasis = new THREE.Quaternion();
  private hasWristBasis = false;

  /**
   * @param root キャラクターの根（Unity の ProceduralRig が付いている Transform）。向き・上・右の基準。
   * @param bones ボーンの取得元（Unity の Animator.GetBoneTransform）。
   */
  constructor(readonly root: UTransform, private readonly bones: HumanBoneSource) {
    this.capture();
  }

  get legLengthValue(): number { return this.legLength; }
  get restHipHeightValue(): number { return this.restHipHeight; }

  private bone(id: HumanBodyBones): UTransform | null { return this.bones.get(id); }

  /**
   * 指の関節（第 1〜3）のうち、いちばん低い骨。手首だけを見る床の判定では、指先が床へ潜るのを見逃す
   * （実 VRM の仰向けで、手首は 0.03m なのに小指の先が −0.057m だった）。
   * 指先だけでなく付け根まで見るのは、手首を返して指先を上げると、着地の瞬間に付け根が床へ潜るため。
   */
  lowestFingerBone(left: boolean): UTransform | null {
    let best: UTransform | null = null;
    for (const id of (left ? LEFT : RIGHT).fingers) {
      const b = this.bone(id);
      if (b && (!best || b.position.y < best.position.y)) best = b;
    }
    return best;
  }

  capture(): void {
    this.Hips = this.bone('Hips'); this.Spine = this.bone('Spine'); this.Chest = this.bone('Chest');
    this.Neck = this.bone('Neck'); this.Head = this.bone('Head');
    this.LUpperArm = this.bone('LeftUpperArm'); this.LLowerArm = this.bone('LeftLowerArm'); this.LHand = this.bone('LeftHand');
    this.RUpperArm = this.bone('RightUpperArm'); this.RLowerArm = this.bone('RightLowerArm'); this.RHand = this.bone('RightHand');
    this.LUpperLeg = this.bone('LeftUpperLeg'); this.LLowerLeg = this.bone('LeftLowerLeg'); this.LFoot = this.bone('LeftFoot');
    this.RUpperLeg = this.bone('RightUpperLeg'); this.RLowerLeg = this.bone('RightLowerLeg'); this.RFoot = this.bone('RightFoot');
    this.LToe = this.bone('LeftToes'); this.RToe = this.bone('RightToes');

    // ここから下で使う骨を局所に取り、null チェックを 1 回だけにする（`!` を書かない）。
    const hips = this.Hips, lUpper = this.LUpperLeg, lLower = this.LLowerLeg, lFoot = this.LFoot;
    const rLower = this.RLowerLeg, rFoot = this.RFoot;
    this.Ready = !!(hips && lUpper && lLower && lFoot && this.RUpperLeg && rLower && rFoot);
    if (!this.Ready || !hips || !lUpper || !lLower || !lFoot || !rLower || !rFoot) {
      this.log?.('[Ryona] ヒューマノイドボーンが見つかりません。');
      return;
    }

    this.rest.clear();
    this.restRelativeToRoot.clear();
    for (const t of this.all()) {
      this.rest.set(t, { pos: t.localPosition, rot: t.localRotation });
      this.restRelativeToRoot.set(t, this.relativeRotationToRoot(t));
    }

    this.restHipHeight = hips.position.y - this.root.position.y;
    this.legLength = distance(lUpper.position, lLower.position) + distance(lLower.position, lFoot.position);

    this.RestFootL = this.root.inverseTransformPoint(lFoot.position);
    this.RestFootR = this.root.inverseTransformPoint(rFoot.position);
    if (this.LToe) this.RestToeL = this.root.inverseTransformPoint(this.LToe.position);
    if (this.RToe) this.RestToeR = this.root.inverseTransformPoint(this.RToe.position);
    this.RestHips = this.root.inverseTransformPoint(hips.position);
    if (this.LUpperArm) this.RestLUpperArm = this.root.inverseTransformPoint(this.LUpperArm.position);
    if (this.RUpperArm) this.RestRUpperArm = this.root.inverseTransformPoint(this.RUpperArm.position);

    this.captureFingers();
    const l = this.tryCaptureWristBasis(true);
    const r = this.tryCaptureWristBasis(false);
    this.hasWristBasis = !!l && !!r;
    if (l) this.leftWristBasis = l;
    if (r) this.rightWristBasis = r;
    this.captureFlexAxes();
    this.captureElbowHinges();
  }

  /** 肘の蝶番軸を上腕のローカル座標で求める。肘は前腕が体の前へ曲がるのが正常なので、軸 = 上腕の向き × キャラクターの前。 */
  private captureElbowHinges(): void {
    this.elbowHingeLocalL = v3();
    this.elbowHingeLocalR = v3();
    if (!this.LUpperArm || !this.LLowerArm || !this.RUpperArm || !this.RLowerArm) return;

    const armL = normalized(sub(this.LLowerArm.position, this.LUpperArm.position));
    const armR = normalized(sub(this.RLowerArm.position, this.RUpperArm.position));
    const forward = this.root.forward;
    const hingeL = hingeAxis(armL, forward);
    const hingeR = hingeAxis(armR, forward);
    if (hingeL.lengthSq() > 1e-6) this.elbowHingeLocalL = rotate(qInv(this.LUpperArm.rotation), hingeL.normalize());
    if (hingeR.lengthSq() > 1e-6) this.elbowHingeLocalR = rotate(qInv(this.RUpperArm.rotation), hingeR.normalize());
    const f = (v: THREE.Vector3) => `(${v.x.toFixed(2)},${v.y.toFixed(2)},${v.z.toFixed(2)})`;
    this.log?.(`[Rig] elbow hinge L=${f(this.elbowHingeLocalL)} R=${f(this.elbowHingeLocalR)}`);
  }

  private all(): UTransform[] {
    return [this.Hips, this.Spine, this.Chest, this.Neck, this.Head,
      this.LUpperArm, this.LLowerArm, this.LHand, this.RUpperArm, this.RLowerArm, this.RHand,
      this.LUpperLeg, this.LLowerLeg, this.LFoot, this.RUpperLeg, this.RLowerLeg, this.RFoot]
      .filter((t): t is UTransform => t != null);
  }

  /** 全ボーンを初期姿勢（T ポーズ）に戻す。 */
  resetPose(): void {
    for (const [t, r] of this.rest) { t.localPosition = r.pos.clone(); t.localRotation = r.rot.clone(); }
  }

  /** 初期姿勢でのボーンの向きを、root から見た回転で返す。初期姿勢を控えていないボーン（指など）では null。 */
  tryGetRestRotation(bone: UTransform | null): THREE.Quaternion | null {
    return bone ? this.restRelativeToRoot.get(bone)?.clone() ?? null : null;
  }

  private relativeRotationToRoot(bone: UTransform): THREE.Quaternion {
    let rotation = new THREE.Quaternion();
    for (let t: UTransform | null = bone; t != null && t !== this.root; t = t.parent) rotation = qMul(t.localRotation, rotation);
    return rotation;
  }

  /** いま当たっている姿勢を控える。状態が切り替わった瞬間に呼ぶと、切り替え前の姿勢から新しい姿勢へ寄せられる（カクつき防止）。 */
  snapshotPose(): void {
    this.snapshot.clear();
    const fromLast = this.lastApplied.size > 0;
    for (const b of this.all()) this.snapshot.set(b, fromLast ? this.lastApplied.get(b) ?? b.localRotation : b.localRotation);
    if (this.Hips) this.snapshotHips = fromLast ? this.lastAppliedHips : this.Hips.position;
  }


  /** 1 フレーム分の姿勢が決まったあとに呼び、次回の遷移ブレンドの起点を控える。 */
  storeAppliedPose(): void {
    this.lastApplied.clear();
    for (const b of this.all()) this.lastApplied.set(b, b.localRotation.clone());
    if (this.Hips) this.lastAppliedHips = this.Hips.position.clone();
  }

  /**
   * 控えた姿勢から、いまの姿勢へ寄せる。t = 0 で控えた姿勢、t = 1 で今の姿勢。
   * blendHips=false のときは腰の位置を寄せない（ダウンは 1 コマ目から腰が落ちるため）。
   * skipHipsRotation=true のときは腰の向きも寄せない（IK で床に置いた足を、後からの回転で動かさないため）。
   */
  blendFromSnapshot(t: number, blendHips = true, skipHipsRotation = false): void {
    if (this.snapshot.size === 0) return;
    t = Mathf.clamp01(t);
    for (const [b, q] of this.snapshot) {
      if (skipHipsRotation && b === this.Hips) continue;
      b.localRotation = slerp(q, b.localRotation, t);
    }
    if (blendHips && this.Hips) this.Hips.position = lerpV(this.snapshotHips, this.Hips.position, t);
  }

  // ---------------------------------------------------------------- 向き・IK
  /** 骨を、tip の方向が worldDirection を向くように回す。 */
  static aim(bone: UTransform | null, tip: UTransform | null, worldDirection: THREE.Vector3): void {
    if (!bone || !tip) return;
    const current = sub(tip.position, bone.position);
    if (current.lengthSq() < 1e-8 || worldDirection.lengthSq() < 1e-8) return;
    const delta = fromToRotation(current.normalize(), normalized(worldDirection));
    bone.rotation = qMul(delta, bone.rotation);
  }

  /** 2 ボーン IK。upper → mid → end を曲げて、end を target に置く。pole は関節が曲がる方向の目印。 */
  static solveTwoBone(upper: UTransform | null, mid: UTransform | null, end: UTransform | null,
    target: THREE.Vector3, pole: THREE.Vector3, fallbackNormal: THREE.Vector3 = v3()): void {
    if (!upper || !mid || !end) return;

    const root = upper.position;
    const l1 = distance(root, mid.position);
    const l2 = distance(mid.position, end.position);
    if (l1 < 1e-5 || l2 < 1e-5) return;

    const toTarget = sub(target, root);
    const rawDistance = toTarget.length();
    if (rawDistance < 1e-5) return;

    // 伸びきり／畳みきりに近づくと、膝（肘）の曲がる面が決まらなくなり、1 フレームで膝の向きが飛ぶ。
    // 端を 2cm 余らせて、脚が完全な直線に入らないようにする。
    const reachMargin = 0.02;
    const dist = Mathf.clamp(rawDistance, Math.abs(l1 - l2) + reachMargin, l1 + l2 - reachMargin);
    const direction = toTarget.divideScalar(rawDistance);

    const cosAngle = (l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * dist);
    const angle = Math.acos(Mathf.clamp(cosAngle, -1, 1));

    // 曲がる面。極と的の向きがほぼ同じ（足が真横・真前にある）ときは外積がほぼ 0 になり、向きがノイズになる。
    // そのときは足の曲がる面（体の右）へ落とす。
    const poleDirection = sub(pole, root);
    let normal = cross(direction, poleDirection);
    const fallback = normal.lengthSq() < 1e-4 * direction.lengthSq() * Math.max(poleDirection.lengthSq(), 1e-8);
    if (fallback) {
      normal = fallbackNormal.clone();
      if (normal.lengthSq() < 1e-6) normal = cross(direction, Vec.up());
      if (normal.lengthSq() < 1e-6) normal = cross(direction, Vec.right());
    }
    normal.normalize();

    let upperDirection = rotate(angleAxis(angle * (180 / Math.PI), normal), direction);

    // 極が退化して代わりの軸を使ったときは、膝が極と反対側（体の後ろ）へ折れることがある。極の側へ曲がる向きを選び直す。
    if (fallback && dot(upperDirection, poleDirection) < 0) {
      normal = normal.negate();
      upperDirection = rotate(angleAxis(angle * (180 / Math.PI), normal), direction);
    }

    ProceduralRig.aim(upper, mid, upperDirection); // 上段を膝の位置へ
    ProceduralRig.aim(mid, end, sub(target, mid.position)); // 下段を的へ
  }

  solveLeg(left: boolean, worldTarget: THREE.Vector3, worldPole: THREE.Vector3): boolean {
    const upper = left ? this.LUpperLeg : this.RUpperLeg;
    const lower = left ? this.LLowerLeg : this.RLowerLeg;
    const foot = left ? this.LFoot : this.RFoot;
    if (!upper || !lower || !foot) return false;
    ProceduralRig.solveTwoBone(upper, lower, foot, worldTarget, worldPole, this.root.right);
    return true;
  }

  /**
   * かかとを上げる。つま先（ボール）を床に固定したまま、足首を回して持ち上げる。
   * 足首を中心に回すとつま先が後ろへ滑るので、滑った分だけ足首の狙いを戻して解き直す。脚の IK を解いたあとに呼ぶこと。
   */
  raiseHeel(left: boolean, degrees: number, worldPole: THREE.Vector3): void {
    const foot = left ? this.LFoot : this.RFoot;
    const toe = left ? this.LToe : this.RToe;
    if (!foot || !toe || Math.abs(degrees) < 0.01) return;

    // 足首の角度は毎回この 1 回ぶんだけにする（足すと周回ごとに角度が増える）。
    const baseRotation = foot.rotation;
    for (let i = 0; i < 3; i++) {
      const toeBefore = toe.position;
      foot.rotation = qMul(angleAxis(degrees, this.root.right), baseRotation);

      // つま先が動いた分だけ足首を戻す（下へは潜らせない）
      const delta = sub(toeBefore, toe.position);
      delta.y = Math.max(0, delta.y);
      if (delta.lengthSq() < 1e-6) return;

      const target = add(this.root.inverseTransformPoint(foot.position), this.root.inverseTransformVector(delta));
      this.solveLeg(left, this.root.transformPoint(target), worldPole);
    }
    // 最後にもう一度、決めた角度に合わせる（解き直しで向きが戻るため）
    foot.rotation = qMul(angleAxis(degrees, this.root.right), baseRotation);
  }

  /** 足首を「つま先が下がる」向きへ回す（かかとが上がる）。脚の IK を解いたあとに呼ぶこと。 */
  pitchFoot(left: boolean, degrees: number): void {
    const foot = left ? this.LFoot : this.RFoot;
    if (!foot || Math.abs(degrees) < 0.01) return;
    // 体の右軸（足の横軸）まわり。正でつま先が下がる。
    foot.rotation = qMul(angleAxis(degrees, this.root.right), foot.rotation);
  }

  /** 足首をワールド座標で「つま先が下がる」向きへ回す。伏せなど体が寝ている姿勢用（pitchFoot は体の右軸なので寝ると軸がずれる）。 */
  pitchFootWorld(left: boolean, degrees: number): void {
    const foot = left ? this.LFoot : this.RFoot;
    const shin = left ? this.LLowerLeg : this.RLowerLeg;
    if (!foot || !shin || Math.abs(degrees) < 0.01) return;
    // 脛の向きに垂直な水平軸まわりに回す（正でつま先が床側へ）。
    // UTransform の position/rotation はワールド空間として扱う（pitchFoot と同じ約束）。
    const toe = left ? this.LToe : this.RToe;
    if (!toe) return;
    // つま先の向きを脛の水平方向へ最短弧で寄せる（足の甲が床を向く）。
    // 回転軸の符号問題を避けるため角度指定ではなく向きのブレンドにする（degrees/90 を合成比とする）。
    const shinDir = sub(foot.position, shin.position);
    shinDir.y = 0;
    if (shinDir.lengthSq() < 1e-6) return;
    shinDir.normalize();
    const curDir = sub(toe.position, foot.position);
    if (curDir.lengthSq() < 1e-6) return;
    curDir.normalize();
    const rot = new THREE.Quaternion().setFromUnitVectors(curDir, shinDir);
    const t = Mathf.clamp(degrees / 90, 0, 1);
    const ident = new THREE.Quaternion();
    rot.slerp(ident, 1 - t).normalize();
    foot.rotation = qMul(rot, foot.rotation);
  }

  setArm(left: boolean, upperDirection: THREE.Vector3, forearmDirection: THREE.Vector3, handRollDegrees = 0): void {
    const upper = left ? this.LUpperArm : this.RUpperArm;
    const lower = left ? this.LLowerArm : this.RLowerArm;
    const hand = left ? this.LHand : this.RHand;

    // ひじの曲げを可動域（145°）に収める。腕は向きで指定するので、上腕と前腕のなす角がそのまま曲げ角になる。
    // 実測 mount / mountprone で 155〜160° まで畳まれていた（可動域 145°）。10〜15° 戻すだけで画は変わらない。
    // ここ（setArm）は彼女の腕を動かす唯一の出口なので、ポーズ側・拘束ポーズ側のどちらから来ても効く。
    const direction = this.clampShoulderRom(upperDirection, left);
    const fore = ProceduralRig.clampElbowFlexion(direction, forearmDirection);
    ProceduralRig.aim(upper, lower, direction);
    this.alignElbowHinge(upper, direction, fore, left);
    ProceduralRig.aim(lower, hand, fore);

    // 手のひらの向き（前腕の軸まわりのひねり）。Aim は最小回転なので、手のひらが上を向いたままになる。
    if (Math.abs(handRollDegrees) > 0.01 && hand && lower) {
      const axis = sub(hand.position, lower.position);
      if (axis.lengthSq() > 1e-8) hand.rotation = qMul(angleAxis(handRollDegrees, axis.normalize()), hand.rotation);
    }
  }

  /**
   * 上腕の向きが肩の可動域（前後 -70〜180°、開き -45〜180°）を超えないように丸める。
   * 拘束・ダウンのポーズで、腕が体を越えて反対側へ回り込む（実測 haulprone -63°、ankle 196°）のを防ぐ。
   * 可動域の測り方は jointProbe.measureShoulder と同じ（体の右・上・前の成分から角度を出す）。
   */
  private clampShoulderRom(direction: THREE.Vector3, left: boolean): THREE.Vector3 {
    const chest = this.Chest;
    const rest = chest ? this.restRelativeToRoot.get(chest) : null;
    if (!chest || !rest) return direction;
    const toLocal = qInv(rest);
    const r = chest.rotation;
    const axis = (v: THREE.Vector3) => v.clone().applyQuaternion(toLocal).applyQuaternion(r).normalize();
    const up = axis(Vec.up()), right = axis(Vec.right()), forward = axis(Vec.forward());
    const d = direction.clone().normalize();
    const local = new THREE.Vector3(d.dot(right), d.dot(up), d.dot(forward));
    const sagittal = Math.hypot(local.y, local.z);

    let abduction = Math.asin(Mathf.clamp(local.x, -1, 1)) * 180 / Math.PI;
    if (left) abduction = -abduction;
    const abductionClamped = Mathf.clamp(abduction, -45, 180);
    // 真横に近い腕は前後が定まらない（jointProbe と同じ）。開きだけ丸め、残りの成分は元の向きを保つ。
    if (sagittal < 0.5) {
      if (Math.abs(abductionClamped - abduction) < 0.01) return d;
      const x = left ? -Math.sin(abductionClamped * Math.PI / 180) : Math.sin(abductionClamped * Math.PI / 180);
      const restScale = Math.sqrt(Math.max(0, 1 - x * x)) / Math.max(sagittal, 1e-6);
      return right.clone().multiplyScalar(x)
        .addScaledVector(up, local.y * restScale)
        .addScaledVector(forward, local.z * restScale).normalize();
    }

    let flexion = Math.atan2(local.z, -local.y) * 180 / Math.PI;
    if (flexion < -110) flexion += 360;
    const flexionClamped = Mathf.clamp(flexion, -70, 180);
    if (Math.abs(flexionClamped - flexion) < 0.01 && Math.abs(abductionClamped - abduction) < 0.01) return d;

    const x = left ? -Math.sin(abductionClamped * Math.PI / 180) : Math.sin(abductionClamped * Math.PI / 180);
    const s = Math.sqrt(Math.max(0, 1 - x * x));
    const y = -s * Math.cos(flexionClamped * Math.PI / 180);
    const z = s * Math.sin(flexionClamped * Math.PI / 180);
    return right.clone().multiplyScalar(x).addScaledVector(up, y).addScaledVector(forward, z).normalize();
  }

  /**
   * 上腕を自分の軸まわりにひねり、肘が「前腕の曲がる面」へ来るようにする。
   * Aim は最小回転なので上腕のひねりが不定になり、肘が逆側へ折れる姿勢が出る。骨の位置は変えずに、ひねりだけを合わせる。
   */
  /** 上腕と前腕のなす角を可動域（145°）までに丸めた前腕の向きを返す。 */
  private static clampElbowFlexion(upperDirection: THREE.Vector3, forearmDirection: THREE.Vector3): THREE.Vector3 {
    const limit = 143;
    const up = upperDirection.clone().normalize();
    const fore = forearmDirection.clone().normalize();
    const angle = Math.acos(Math.min(1, Math.max(-1, up.dot(fore)))) * 180 / Math.PI;
    if (angle <= limit) return fore;
    const axis = new THREE.Vector3().crossVectors(up, fore);
    if (axis.lengthSq() < 1e-8) return fore;
    axis.normalize();
    return up.clone().applyAxisAngle(axis, (limit * Math.PI) / 180).normalize();
  }

  private alignElbowHinge(upper: UTransform | null, upperDirection: THREE.Vector3, forearmDirection: THREE.Vector3, left: boolean): void {
    const hingeLocal = left ? this.elbowHingeLocalL : this.elbowHingeLocalR;
    if (!upper || hingeLocal.lengthSq() === 0) return;

    const up = normalized(upperDirection);
    const fore = normalized(forearmDirection);
    const want = cross(up, fore);
    if (want.lengthSq() < 1e-4) return; // ほぼ真っ直ぐだと曲がる面が決まらないので、そのままにする
    want.normalize();

    const now = projectOnPlane(rotate(upper.rotation, hingeLocal), up);
    const target = projectOnPlane(want, up);
    if (now.lengthSq() < 1e-6 || target.lengthSq() < 1e-6) return;

    const angle = signedAngle(now, target, up);
    upper.rotation = qMul(angleAxis(angle, up), upper.rotation);
  }

  // ---------------------------------------------------------------- 指・手のひら
  /** 指を握らせる。曲げる軸はモデルの形から求めた値を使う。amount 0 = 開いた手、1 = 握り拳。 */
  curlFingers(left: boolean, amount: number): void {
    amount = Mathf.clamp01(amount);
    const set = left ? LEFT : RIGHT;
    // 指は 3 関節ずつ並ぶ（i / 3 が人差し指〜小指）。中間の握りでだけ小指側ほど深く曲げる。
    const relaxed = 4 * amount * (1 - amount);
    set.fingers.forEach((b, i) => this.curlOneComputed(b,
      CurlDegrees[i % 3] * amount * (1 + FingerCascade[Math.floor(i / 3)]! * relaxed), left));
    // 親指は向きが違うので控えめに。ただし緩すぎると拳から親指だけ突き出て「猫の手」に見えるので、指の根元と同じくらいまで曲げる。
    for (const b of set.thumb) this.curlOneComputed(b, 65 * amount, left);
    this.adductThumb(left, amount);
    this.adductFingers(left, amount);
  }

  /** 指を握らせる（曲げる軸を指定）。VRM の指ボーンの曲がる軸はモデル依存なので axis で指定する。 */
  curlFingersAxis(left: boolean, amount: number, axis: THREE.Vector3): void {
    amount = Mathf.clamp01(amount);
    const set = left ? LEFT : RIGHT;
    set.fingers.forEach((b, i) => this.curlOne(b, CurlDegrees[i % 3] * amount, axis));
    for (const b of set.thumb) this.curlOne(b, 52 * amount, axis);
    this.adductThumb(left, amount);
  }

  private curlOneComputed(bone: HumanBodyBones, degrees: number, left: boolean): void {
    const t = this.bone(bone);
    if (!t || !this.fingerRest.has(t)) return;
    // capture で形態から求めた軸。取れなかったときだけ固定値へ落とす。
    const axis = this.fingerAxis.get(t) ?? (left ? this.LeftFingerAxis : this.RightFingerAxis);
    this.curlOne(bone, degrees, axis);
  }

  private curlOne(bone: HumanBodyBones, degrees: number, axis: THREE.Vector3): void {
    const t = this.bone(bone);
    const rest = t ? this.fingerRest.get(t) : undefined;
    if (!t || !rest) return;
    // 毎フレーム加算すると閉じ続けるので、初期姿勢から絶対値で作る
    t.localRotation = qMul(rest, angleAxis(degrees, axis));
  }

  /** 親指を人差し指の中節へ向ける（拳の前に親指を載せる）。狙い点へ向けてから Slerp で混ぜる。 */
  private adductThumb(left: boolean, amount: number): void {
    if (amount <= 0.05) return;
    // 浅い握りでも親指は人差し指の脇へ寄せる（ThumbRelaxedAim）。開いた手から 0.3 までで寄せ始める。
    const aim = Mathf.lerp(ThumbRelaxedAim, 1, amount) * Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.05, 0.3, amount));
    const thumb = (left ? LEFT : RIGHT).thumb;
    const prox = this.bone(thumb[0]);
    const dist = this.bone(thumb[2]);
    const indexMid = this.bone(left ? 'LeftIndexIntermediate' : 'RightIndexIntermediate');
    if (!prox || !dist || !indexMid || !prox.parent) return;

    const palm = this.palmNormalWorld(left);
    // 握り拳は親指を人差し指の中節の上へ載せる。浅い握りで同じ点を狙うと、親指が人差し指に重なって見えた
    // （歩きの手、2026-11-26）。浅いほど人差し指の脇（親指の付け根の側）へずらし、指の上に乗せない。
    let target = add(indexMid.position, mul(palm, 0.006));
    const indexProx = this.bone(left ? 'LeftIndexProximal' : 'RightIndexProximal');
    if (indexProx) {
      const along = normalized(sub(indexMid.position, indexProx.position));
      const toThumb = projectOnPlane(sub(prox.position, indexProx.position), along);
      if (toThumb.lengthSq() > 1e-8) {
        const side = Mathf.lerp(ProceduralRig.ThumbRelaxedSide, 0, Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.55, 0.9, amount)));
        target = add(target, mul(normalized(toThumb), side));
      }
    }
    const cur = sub(dist.position, prox.position);
    const want = sub(target, prox.position);
    if (cur.lengthSq() < 1e-8 || want.lengthSq() < 1e-8) return;

    const delta = fromToRotation(cur.normalize(), want.normalize());
    const aimedWorld = qMul(delta, prox.rotation);
    const aimedLocal = qMul(qInv(prox.parent.rotation), aimedWorld);
    prox.localRotation = slerp(prox.localRotation, aimedLocal, Mathf.clamp01(ThumbAim * aim));
  }

  /** 指を中指へ寄せる（開きを閉じる）。曲げるだけだと指の間が開いたままで「かぎ爪」に見える。 */
  private adductFingers(left: boolean, amount: number): void {
    if (amount <= 0.1 || this.fingerAdductAxis.size === 0) return;
    const fingers = (left ? LEFT : RIGHT).fingers;
    // 小指ほど強く寄せる（開きが大きい）
    for (const [start, degrees] of ADDUCT_TARGETS) {
      const prox = this.bone(fingers[start]);
      const axis = prox ? this.fingerAdductAxis.get(prox) : undefined;
      const rest = prox ? this.fingerRest.get(prox) : undefined;
      if (!prox || !axis || !rest) continue;
      // 寄せる向きはリスト姿勢で決めた固定軸。曲げた後の形から毎回決めると、符号が反転して指が外へ跳ねる。
      const delta = qMul(rest, angleAxis(degrees * amount, axis), qInv(rest));
      prox.localRotation = qMul(delta, prox.localRotation);
    }
  }

  /** 掌の法線（ワールド）。掌が向いている側を指す。左右で同じ意味になるよう符号を揃えてある。 */
  palmNormalWorld(left: boolean): THREE.Vector3 {
    const hand = left ? this.LHand : this.RHand;
    const local = left ? this.palmLocalL : this.palmLocalR;
    if (!hand || local.lengthSq() === 0) return v3();
    return hand.transformDirection(local);
  }

  /** 掌を面（normal）へ向け、指の向き（fingers）を整える。 */
  alignPalm(left: boolean, normal: THREE.Vector3, fingers: THREE.Vector3): void {
    const hand = left ? this.LHand : this.RHand;
    const knuckle = this.bone(left ? 'LeftMiddleProximal' : 'RightMiddleProximal');
    const palm = this.palmNormalWorld(left);
    if (!hand || !knuckle || palm.lengthSq() < 1e-6) return;

    const fingerDirection = sub(knuckle.position, hand.position);
    if (fingerDirection.lengthSq() < 1e-6) return;

    // 先に掌を面へ向け、面の法線まわりで指の向きだけを整える。
    const faceSurface = fromToRotation(palm, normal);
    const alongSurface = projectOnPlane(rotate(faceSurface, fingerDirection), normal);
    const twist = signedAngle(alongSurface, fingers, normal);
    hand.rotation = qMul(angleAxis(twist, normal), faceSurface, hand.rotation);
  }

  private tryCaptureWristBasis(left: boolean): THREE.Quaternion | null {
    const hand = left ? this.LHand : this.RHand;
    if (!hand) return null;
    const knuckle = this.bone(left ? 'LeftMiddleProximal' : 'RightMiddleProximal');
    const thumb = this.bone(left ? 'LeftThumbProximal' : 'RightThumbProximal');
    if (!knuckle || !thumb || !knuckle.isChildOf(hand) || !thumb.isChildOf(hand)) return null;

    const fingers = sub(knuckle.position, hand.position);
    let palm = cross(fingers, sub(thumb.position, hand.position)).normalize();
    if (palm.lengthSq() === 0) return null;
    if (dot(palm, this.root.up) > 0) palm = palm.negate();
    return lookRotation(hand.inverseTransformDirection(fingers), hand.inverseTransformDirection(palm));
  }

  /** 右手首の向きを、法線 normal の面で反射して左手首へ写す。 */
  reflectRightWristToLeft(normal: THREE.Vector3, weight: number): void {
    if (!this.hasWristBasis || !this.LHand || !this.RHand) return;
    const right = qMul(this.RHand.rotation, this.rightWristBasis);
    const reflected = lookRotation(reflect(rotate(right, Vec.forward()), normal), reflect(rotate(right, Vec.up()), normal));
    this.LHand.rotation = slerp(this.LHand.rotation, qMul(reflected, qInv(this.leftWristBasis)), weight);
  }

  private captureFingers(): void {
    this.fingerRest.clear();
    this.fingerAxis.clear();
    this.fingerAdductAxis.clear();
    this.palmLocalL = v3();
    this.palmLocalR = v3();
    for (const set of [LEFT.fingers, RIGHT.fingers, LEFT.thumb, RIGHT.thumb]) {
      for (const id of set) {
        const t = this.bone(id);
        if (t) this.fingerRest.set(t, t.localRotation);
      }
    }
    this.captureFingerAxis(true);
    this.captureFingerAxis(false);
  }

  /**
   * 指を曲げる軸を、リスト姿勢の形から求める。軸 = (手首→指の付け根) × (手のひらの法線) を各指ボーンのローカルへ変換する。
   * ボーンのローカル軸は VRM ごと・左右ごとに違うので、固定値を書かずに形から出したほうが、どのモデルでも同じように拳になる。
   */
  private captureFingerAxis(left: boolean): void {
    const hand = left ? this.LHand : this.RHand;
    const set = left ? LEFT : RIGHT;
    if (!hand) return;

    const indexProx = this.bone(set.fingers[0]);
    const midProx = this.bone(set.fingers[3]);
    const midDist = this.bone(set.fingers[5]);
    const thumbProx = this.bone(set.thumb[0]);
    const thumbDist = this.bone(set.thumb[2]);
    if (!midProx || !midDist || !thumbProx) return;

    // 手のひらの法線（指の付け根の向き × 親指の向き）
    const toFingers = sub(midProx.position, hand.position);
    const toThumb = sub(thumbProx.position, hand.position);
    if (toFingers.lengthSq() < 1e-8 || toThumb.lengthSq() < 1e-8) return;

    let palmNormal = cross(normalized(toFingers), normalized(toThumb));
    if (palmNormal.lengthSq() < 1e-6) return;
    palmNormal.normalize();

    // cross(指, 親指) は左右で符号が反転する。T ポーズの掌は下向きなので、法線が下を向く側に揃える
    // （「掌がどちらを向いているか」が左右で同じ意味になる）。
    if (dot(palmNormal, Vec.down()) < 0) palmNormal = palmNormal.negate();

    if (left) this.palmLocalL = hand.inverseTransformDirection(palmNormal);
    else this.palmLocalR = hand.inverseTransformDirection(palmNormal);

    // 指は手のひら側へ巻く = 指の向きと法線の外積まわりに回す。符号は「中指の先が手首へ近づく向き」を採る（左右の鏡像を吸収する）。
    let fingerAxisWorld = cross(normalized(toFingers), palmNormal).normalize();
    fingerAxisWorld = this.pickFlexionSign(midProx, midDist, hand.position, fingerAxisWorld);
    for (const b of set.fingers) this.storeAxis(b, fingerAxisWorld);

    // 親指は付け根の向きが違うので、自分の向きから軸を作り、「人差し指の付け根へ近づく向き」を正とする（対立運動）。
    let thumbAxisWorld = cross(normalized(toThumb), palmNormal);
    if (thumbAxisWorld.lengthSq() > 1e-6) {
      thumbAxisWorld.normalize();
      const toward = indexProx ? indexProx.position : hand.position;
      if (thumbDist) thumbAxisWorld = this.pickFlexionSign(thumbProx, thumbDist, toward, thumbAxisWorld);
      else if (dot(thumbAxisWorld, fingerAxisWorld) < 0) thumbAxisWorld = thumbAxisWorld.negate();
      for (const b of set.thumb) this.storeAxis(b, thumbAxisWorld);
    }

    // 指を寄せる（内転）軸。リスト姿勢のうちに決めておく。
    for (const [start, degrees] of ADDUCT_TARGETS) {
      const prox = this.bone(set.fingers[start]);
      const dist = this.bone(set.fingers[start + 2]);
      if (!prox || !dist) continue;
      const axisWorld = this.pickFlexionSign(prox, dist, midProx.position, palmNormal);
      this.fingerAdductAxis.set(prox, boneLocalAxis(prox, axisWorld));
      this.log?.(`[Rig] adduct ${left ? 'L' : 'R'} f${start} ${degrees.toFixed(0)}deg`);
    }
  }

  /** 中指の先と手首の距離。握れているかを数値で確かめるためのもの（握ると指先が手首へ寄るので小さくなる）。 */
  fingertipDistanceToWrist(left: boolean): number {
    const hand = left ? this.LHand : this.RHand;
    const distal = this.bone((left ? LEFT : RIGHT).fingers[5]);
    if (!hand || !distal) return 0;
    return distance(tipPosition(distal), hand.position);
  }

  /** 指の第 1 関節の曲がり角（度）。伸びていれば 0 付近、握れば 60〜80 度。 */
  fingerBend(left: boolean, finger: number): number {
    const fingers = (left ? LEFT : RIGHT).fingers;
    const start = Mathf.clamp(finger, 0, 3) * 3;
    const prox = this.bone(fingers[start]);
    const mid = this.bone(fingers[start + 1]);
    const dist = this.bone(fingers[start + 2]);
    if (!prox || !mid || !dist) return 0;
    return angleBetween(sub(mid.position, prox.position), sub(dist.position, mid.position));
  }

  /** 30 度曲げて指先が目標へ近づくならその符号を、遠ざかるなら反転して返す。 */
  private pickFlexionSign(joint: UTransform, distal: UTransform, toward: THREE.Vector3, worldAxis: THREE.Vector3): THREE.Vector3 {
    const localAxis = boneLocalAxis(joint, worldAxis);
    const before = distance(tipPosition(distal), toward);
    const saved = joint.localRotation;
    joint.localRotation = qMul(saved, angleAxis(30, localAxis));
    const after = distance(tipPosition(distal), toward);
    joint.localRotation = saved;
    return after <= before ? worldAxis : worldAxis.clone().negate();
  }

  private storeAxis(bone: HumanBodyBones, worldAxis: THREE.Vector3): void {
    const t = this.bone(bone);
    if (t) this.fingerAxis.set(t, boneLocalAxis(t, worldAxis));
  }

  // ---------------------------------------------------------------- 脚・体幹
  /** 脚を初期姿勢（まっすぐ）へ寄せる。1 で完全に伸びる。IK で深く曲げた脚を、倒れるのに合わせて伸ばすために使う。 */
  blendLegsToRest(t: number): void {
    if (t <= 0) return;
    t = Mathf.clamp01(t);
    for (const b of [this.LUpperLeg, this.LLowerLeg, this.LFoot, this.RUpperLeg, this.RLowerLeg, this.RFoot]) this.blendToRest(b, t);
  }

  private blendToRest(bone: UTransform | null, t: number): void {
    const rest = bone ? this.rest.get(bone) : undefined;
    if (!bone || !rest) return;
    bone.localRotation = slerp(bone.localRotation, rest.rot, t);
  }

  /** 脚をしゃがみ姿勢へ寄せる。1 で膝を深く曲げ、足を体の下へ畳む。立ち上がるときに「脚が棒のまま回る」のを防ぐ。 */
  blendLegsToCrouch(t: number): void {
    if (t <= 0) return;
    t = Mathf.clamp01(t);
    this.blendToRestOffset(this.LUpperLeg, t, -68); this.blendToRestOffset(this.LLowerLeg, t, 96); this.blendToRestOffset(this.LFoot, t, -24);
    this.blendToRestOffset(this.RUpperLeg, t, -68); this.blendToRestOffset(this.RLowerLeg, t, 96); this.blendToRestOffset(this.RFoot, t, -24);
  }

  private blendToRestOffset(bone: UTransform | null, t: number, pitchDegrees: number): void {
    const rest = bone ? this.rest.get(bone) : undefined;
    if (!bone || !rest) return;
    // 回す軸は「体の右」をボーンの初期姿勢へ落としたもの。ボーンのローカル X で回すと、モデルによっては膝が前へ折れる。
    const axis = this.flexAxis.get(bone) ?? Vec.right();
    // t は「曲げ量」（毎フレーム補間すると、t が小さくても深いしゃがみへ収束してしまう）。
    bone.localRotation = qMul(rest.rot, angleAxis(pitchDegrees * Mathf.clamp01(t), axis));
  }

  /** 脚を曲げる向き（体の右）を、各ボーンの初期姿勢のローカルへ落として覚える。膝・股関節・足首はすべて同じ面（前後）で曲がる。 */
  private captureFlexAxes(): void {
    this.flexAxis.clear();
    for (const bone of [this.LUpperLeg, this.LLowerLeg, this.LFoot, this.RUpperLeg, this.RLowerLeg, this.RFoot]) {
      if (bone) this.flexAxis.set(bone, rotate(qInv(bone.rotation), this.root.right));
    }
  }

  /** 腰を world 座標で動かす。足を固定したまま腰だけ落とせる。 */
  offsetHips(worldOffset: THREE.Vector3): void {
    if (this.Hips) this.Hips.position = add(this.Hips.position, worldOffset);
  }

  /**
   * 体全体を world X 軸まわりに倒す（負で仰向け、正でうつ伏せ）。腰を支点に回すので、脚・腕・頭も一緒に倒れる。
   * 足の IK はこのメソッドを呼ぶ前に済ませておくこと。
   * @param sideDegrees 倒れる向きを左右へずらす。0 で真後ろ。少し傾けると、真後ろから見ても顔が隠れない。
   */
  layBody(degrees: number, sideDegrees = 0): void {
    if (!this.Hips) return;
    // 軸はキャラクター基準。「world の右」で倒すと、体が回っているときに真後ろではなく真横へ倒れてしまう。
    let axis = this.root.right;
    if (Math.abs(sideDegrees) > 0.01) axis = rotate(angleAxis(sideDegrees, this.root.up), axis);
    this.Hips.rotation = qMul(angleAxis(degrees, axis), this.Hips.rotation);
  }

  /** 体幹を、キャラクターのローカル軸まわりに曲げる。 */
  bendTorso(pitch: number, roll: number, yaw: number): void {
    if (!this.Spine) return;
    const rotation = qMul(angleAxis(yaw, Vec.up()), angleAxis(pitch, Vec.right()), angleAxis(roll, Vec.forward()));
    // ワールド軸で回すと、ボーンの初期向きに依存しない
    const rr = this.root.rotation;
    const world = qMul(rr, rotation, qInv(rr));
    this.Spine.rotation = qMul(world, this.Spine.rotation);

    if (this.Chest) {
      const half = qMul(angleAxis(yaw * 0.4, Vec.up()), angleAxis(pitch * 0.4, Vec.right()), angleAxis(roll * 0.4, Vec.forward()));
      const halfWorld = qMul(rr, half, qInv(rr));
      this.Chest.rotation = qMul(halfWorld, this.Chest.rotation);
    }
  }

  turnHead(pitch: number, yaw: number, roll = 0): void {
    if (!this.Head) return;
    const rotation = qMul(angleAxis(yaw, Vec.up()), angleAxis(pitch, Vec.right()), angleAxis(roll, Vec.forward()));
    const rr = this.root.rotation;
    this.Head.rotation = qMul(rr, rotation, qInv(rr), this.Head.rotation);
  }
}

/** 指を寄せる（内転）対象と角度。 */
const ADDUCT_TARGETS: [number, number][] = [[0, 10], [6, 9], [9, 16]]; // 人差し指 / 薬指 / 小指

/** 上腕の向きと体の前から肘の曲がる軸を作る。退化時は上・右で代用する。 */
function hingeAxis(arm: THREE.Vector3, forward: THREE.Vector3): THREE.Vector3 {
  let hinge = cross(arm, forward);
  if (hinge.lengthSq() > 1e-6) return hinge;
  hinge = cross(arm, Vec.up());
  if (hinge.lengthSq() > 1e-6) return hinge;
  return cross(arm, Vec.right());
}

/** curlOne は rest * AngleAxis(deg, axis) で回すので、axis は rest 適用後のボーン座標系の向きになる。ワールドの向きをその座標系へ落とす。 */
const boneLocalAxis = (bone: UTransform, worldAxis: THREE.Vector3) => rotate(qInv(bone.rotation), worldAxis);

/** 指先の位置。子ボーンがあればその位置、無ければ末節の位置。 */
const tipPosition = (distal: UTransform) => (distal.childCount > 0 ? distal.getChild(0).position : distal.position);
