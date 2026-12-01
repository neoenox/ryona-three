// CharacterAnimator.MountRoll.cs の移植。倒れている彼女に敵が馬乗りになる（GroundMountAttack）間の反応と、うつ伏せからのロール。
// 骨は姿勢を組んだあとに、世界の向きで直接回す（Unity と同じ）。値はすべて Unity 空間。GroundMountAttack（Feel/）は未移植なので MountView で受ける。
import * as THREE from 'three';
import {
  Mathf, Vec, angleAxis, angleBetween, cross, fromToRotation, lerpV, normalized, projectOnPlane, qIdentity, qMul, reflect,
  rotateTowards, signedAngle, slerp, slerpV, sub, v3,
} from '../unity/math';
import { UTransform } from '../unity/transform';
import { ProceduralRig } from './proceduralRig';

/** GroundMountAttack.Beat。 */
export enum MountBeat { Idle, Approach, Mount, Roll, Windup, Strike, Recover, Dismount }

/** 馬乗り（GroundMountAttack）から反応が読むもの。 */
export interface MountView {
  readonly stage: MountBeat;
  readonly strugglePulse: number;
  readonly headRecoil: number;
  readonly torsoRecoil: number;
  readonly legRecoil: number;
  /** 怯えの度合い（ガードを出す重み）。うつ伏せでは 0。 */
  readonly fear: number;
  /** 振りかぶり（0..1）。 */
  readonly cock: number;
  readonly strikeSide: THREE.Vector3;
  readonly impactSide: THREE.Vector3;
  readonly escaped: boolean;
  readonly progress: number;
  readonly impactWasLeftPunch: boolean;
  readonly leftHookCentering: number;
  readonly hasTakenPunch: boolean;
  readonly attackerHead: THREE.Vector3;
  readonly armRecoil: number;
  readonly mountFatigue: number;
  readonly drive: number;
  readonly shotOffset: THREE.Vector3;
  // --- ロール ---
  /** 転がる向き（±1）。 */
  readonly side: number;
  readonly shoulderRoll: number;
  readonly rollProgress: number;
  readonly rollLeftShoulder: boolean;
  /** ロールの進み具合のうち、[from, to] の区間を 0..1 に直したもの。 */
  rollPhase(from: number, to: number): number;
}

export interface MountHost {
  readonly rig: ProceduralRig;
  readonly time: number;
  /** 床の高さ（Stats.transform.position.y）。 */
  readonly groundY: number;
}

const sgn = (x: number) => (x >= 0 ? 1 : -1);
const dot = (a: THREE.Vector3, b: THREE.Vector3) => a.dot(b);

/** うつ伏せからのロールで、肩と腰の位相差をどの程度まで許すか（0〜1、×180° がひねり角）。体幹のひねりは 50° + 余裕 20° = 70° まで。 */
export const MaxRollTwist = 0.26;

