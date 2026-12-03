// CharacterAnimator.OverheadArms.cs の移植。壁押さえつけの腕 IK。
// 両手首を頭の上へ置き、貼り付く重みが上がると壁の表面へ貼り付ける（手のひら 1 枚ぶんだけ離す）。
// 壁へ貼り付いたあとは指を開かず、掌を壁へ向けて押し当てる形にする。値はすべて Unity 空間。
import * as THREE from 'three';
import { CombatConstants as C } from '../core';
import { WallStage } from '../game/grappleSession';
import { Mathf, Vec, angleAxis, cross, lerpV, qMul, slerp, v3 } from '../unity/math';
import { UTransform } from '../unity/transform';
import type { GrappleView } from './characterAnimator';
import { ProceduralRig } from './proceduralRig';

/** 壁へ貼り付く手首の高さ（キャラクターの足元から m）。頭より上に置く。 */
export const WallStickHeight = 1.62;
/** 手首から先だけ壁へ寄せる傾き（度）。手首は浮かせたまま、指先を壁へ触れさせる。 */
export const WallHandTilt = 12;

let wallHandGap = 0.075;
/**
 * 壁の表面から手首までの距離（m）。手首のメッシュ半径（約 3〜4cm）ぶんを空ける。
 * 0.045 では手首が壁に埋まって見えた（実測）。Unity の -wallhandgap=（0.03〜0.15）に相当。
 */
export const WallHandGap = {
  get value(): number { return wallHandGap; },
  set value(v: number) { wallHandGap = Mathf.clamp(v, 0.03, 0.15); },
};

/** 壁の表面から gap だけ部屋側へ離した点を返す。壁は Z に垂直な面（faceZ）。 */
export function wallSurfacePoint(point: THREE.Vector3, normal: THREE.Vector3, faceZ: number, gap: number): THREE.Vector3 {
  const onFace = v3(point.x, point.y, faceZ);
  const distance = point.clone().sub(onFace).dot(normal);
  return point.clone().addScaledVector(normal, gap - distance);
}

export interface OverheadHost {
  readonly rig: ProceduralRig;
  readonly model: UTransform;
  readonly grapple: GrappleView | null;
}