export function applyGroundMountReaction(host: MountHost, mount: MountView): void {
  const R = host.rig;
  if (mount.stage === MountBeat.Roll) {
    applyProneMountRoll(host, mount);
    return;
  }
  if (!R.Head || !R.Hips || !R.Chest || !R.LUpperArm || !R.RUpperArm || !R.RLowerArm || !R.RHand || !R.LLowerArm || !R.LHand) return;

  const effort = mount.strugglePulse;
  const headRecoil = mount.headRecoil;
  const torsoRecoil = mount.torsoRecoil;
  const legRecoil = mount.legRecoil;
  const guard = mount.fear;
  if (guard <= 0) return;

  const windup = mount.cock;
  const bodyAxis = projectOnPlane(sub(R.Head.position, R.Hips.position), Vec.up());
  if (bodyAxis.lengthSq() <= 0.001) return;

  bodyAxis.normalize();
  const crossBody = cross(Vec.up(), bodyAxis);
  const leftShoulder = sub(R.LUpperArm.position, R.RUpperArm.position);
  const left = crossBody.clone().multiplyScalar(sgn(dot(crossBody, leftShoulder)));
  const incomingSide = sgn(dot(crossBody, mount.strikeSide));
  const impactSide = sgn(dot(crossBody, mount.impactSide));
  const incomingLeft = dot(left, mount.strikeSide) > 0;
  const impactLeft = dot(left, mount.impactSide) > 0;

  // 拳が当たった側を追う（もう片方の手が振りかぶり始めても）。
  const struggleTwist = Math.sin(host.time * 26) * 14 * effort;
  R.Hips.position = R.Hips.position
    .add(bodyAxis.clone().multiplyScalar(0.022).addScaledVector(crossBody, -(0.027 * impactSide)).multiplyScalar(torsoRecoil * guard))
    .addScaledVector(Vec.up(), 0.032 * effort * guard);
  R.Chest.rotation = qMul(
    angleAxis((incomingSide * 5 * windup + impactSide * 22 * torsoRecoil + struggleTwist) * guard, bodyAxis),
    angleAxis(9 * torsoRecoil, crossBody), R.Chest.rotation);

  if (mount.stage === MountBeat.Dismount && mount.escaped) {
    const shove = Math.sin(Math.PI * Mathf.clamp01(mount.progress));
    R.Chest.rotation = qMul(angleAxis(-14 * shove, crossBody), R.Chest.rotation);
    const pushUp = normalized(Vec.up().multiplyScalar(0.85).addScaledVector(bodyAxis, 0.25));
    R.setArm(true, normalized(pushUp.clone().addScaledVector(left, 0.30)), pushUp);
    R.setArm(false, normalized(pushUp.clone().addScaledVector(left, -0.30)), pushUp);
  }
  const defaultHeadRecoil = mount.impactWasLeftPunch ? 0 : headRecoil;
  if (R.Neck) R.Neck.rotation = qMul(angleAxis(impactSide * 11 * defaultHeadRecoil * guard, bodyAxis), R.Neck.rotation);

  const cheekTurn = -25 * dot(crossBody, Vec.back());
  R.Head.rotation = qMul(
    angleAxis((cheekTurn + incomingSide * 7 * windup + impactSide * 41 * defaultHeadRecoil) * guard, bodyAxis), R.Head.rotation);

  const centering = mount.leftHookCentering * guard;
  if (centering > 0.001) {
    const facing = projectOnPlane(R.Head.forward, bodyAxis);
    const neutralTurn = signedAngle(facing, Vec.up(), bodyAxis);
    R.Head.rotation = qMul(angleAxis(neutralTurn * 0.60 * centering, bodyAxis), R.Head.rotation);
  }
  if (mount.impactWasLeftPunch && headRecoil > 0.001) turnHeadToLeftShoulder(R, bodyAxis, crossBody, left, headRecoil * guard);

  const lookWeight = mount.hasTakenPunch ? 0 : guard;
  if (lookWeight > 0.001) {
    const toAttacker = sub(mount.attackerHead, R.Head.position);
    const look = fromToRotation(R.Head.forward, toAttacker);
    const turn = rotateTowards(qIdentity(), look, 42);
    const tremble = qMul(angleAxis(Math.sin(host.time * 13) * 1.4, bodyAxis), angleAxis(Math.sin(host.time * 9.5) * 1.0, crossBody));
    R.Head.rotation = qMul(slerp(qIdentity(), qMul(turn, tremble), lookWeight), R.Head.rotation);
  }

  if (legRecoil > 0.001) {
    const pole = R.Hips.position.addScaledVector(Vec.up(), 0.65);
    const curl = bodyAxis.clone().multiplyScalar(0.10).addScaledVector(Vec.up(), 0.026);
    bendMountKnee(R, true, curl, pole, (impactLeft ? 0.43 : 0.20) * legRecoil);
    bendMountKnee(R, false, curl, pole, (impactLeft ? 0.20 : 0.43) * legRecoil);
  }

  const flinch = mount.armRecoil;
  const brace = (windup + 0.5 * effort) * (1 - 0.65 * mount.mountFatigue);
  // 拳が近づくほどガードは顔へ押し込まれ、当たった後（flinch）は弾きとばされる。
  const press = Mathf.clamp01(mount.drive) * Mathf.clamp01(1 - flinch);
  const rightNearCamera = dot(left.clone().negate(), mount.shotOffset) > 0;
  const leftBrace = brace * (incomingLeft ? 1 : 0.35);
  const leftPress = press * (incomingLeft ? 1 : 0.45);
  const leftRecoil = impactLeft ? flinch : 0;
  const rightBrace = brace * (incomingLeft ? 0.35 : 1);
  const rightPress = press * (incomingLeft ? 0.45 : 1);
  const rightRecoil = impactLeft ? 0 : flinch;

  const rightShoulder = R.RUpperArm.localRotation;
  const rightElbow = R.RLowerArm.localRotation;
  const rightHand = R.RHand.localRotation;
  const outsideR = left.clone().negate();
  // 右腕を左側の反応で組み、その解を左へ映す。
  poseMountRightArm(R, outsideR, bodyAxis, guard, leftBrace, leftPress, leftRecoil, rightNearCamera);
  const leftUpper = reflect(sub(R.RLowerArm.position, R.RUpperArm.position), left);
  const leftForearm = reflect(sub(R.RHand.position, R.RLowerArm.position), left);
  R.setArm(true,
    slerpV(sub(R.LLowerArm.position, R.LUpperArm.position), leftUpper, guard),
    slerpV(sub(R.LHand.position, R.LLowerArm.position), leftForearm, guard));
  R.reflectRightWristToLeft(left, guard);

  R.RUpperArm.localRotation = rightShoulder;
  R.RLowerArm.localRotation = rightElbow;
  R.RHand.localRotation = rightHand;
  poseMountRightArm(R, outsideR, bodyAxis, guard, rightBrace, rightPress, rightRecoil, rightNearCamera);

  // 拳は握ったまま構え、当たった側だけ指が開く。
  R.curlFingers(true, Mathf.lerp(0.18, 0.80 - 0.42 * leftRecoil, guard));
  R.curlFingers(false, Mathf.lerp(0.18, 0.80 - 0.42 * rightRecoil, guard));
}

function turnHeadToLeftShoulder(R: ProceduralRig, bodyAxis: THREE.Vector3, crossBody: THREE.Vector3, left: THREE.Vector3, weight: number): void {
  const facing = projectOnPlane(R.Head!.forward, bodyAxis);
  const towardLeft = Vec.up().multiplyScalar(0.87).addScaledVector(left, 0.50);
  let turn = signedAngle(facing, towardLeft, bodyAxis) * weight;
  if (R.Neck) {
    R.Neck.rotation = qMul(angleAxis(turn * 0.27, bodyAxis), R.Neck.rotation);
    turn *= 0.73;
  }
  R.Head!.rotation = qMul(angleAxis(turn, bodyAxis), angleAxis(-6 * weight, crossBody), R.Head!.rotation);
}

/** うつ伏せからのロール。肩が先に返り、腰と脚はそれぞれの位相で遅れて付いてくる。 */
export function applyProneMountRoll(host: MountHost, mount: MountView): void {
  const R = host.rig;
  if (!R.Head || !R.Hips || !R.Chest || !R.LUpperLeg || !R.RUpperLeg || !R.LLowerLeg || !R.RLowerLeg || !R.LFoot || !R.RFoot
    || !R.LUpperArm || !R.RUpperArm || !R.LLowerArm || !R.RLowerArm || !R.LHand || !R.RHand) return;

  const axis = projectOnPlane(sub(R.Head.position, R.Hips.position), Vec.up());
  if (axis.lengthSq() <= 0.001) return;

  axis.normalize();
  const across = cross(Vec.up(), axis);
  let chestTurn = mount.shoulderRoll;
  const pelvisTurn = mount.rollProgress;
  // 肩が先に返って腰が遅れるが、その位相差はそのまま「体幹のひねり」になる。位相差を MaxRollTwist までにして、ひねりを可動域へ収める。
  const twist = Mathf.clamp(chestTurn - pelvisTurn, -MaxRollTwist, MaxRollTwist);
  chestTurn = pelvisTurn + twist;
  const signedRoll = mount.side * 180;
  const spine = R.Spine ? R.Spine.rotation : qIdentity();
  const chest = R.Chest.rotation;
  const leftThigh = R.LUpperLeg.rotation;
  const rightThigh = R.RUpperLeg.rotation;
  const leftShin = R.LLowerLeg.rotation;
  const rightShin = R.RLowerLeg.rotation;
  const leftFootHeight = R.LFoot.position.y;
  const rightFootHeight = R.RFoot.position.y;
  const pulledLeft = mount.rollLeftShoulder;

  // 掴まれた肩が先導する。骨盤と脚はそれぞれの位相に置き、肩の回転を 1 つの剛体として受け継がない。
  R.Hips.position = R.Hips.position.addScaledVector(across, 0.09 * mount.side * twist);
  R.Hips.rotation = qMul(angleAxis(signedRoll * pelvisTurn, axis), R.Hips.rotation);
  if (R.Spine) {
    R.Spine.rotation = qMul(angleAxis(signedRoll * Mathf.lerp(pelvisTurn, chestTurn, 0.50), axis), angleAxis(-14 * twist, across), spine);
  }
  R.Chest.rotation = qMul(angleAxis(signedRoll * chestTurn, axis), angleAxis(-24 * twist, across), chest);

  const leadingLeg = mount.rollPhase(0.46, 0.96);
  const trailingLeg = mount.rollPhase(0.54, 0.99);
  const leftTurn = pulledLeft ? leadingLeg : trailingLeg;
  const rightTurn = pulledLeft ? trailingLeg : leadingLeg;
  // 先導の脚は腰から外へ払う。膝を曲げずにすねを一緒に運ぶ。
  const sweep = angleAxis(-mount.side * 16 * Math.sin(Math.PI * leadingLeg), Vec.up());
  const trail = angleAxis(mount.side * 5 * Math.sin(Math.PI * trailingLeg), Vec.up());
  const leftRoll = qMul(pulledLeft ? sweep : trail, angleAxis(signedRoll * leftTurn, axis));
  const rightRoll = qMul(pulledLeft ? trail : sweep, angleAxis(signedRoll * rightTurn, axis));
  R.LUpperLeg.rotation = qMul(leftRoll, leftThigh);
  R.RUpperLeg.rotation = qMul(rightRoll, rightThigh);
  R.LLowerLeg.rotation = qMul(leftRoll, leftShin);
  R.RLowerLeg.rotation = qMul(rightRoll, rightShin);

  const lowest = Math.min(R.Head.position.y - 0.085, R.Chest.position.y - 0.09, R.LFoot.position.y, R.RFoot.position.y);
  R.Hips.position = R.Hips.position.addScaledVector(Vec.up(), Math.max(0, host.groundY - lowest));

  // 後ろの足は床を引きずり、手前の膝が転がり越える。
  const trailingPlant = mount.rollPhase(0.38, 0.60) * (1 - mount.rollPhase(0.80, 0.98));
  const leadingPlant = mount.rollPhase(0.56, 0.74) * (1 - mount.rollPhase(0.83, 0.98));
  keepRollFootLow(R, true, leftFootHeight, pulledLeft ? 0.42 * leadingPlant : 0.85 * trailingPlant);
  keepRollFootLow(R, false, rightFootHeight, pulledLeft ? 0.85 * trailingPlant : 0.42 * leadingPlant);

  // --- 腕 ---
  // ロール中は「体の外側」と「床」を基準に手を置く。ワールドへ手を固定すると、体が回るにつれて肩が近づき肘が畳み切られる
  // （実測: 肘 19°・手が肩の 17cm）。手先の距離を固定して解けば、その破綻は起きない。
  // 入りは「いま体に付いてきた腕の位置」から（伏せダウン中のマウントはガードを出さない）。
  const carriedLeftHand = R.LHand.position;
  const carriedRightHand = R.RHand.position;
  const carriedLeftElbow = R.LLowerArm.position;
  const carriedRightElbow = R.RLowerArm.position;

  // 体の左右は「右肩 → 左肩」の向きをそのまま使う（肩の線はロールと一緒に回るので途切れない）。
  const shoulderLine = sub(R.LUpperArm.position, R.RUpperArm.position);
  const left = shoulderLine.lengthSq() > 1e-6 ? shoulderLine.normalize() : R.Chest.right;
  const groundY = host.groundY;

  // ロール明けは次の Windup の「守り」へ戻す。戻さないと、ロール最後の 1 フレームからガードへ腕が飛ぶ。
  const rightNearCamera = dot(left.clone().negate(), mount.shotOffset) > 0;
  const nearHand = rightNearCamera ? 1 : 0;
  // 戻す手は頭の横。肩から 20cm しかないと肘が 164° まで畳まれるので、向きを変えずに肩から 30cm まで伸ばす。
  let guardRight = R.Head.position
    .addScaledVector(left, -(0.14 + 0.05 * nearHand))
    .addScaledVector(axis, -(0.085 + 0.05 * nearHand))
    .addScaledVector(Vec.up(), 0.06 - 0.02 * nearHand);
  guardRight = atReach(R.RUpperArm.position, guardRight, 0.30);
  const guardRightPole = R.RUpperArm.position.addScaledVector(left, -0.34).addScaledVector(axis, -0.24).addScaledVector(Vec.up(), 0.02);
  const shoulderMid = R.LUpperArm.position.add(R.RUpperArm.position).multiplyScalar(0.5);
  const guardLeft = mirrorPoint(guardRight, shoulderMid, left);
  const guardLeftPole = mirrorPoint(guardRightPole, shoulderMid, left);

  // 掴まれた肩の腕は体側へ抱え、反対の腕は床へ逃がす。
  const pulledOut = pulledLeft ? left.clone() : left.clone().negate();
  const freeOut = pulledLeft ? left.clone().negate() : left.clone();
  const pulledShoulder = pulledLeft ? R.LUpperArm : R.RUpperArm;
  const freeShoulder = pulledLeft ? R.RUpperArm : R.LUpperArm;

  // 手先は「肩から固定距離」で置き、床へ潜る分だけ向きを上へ回す。向きには必ず「頭（+axis）」成分を入れる
  // （体が真横を向くと床へ向ける水平の方位が定まらず手が大きく振れる。実測: 0.5 秒で片手が 67cm）。
  const pulledHand = armGoalAboveFloor(pulledShoulder.position,
    Vec.down().multiplyScalar(0.55).addScaledVector(pulledOut, 0.25).addScaledVector(axis, 0.30), 0.28, groundY + 0.05);
  const pulledPole = pulledShoulder.position.addScaledVector(pulledOut, 0.25).addScaledVector(axis, 0.22).addScaledVector(Vec.down(), 0.08);

  const freeHand = armGoalAboveFloor(freeShoulder.position,
    Vec.down().multiplyScalar(0.50).addScaledVector(freeOut, 0.30).addScaledVector(axis, 0.30), 0.40, groundY + 0.05);
  const freePole = freeShoulder.position.addScaledVector(freeOut, 0.25).addScaledVector(axis, 0.22).addScaledVector(Vec.down(), 0.08);

  const leftRollHand = pulledLeft ? pulledHand : freeHand;
  const rightRollHand = pulledLeft ? freeHand : pulledHand;
  const leftRollPole = pulledLeft ? pulledPole : freePole;
  const rightRollPole = pulledLeft ? freePole : pulledPole;

  // 入りは「体に付いてきた手」から、終わりは次の Windup のガード位置へ。肩を中心に「向き」と「距離」を別々に補間する（肘 28° の畳みを避ける）。
  const enter = mount.rollPhase(0.04, 0.34);
  // 床についた手は、体が 90° を越える前に胸元へ戻す（仰向けでは「床」が胸の後ろ側になり、肩が 210〜240° まで行く）。
  const exit = mount.rollPhase(0.34, 0.66);

  const lg = blendRollArm(R.LUpperArm, carriedLeftHand, carriedLeftElbow, leftRollHand, leftRollPole, guardLeft, guardLeftPole, enter, exit);
  const rg = blendRollArm(R.RUpperArm, carriedRightHand, carriedRightElbow, rightRollHand, rightRollPole, guardRight, guardRightPole, enter, exit);

  aimRollHand(R, true, lg.goal, lg.pole);
  aimRollHand(R, false, rg.goal, rg.pole);
}