export function solveOverheadArms(host: OverheadHost): void {
  const R = host.rig;
  const G = host.grapple;
  if (!G || !R.LUpperArm || !R.LLowerArm || !R.LHand || !R.RUpperArm || !R.RLowerArm || !R.RHand || !R.Head) return;

  // 拘束に入った直後は今の手首位置からブレンドする（腕が瞬間移動しない）。
  const w = G.wallRestraintWeight ?? 0;
  const adhere = G.wallAdhereWeight ?? 0;

  const fwd = host.model.forward;
  const right = host.model.right;
  const pos = host.model.position;
  const up = Vec.up();
  const head = R.Head.position.addScaledVector(fwd, 0.09);

  // 壁の二人がかり（Y 字）では、手首を左右へ広げて二人が片腕ずつ掴める形にする。
  // 腕は片方ずつ取られる: 右腕（二人目）が先、左腕（拘束役）があと。
  const splitL = G.wallSplitWeight;
  const splitR = Math.max(splitL, G.wallSplitWeightR ?? 0);
  const halfL = Mathf.lerp(0.20, C.WallSplitHandHalf, splitL);
  const halfR = Mathf.lerp(0.20, C.WallSplitHandHalf, splitR);

  // 引き上げ中は頭の上。貼り付くと同時に、腕を上へ伸ばした位置へ移る。
  let goalL = head.clone().addScaledVector(up, 0.24).addScaledVector(right, -halfL);
  let goalR = head.clone().addScaledVector(up, 0.24).addScaledVector(right, halfR);

  let normal = Vec.back();
  const hasWall = !!G.hasWallFace;
  if (hasWall) {
    const n = G.wallPinNormal;
    if (n && n.lengthSq() > 0.001) normal = n.clone().normalize();

    // 壁へ貼り付いた手首は world 固定。頭を基準にすると、もがくたびに上体が揺れて手首まで壁から浮く
    // （実測: 0.11m → 0.31m まで動いた）。体が揺れても手首は壁に残し、腕だけが伸び縮みする。
    const stuckBase = pos.clone().addScaledVector(up, WallStickHeight);
    const faceZ = G.wallFaceZ ?? 0;
    const stuckL = wallSurfacePoint(stuckBase.clone().addScaledVector(right, -halfL), normal, faceZ, WallHandGap.value);
    const stuckR = wallSurfacePoint(stuckBase.clone().addScaledVector(right, halfR), normal, faceZ, WallHandGap.value);
    goalL = lerpV(goalL, stuckL, adhere);
    goalR = lerpV(goalR, stuckR, adhere);
  }

  // 掴まれている間は、手首を壁の固定点ではなく敵の拳へ預ける。
  // 壁面（体の揺れで浮かない world 固定）に手首を置く設計だと、壁の手前に立つ敵の腕の長さでは届かず、
  // 拳が彼女の腕から浮いて見える（実測 0.42〜0.49m）。Unity の OverheadHoldPose は settleWrist で
  // 彼女の手首を敵の手首へ寄せて辻褄を合わせていた。敵の IK は彼女の手首を狙うので、互いに追従して収束する。
  // 追従は壁方向（z）だけ。高さと左右は壁ポーズのまま保ち、奥行きだけ敵の拳へ合わせる。
  // 全面追従だと敵の届く高さまで腕が下がりきり、追従なしだと腕の長さが足りず拳が浮く（実測）。
  // 二体がかりでは拘束役が片手を離して打撃に回るので、そのぶん追従を弱める（腕が打撃の動きに引かれないように）。
  const wristGrip = Math.min(w, G.wallGripWeight ?? 0) * (1 - Math.max(G.wallSplitWeight ?? 0, G.wallSplitWeightR ?? 0));
  if (wristGrip > 0.001 && G.captorGripL && G.captorGripR) {
    goalL.z = Mathf.lerp(goalL.z, G.captorGripL.z, wristGrip);
    goalR.z = Mathf.lerp(goalR.z, G.captorGripR.z, wristGrip);
  }

  const tossLower = G.wallTossLower ?? 0;
  if (G.wallPhase === WallStage.TossWindup && R.Chest) {
    const reach = R.Chest.position.addScaledVector(fwd, 0.28).addScaledVector(up, -0.12)
      .addScaledVector(Vec.right(), (G.wallTossSide ?? 0) * 0.16);
    goalL = lerpV(goalL, reach.clone().addScaledVector(right, -0.18), tossLower);
    goalR = lerpV(goalR, reach.clone().addScaledVector(right, 0.18), tossLower);
  }

  // 二人がかり（Y 字）では手首を壁から離し、正面に立つ二人へ差し出す。壁へ貼り付けたままだと二人は彼女の真横に並ぶしかなく、
  // 腹パンが横から棒で叩く形になる（実測）。手首を正面へ出すと二人が前に立てる。
  const split = splitL;
  const splitBase = pos.clone().addScaledVector(up, 1.40).addScaledVector(fwd, 0.34);
  if (splitR > 0.001) {
    goalL = lerpV(goalL, splitBase.clone().addScaledVector(right, -C.WallSplitHandHalf), splitL);
    goalR = lerpV(goalR, splitBase.clone().addScaledVector(right, C.WallSplitHandHalf), splitR);
  }

  // 3 人がかり: 誰も彼女の手首を持たない。壁に寄りかかってグロッキーになり、両腕がだらんと下がる。
  const gang = G.wallGangWeight;
  if (gang > 0.001) {
    // 手の位置は、腕の長さぎりぎりまで下げる（高いと肘が外へ曲がって「腰に手を当てた」形になる）。
    const hangL = pos.clone().addScaledVector(up, 0.46).addScaledVector(right, -0.18).addScaledVector(fwd, 0.02);
    const hangR = pos.clone().addScaledVector(up, 0.46).addScaledVector(right, 0.18).addScaledVector(fwd, 0.02);
    goalL = lerpV(goalL, hangL, gang);
    goalR = lerpV(goalR, hangR, gang);
  }

  goalL = lerpV(R.LHand.position, goalL, w);
  goalR = lerpV(R.RHand.position, goalR, w);

  // 肘は外へ開き、**少し後ろ**へ。前へ出すと腕が顔の前に来て表情が隠れる（実測: 正面寄りのカメラで腕が顔を覆った）。
  // 後ろへ逃がすと腕が頭の枠になる。
  const poleBase = head.clone().addScaledVector(up, 0.02).addScaledVector(fwd, -0.10);
  // 手首が正面にあるので、肘は後ろではなく外へ開く。
  const splitPole = head.clone().addScaledVector(up, 0.02).addScaledVector(fwd, 0.02);
  const poleBaseL = lerpV(poleBase, splitPole, splitL);
  const poleBaseR = lerpV(poleBase, splitPole, splitR);
  const poleSpread = Mathf.lerp(0.50, 0.62, adhere);
  let poleL = poleBaseL.addScaledVector(right, -poleSpread);
  let poleR = poleBaseR.addScaledVector(right, poleSpread);
  if (gang > 0.001) {
    // 下がった腕の肘は、体の外側・少し後ろへ。外へ張ると「腰に手を当てた」形になる（実測）。
    const hangPoleL = pos.clone().addScaledVector(up, 0.95).addScaledVector(right, -0.26).addScaledVector(fwd, -0.25);
    const hangPoleR = pos.clone().addScaledVector(up, 0.95).addScaledVector(right, 0.26).addScaledVector(fwd, -0.25);
    poleL = lerpV(poleL, hangPoleL, gang);
    poleR = lerpV(poleR, hangPoleR, gang);
  }

  ProceduralRig.solveTwoBone(R.LUpperArm, R.LLowerArm, R.LHand, goalL, poleL, right);
  ProceduralRig.solveTwoBone(R.RUpperArm, R.RLowerArm, R.RHand, goalR, poleR, right);

  // 壁へ貼り付いた手首は、掌を壁へ向けて押し当てる。手のひらが部屋側を向いたままだと「壁へ手を突っ張っている」に見えない（実測）。
  // 二人がかりでは手首が正面へ出るので壁の掌は抜く（二人が手首を掴んでいる）。
  const wallPalm = hasWall ? adhere * (1 - split) : 0;
  const wallPalmR = hasWall ? adhere * (1 - splitR) : 0;
  if (wallPalm > 0.01 || wallPalmR > 0.01) {
    const intoWall = normal.clone().negate();
    const leftPose = R.LHand.rotation;
    const rightPose = R.RHand.rotation;
    R.alignPalm(true, intoWall, up);
    R.alignPalm(false, intoWall, up);
    R.LHand.rotation = slerp(leftPose, R.LHand.rotation, wallPalm);
    R.RHand.rotation = slerp(rightPose, R.RHand.rotation, wallPalmR);

    // 手首は壁から離したので、そのままだと掌が浮いて見える。手首を軸に指先だけを壁へ寄せる
    // （掌は壁に平行から少し傾くが、指先が触れて「押し当てている」形になる）。
    const tiltL = WallHandTilt * wallPalm * (1 - tossLower);
    const tiltR = WallHandTilt * wallPalmR * (1 - tossLower);
    const tiltAxis = cross(up, intoWall);
    if (tiltAxis.lengthSq() > 1e-4) {
      tiltAxis.normalize();
      if (tiltL > 0.01) R.LHand.rotation = qMul(angleAxis(tiltL, tiltAxis), R.LHand.rotation);
      if (tiltR > 0.01) R.RHand.rotation = qMul(angleAxis(tiltR, tiltAxis), R.RHand.rotation);
    }
  }

  // 手首が壁に付いている間は指を開く（掴む相手がいない）。
  const grip = Mathf.lerp(0.55, 0.10, adhere);
  R.curlFingers(true, grip);
  R.curlFingers(false, grip);
}