/** 腕の目標を「肩からの向き」と「距離」に分けて補間する。座標をそのまま Lerp すると、肩の近くを通る軌道で肘が畳み切られる。 */
export function blendRollArm(shoulder: UTransform, carriedHand: THREE.Vector3, carriedElbow: THREE.Vector3,
  rollHand: THREE.Vector3, rollPole: THREE.Vector3, guardHand: THREE.Vector3, guardPole: THREE.Vector3,
  enter: number, exit: number): { goal: THREE.Vector3; pole: THREE.Vector3 } {
  const origin = shoulder.position;
  const baseOffset = sub(carriedHand, origin);
  const rollOffset = sub(rollHand, origin);
  const guardOffset = sub(guardHand, origin);

  const baseDistance = baseOffset.length();
  const rollDistance = rollOffset.length();
  const guardDistance = guardOffset.length();

  let direction = rollDistance > 1e-4 ? rollOffset.clone().divideScalar(rollDistance) : Vec.down();
  if (baseDistance > 1e-4) direction = slerpV(baseOffset.clone().divideScalar(baseDistance), direction, enter);
  let distance = Mathf.lerp(baseDistance, rollDistance, enter);

  if (guardDistance > 1e-4) direction = slerpV(direction, guardOffset.clone().divideScalar(guardDistance), exit);
  distance = Mathf.lerp(distance, guardDistance, exit);

  return {
    goal: origin.addScaledVector(direction, distance),
    pole: lerpV(lerpV(carriedElbow, rollPole, enter), guardPole, exit),
  };
}

/** 肩から見た向きはそのままに、距離だけ reach へそろえる（ガードの手を頭の横に置いたまま肘の曲がりだけ緩める）。 */
export function atReach(origin: THREE.Vector3, point: THREE.Vector3, reach: number): THREE.Vector3 {
  const delta = sub(point, origin);
  return delta.lengthSq() > 1e-8 ? origin.clone().addScaledVector(delta.normalize(), reach) : point.clone();
}

/** 点を、指定した平面（点と法線）で鏡映する。 */
export function mirrorPoint(point: THREE.Vector3, planePoint: THREE.Vector3, normal: THREE.Vector3): THREE.Vector3 {
  return point.clone().addScaledVector(normal, -2 * dot(sub(point, planePoint), normal));
}

/** 肩から reach の距離を保ったまま、手先が床より下へ行かない目標位置を作る。y をクランプすると肩の真下へ寄り肘が畳み切られる（実測: 肘 14°）ので、向きだけを上へ回す。 */
export function armGoalAboveFloor(shoulder: THREE.Vector3, directionIn: THREE.Vector3, reach: number, floorY: number): THREE.Vector3 {
  let direction = directionIn.lengthSq() > 1e-8 ? normalized(directionIn) : Vec.down();
  const minY = Mathf.clamp((floorY - shoulder.y) / Math.max(0.01, reach), -1, 1);
  if (direction.y < minY) {
    const flatLength = Math.sqrt(Math.max(0, 1 - minY * minY));
    const flat = v3(direction.x, 0, direction.z);
    direction = flat.lengthSq() > 1e-6
      ? flat.normalize().multiplyScalar(flatLength).addScaledVector(Vec.up(), minY)
      : Vec.up();
  }
  return shoulder.clone().addScaledVector(direction, reach);
}

/** ロール中の腕。手先の目標と肘の向きを直接指定して 2 ボーン IK で解く。極は体の向きから作った点を渡す（ワールドの上だと、体が横を向く間に肘が床を抜けて腕が反転しうる）。 */
function aimRollHand(R: ProceduralRig, leftSide: boolean, goalIn: THREE.Vector3, pole: THREE.Vector3): void {
  const goal = keepRollArmInFront(R, leftSide, goalIn);
  const shoulder = leftSide ? R.LUpperArm! : R.RUpperArm!;
  const elbow = leftSide ? R.LLowerArm! : R.RLowerArm!;
  const hand = leftSide ? R.LHand! : R.RHand!;
  ProceduralRig.solveTwoBone(shoulder, elbow, hand, goal, pole);
  // ロール中も手の甲を外へ。0 だと掌が内側を向き、手首が反転して見える。
  R.setArm(leftSide, sub(elbow.position, shoulder.position), sub(hand.position, elbow.position), leftSide ? -90 : 90);
}

/** ロール中、腕の目標が「胸の真上より後ろ」へ行かないようにする（上腕が上軸を越えて肩が 180° を超える。実測 199°）。後ろ成分だけを落として真上で止める。 */
export function keepRollArmInFront(R: ProceduralRig, leftSide: boolean, goal: THREE.Vector3): THREE.Vector3 {
  const shoulder = leftSide ? R.LUpperArm! : R.RUpperArm!;
  const offset = sub(goal, shoulder.position);
  const distance = offset.length();
  if (distance < 1e-4) return goal;

  const local = R.Chest!.inverseTransformDirection(offset.divideScalar(distance));
  if (local.y <= 0 || local.z >= 0) return goal;

  local.z = 0;
  return shoulder.position.addScaledVector(R.Chest!.transformDirection(local.normalize()), distance);
}

function keepRollFootLow(R: ProceduralRig, left: boolean, floorHeight: number, weight: number): void {
  const foot = left ? R.LFoot! : R.RFoot!;
  const target = foot.position;
  const maxHeight = floorHeight + 0.025;
  if (weight <= 0.001 || target.y <= maxHeight) return;

  const knee = left ? R.LLowerLeg! : R.RLowerLeg!;
  const footRotation = foot.rotation;
  target.y = Mathf.lerp(target.y, maxHeight, weight);
  R.solveLeg(left, target, knee.position);
  foot.rotation = footRotation;
}

function bendMountKnee(R: ProceduralRig, left: boolean, curl: THREE.Vector3, pole: THREE.Vector3, weight: number): void {
  const thigh = left ? R.LUpperLeg! : R.RUpperLeg!;
  const shin = left ? R.LLowerLeg! : R.RLowerLeg!;
  const foot = left ? R.LFoot! : R.RFoot!;
  const thighBefore = thigh.localRotation;
  const shinBefore = shin.localRotation;
  const footBefore = foot.rotation;
  R.solveLeg(left, foot.position.add(curl), pole);
  thigh.localRotation = slerp(thighBefore, thigh.localRotation, weight);
  shin.localRotation = slerp(shinBefore, shin.localRotation, weight);
  foot.rotation = footBefore;
}

function poseMountRightArm(R: ProceduralRig, outside: THREE.Vector3, towardHead: THREE.Vector3,
  weight: number, brace: number, press: number, recoil: number, nearCamera: boolean): void {
  const nearHand = nearCamera ? 1 : 0;
  const head = R.Head!;
  // ガードは顔の上（仰向けでは拳が来る側）へ構える。ただし両拳を顔の真ん前へ寄せると、自分で顔を隠して
  // 腕を組んだ「固い」構えになる（実測: 両拳の間隔 7cm・顔の中心から 16cm 先で拳が目の上）。
  // 顔の上を空けるよう横へ開き、拳は頬の外側・顎の高さへ置く（ゆるいガード）。
  const goal = head.position
    .addScaledVector(Vec.up(), 0.02)
    .addScaledVector(head.forward, 0.05 + 0.015 * brace - 0.03 * press)
    .addScaledVector(outside, 0.14 + 0.02 * nearHand + 0.02 * brace)
    .addScaledVector(towardHead, -(0.07 + 0.02 * brace));
  aimMountHand(R, false, outside, towardHead, goal, weight);

  // 衝撃の間もガードの肘の曲がりを保つ。IK の目標を肘の指標の向こうへ動かすと、前腕が 1 フレームで曲がりの反対側へ行く。
  const give = recoil * weight;
  if (give <= 0.001) return;

  const shoulder = R.RUpperArm!;
  const elbow = R.RLowerArm!;
  const hand = R.RHand!;
  const reach = sub(hand.position, shoulder.position);
  // 当たった手は、顔の前から横へ払われて顎の下へ落ちる＝ガードが崩れる。
  const fall = outside.clone().multiplyScalar(0.15).addScaledVector(towardHead, -0.12).addScaledVector(Vec.up(), -0.02).multiplyScalar(give);
  shoulder.rotation = qMul(fromToRotation(reach, reach.clone().add(fall)), shoulder.rotation);

  const upper = sub(elbow.position, shoulder.position);
  const lower = sub(hand.position, elbow.position);
  const hinge = cross(upper, lower);
  if (hinge.lengthSq() > 0.000001) {
    const open = Mathf.clamp(angleBetween(upper, lower) - 12, 0, 14 * give);
    elbow.rotation = qMul(angleAxis(-open, hinge), elbow.rotation);
  }
}

function aimMountHand(R: ProceduralRig, left: boolean, outside: THREE.Vector3, towardHead: THREE.Vector3, goal: THREE.Vector3, weight: number): void {
  const shoulder = left ? R.LUpperArm! : R.RUpperArm!;
  const elbow = left ? R.LLowerArm! : R.RLowerArm!;
  const hand = left ? R.LHand! : R.RHand!;
  // 彼女は床に寝ている。極を床の下（-up）に置くと、肘が床を突き抜ける向きに解けて腕が反転する。肘は横へ出し、床すれすれに置く。
  const pole = shoulder.position.addScaledVector(outside, 0.34).addScaledVector(towardHead, -0.24).addScaledVector(Vec.up(), 0.02);
  ProceduralRig.solveTwoBone(shoulder, elbow, hand, lerpV(hand.position, goal, weight), pole);
  // ガード中は手の甲を外側へ。0 のままだと掌が内側を向き、拳を握った手が内反りに見える。
  R.setArm(left, sub(elbow.position, shoulder.position), sub(hand.position, elbow.position), left ? -90 : 90);
}
