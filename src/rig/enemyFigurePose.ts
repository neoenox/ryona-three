// EnemyFigure.Step.cs（基本姿勢・歩行・適用）と EnemyFigure.AttackPose.cs（振りかぶり・振り切り・足の軌道）の移植。
// この段ではフェーズ別の基本姿勢（Chase/Strafe/Windup/Attack/Recover/Stagger/Dead）と、補間・接地・倒れの床合わせまで。
// 拘束（BuildHeldPose）・タッグ・引き起こし・受け止めは次の段で足す。式・定数は C# を逐語で写す。
import * as THREE from 'three';
import { Mathf } from '../unity/math';
import { AttackId, EnemyPhase } from '../game/enemyBrain';
import type { EnemyJoints } from './enemyFigure';
import { figureDimensions } from './enemyFigure';

// 立ち上がりの 5 点補間（C# の EnemyFigure.cs の Rise* テーブル）。
export const RiseKeys = [0, 0.20, 0.45, 0.65, 0.82, 1];
export const RiseFall = [-84, -70, -42, -18, -6, 0];
export const RiseHip = [0.35, 0.26, 0.24, 0.42, 0.66, 0.94];
export const RiseTorso = [0, -28, -44, -36, -18, 3];
export const RiseYaw = [0, 0, 0, -2, -4, -6];
export const RiseHead = [0, -8, -16, -14, -6, 0];
export const RiseArmR = [12, -14, -38, -30, -24, -20];
export const RiseArmL = [12, -14, -38, -30, -22, -13];
export const RiseElbowR = [16, 55, 82, 62, 56, 54];
export const RiseElbowL = [16, 55, 82, 62, 52, 46];
export const RiseKnee = [12, 60, 105, 100, 55, 10];
export const RiseLeg = [-8, -2, 8, 10, 4, 0];

/** C# の SampleRise。SmoothStep で各区間を補間する。 */
export function sampleRise(values: number[], t: number): number {
  for (let i = 1; i < RiseKeys.length; i++) {
    if (t <= RiseKeys[i]) {
      const u = Mathf.smoothStep(0, 1, Mathf.inverseLerp(RiseKeys[i - 1], RiseKeys[i], t));
      return lerpLocal(values[i - 1], values[i], u);
    }
  }
  return values[values.length - 1];
}
const lerpLocal = (a: number, b: number, t: number) => a + (b - a) * Math.max(0, Math.min(1, t));

const clamp = Mathf.clamp;
const lerp = Mathf.lerp;
const smooth = (t: number) => Mathf.smoothStep(0, 1, t);

/** 歩きの接地割合（C# の WalkDuty / JogDuty）。 */
export const WalkDuty = 0.62;
const JogDuty = 0.44;

/** ゆっくり歩き → 小走り（C# の JogAmount）。 */
export function jogAmount(speed: number): number {
  return smooth(Mathf.inverseLerp(1.1, 2.3, speed));
}
/** 片足が接地している割合（C# の WalkDutyFor）。 */
export function walkDutyFor(speed: number): number {
  return lerp(WalkDuty, JogDuty, jogAmount(speed));
}
/** 一歩の振れ幅の半分（C# の WalkReach）。 */
export function walkReach(speed: number): number {
  // 歩幅を大きく。小さい歩幅だと速度に対して歩数が多くなり、ちょこまかと滑っているように見える。
  // 速度2m/sで歩行周期が人間のジョグ程度（2.3〜2.5歩/秒）に収まる程度に合わせる。
  return clamp(0.12 + speed * 0.14, 0.13, 0.40);
}

/** 振りかぶりの値（C# の CockArm / CockElbow / CockYaw / CockPitch）。 */
export const Cock = {
  Arm: (a: AttackId) => a === AttackId.Break ? 92 : a === AttackId.Heavy ? 36 : 34,
  Elbow: (a: AttackId) => a === AttackId.Break ? 46 : a === AttackId.Heavy ? 72 : 82,
  Yaw: (a: AttackId) => a === AttackId.Heavy ? 40 : a === AttackId.Break ? 52 : 10,
  Pitch: (a: AttackId) => a === AttackId.Heavy ? -14 : a === AttackId.Break ? 6 : -3,
};
/** 振り切った形（C# の StrikeArm / StrikeElbow / StrikeYaw / StrikePitch / StrikeHips）。 */
export const Strike = {
  Arm: (a: AttackId) => a === AttackId.Heavy ? -78 : a === AttackId.Break ? -84 : -70,
  Elbow: (a: AttackId) => a === AttackId.Heavy ? 12 : a === AttackId.Break ? 2 : 10,
  Yaw: (a: AttackId) => a === AttackId.Heavy ? 12 : a === AttackId.Break ? 8 : 34,
  Pitch: (a: AttackId) => a === AttackId.Heavy ? -8 : a === AttackId.Break ? 16 : 8,
  Hips: (a: AttackId) => a === AttackId.Heavy ? 0.145 : a === AttackId.Break ? 0.120 : 0.100,
};

/** 歩行中の足先（腰の関節から見た前後と上下）。C# の FootPath。 */
export function footPath(u: number, reach: number, duty: number, liftHeight = 0.10):
  { sweep: number; lift: number } {
  const ground = 0.008;
  if (u < duty) return { sweep: lerp(reach, -reach, u / duty), lift: ground };
  const a = (u - duty) / (1 - duty);
  return {
    sweep: lerp(-reach, reach, smooth(a)),
    lift: ground + Math.sin(Math.PI * Math.pow(a, 0.8)) * liftHeight,
  };
}

/** 目標姿勢の数値一式（C# の PoseTarget）。 */
export interface PoseTarget {
  HipsY: number; HipsZ: number; HipsX: number;
  TorsoPitch: number; TorsoYaw: number; TorsoRoll: number;
  HeadPitch: number;
  ArmRPitch: number; ArmLPitch: number; ArmRSpread: number; ArmLSpread: number;
  ShoulderLOffset: THREE.Vector3; ShoulderROffset: THREE.Vector3;
  ElbowR: number; ElbowL: number;
  WristR: number; WristL: number; TwistR: number; TwistL: number;
  LegRPitch: number; LegLPitch: number;
  /** 脚の開き（度。正で外へ開く）。立ち・踏み込みで脚が交差して見えるのを防ぐ。右脚は z 正・左脚は z 負が外。 */
  LegRSpread: number; LegLSpread: number;
  KneeR: number; KneeL: number;
  Fall: number;
  LegsExact: boolean;
  /** 足首の屈曲（度。正 = 爪先を下げる底屈、負 = 背屈）。歩行の接地/遊脚で足を床に合わせる。 */
  FootPitchR: number;
  FootPitchL: number;
  /** C# では PoseTarget の外のフィールド。歩行の足首目標（腰から見たローカル）。 */
  legTargetR?: THREE.Vector3;
  legTargetL?: THREE.Vector3;
}

/** C# の BuildTargetPose() の初期値。 */
export function neutralPose(height: number): PoseTarget {
  return {
    HipsY: height * 0.515,
    HipsZ: 0, HipsX: 0,
    TorsoPitch: 0, TorsoYaw: 0, TorsoRoll: 0,
    HeadPitch: 0,
    ArmRPitch: -8, ArmLPitch: -8, ArmRSpread: -8, ArmLSpread: 8,
    ShoulderLOffset: new THREE.Vector3(), ShoulderROffset: new THREE.Vector3(),
    ElbowR: 22, ElbowL: 22,
    WristR: 0, WristL: 0, TwistR: 0, TwistL: 0,
    LegRPitch: 0, LegLPitch: 0,
    LegRSpread: 6, LegLSpread: 6,
    KneeR: 10, KneeL: 10,
    Fall: 0, LegsExact: false,
    FootPitchR: 0, FootPitchL: 0,
  };
}

/** 歩行タイミングを計算しながらフェーズ別の基本姿勢を組み立てる（C# の BuildPhasePose）。 */
export interface PoseInput {
  phase: EnemyPhase;
  speed: number;
  height: number;
  dt: number;
  /** 予備動作の進み（0..1）と攻撃の種類。 */
  windup: number;
  attack: AttackId;
  /** 硬直中の振り抜き経過秒。-1 なら振り抜きなし。 */
  swingTime: number;
  /** 怯みの経過秒・残り割合・重さ。 */
  staggerElapsed: number;
  staggerProgress: number;
  staggerWeight: number;
  /** 探索用の乱数（呼吸の位相）。 */
  random: number;
  time: number;
  /** 彼女への近さ（1 = 間合い内、0 = 遠い）。遠い敵は警戒姿勢を解き、腕を下ろす。省略時は 1（従来どおり常に警戒）。 */
  menace?: number;
}

/** 歩行の状態（位相・進んだ距離・向き・呼吸の位相）。呼び出し側が保持する。 */
export interface FigureMotion {
  walkDist: number;
  walkPhase: number;
  walkDirX: number;
  walkDirY: number;
  idlePhase: number;
  deadProgress: number;
  speed: number;
  lastPosition: THREE.Vector3 | null;
}

export function newFigureMotion(): FigureMotion {
  return {
    walkDist: 0, walkPhase: 0, walkDirX: 0, walkDirY: 1,
    idlePhase: -1, deadProgress: 0, speed: 0, lastPosition: null,
  };
}

/**
 * 位置の差分から歩行の速さ・位相・向きを求める（C# の TickMotion）。
 * フレームレートに依らない係数を使う。
 */
export function tickMotion(motion: FigureMotion, position: THREE.Vector3, dt: number, yaw: number): void {
  if (motion.lastPosition === null) { motion.lastPosition = position.clone(); return; }
  const delta = position.clone().sub(motion.lastPosition);
  motion.lastPosition = position.clone();
  const flat = new THREE.Vector3(delta.x, 0, delta.z);
  const speedBlend = 1 - Math.exp(-15 * dt);
  // 直前の速さ。動き出した 1 フレーム目は speed が跳ね上がるので、それを見る前に覚えておく。
  const wasSpeed = motion.speed;
  motion.speed = lerp(motion.speed, flat.length() / Math.max(1e-6, dt), speedBlend);
  motion.walkDist += flat.length();
  if (flat.lengthSq() > 1e-8) {
    // 体から見た進行方向（yaw を引く）。右 = +X、前 = +Z。
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const localX = flat.x * c - flat.z * s;
    const localZ = flat.x * s + flat.z * c;
    const len = Math.hypot(localX, localZ) || 1;
    const wantX = localX / len, wantY = localZ / len;
    // 向きは角度で混ぜる。成分ごとに lerp してから正規化すると、真逆へ歩き出したときに
    // 単位ベクトルのまま戻ってきてしまい符号が永久に反転しない（後退で接地足が体の 2 倍速で滑る）。
    // 立ち止まりから動き出したときは瞬時に合わせる。混ぜると向きが定まるまで足が滑るため。
    const blend = wasSpeed < 0.3 ? 1 : Mathf.clamp01(1 - Math.exp(-12 * dt));
    const from = Math.atan2(motion.walkDirY, motion.walkDirX);
    const to = Math.atan2(wantY, wantX);
    const turn = Math.atan2(Math.sin(to - from), Math.cos(to - from));
    const ang = from + turn * blend;
    motion.walkDirX = Math.cos(ang);
    motion.walkDirY = Math.sin(ang);
  }
}

/** この関数の結果を applyPose に渡す。 */
export function buildPhasePose(pose: PoseTarget, input: PoseInput, motion: FigureMotion): void {
  const { phase, speed, height: h, dt } = input;
  const restY = h * 0.515;
  switch (phase) {
    case EnemyPhase.Chase:
    case EnemyPhase.Strafe: {
      const amp = clamp(speed / 1.2, 0, 1);
      const reach = walkReach(speed);
      const jog = jogAmount(speed);
      const duty = walkDutyFor(speed);
      const dirX = motion.walkDirX, dirY = motion.walkDirY;
      const latness = Math.abs(dirX), fwdness = Math.abs(dirY);
      const reachEff = lerp(reach, reach * 0.55, latness);
      const cycle = 2 * reachEff / duty;
      let u = cycle > 0.01 ? Mathf.repeat(motion.walkDist / cycle, 1) : 0;
      if (speed < 0.15 && cycle > 0.01 && u > duty) {
        motion.walkDist += 0.35 * dt;
        u = Mathf.repeat(motion.walkDist / cycle, 1);
      }
      if (cycle > 0.01) motion.walkDist = Mathf.repeat(motion.walkDist, cycle);
      motion.walkPhase = u;

      const bob = lerp(0.008, 0.020, jog);
      // 歩行中は腰を少し落とす。高いままだと脚が伸びきり、膝の屈伸が出ない。
      const hipBase = h * lerp(0.452, 0.433, jog) + bob * Math.cos(4 * Math.PI * u);
      pose.HipsY = hipBase + h * 0.030;
      // 足の上げ高さ: 大きいほど遊脚の膝が深く折れる（小さいと脚が棒のまま滑るように見える）。
      const liftHeight = lerp(0.15, 0.24, jog);
      const R = footPath(u, reachEff, duty, liftHeight);
      const L = footPath(Mathf.repeat(u + 0.5, 1), reachEff, duty, liftHeight);

      // 足首の关节: 接地中は足裏を床に水平に保ち（脛の前傾を打ち消す）、
      // 遊脚では蹴り出し直後に爪先を下げ、着地前に踵から入るように背屈させる。
      // 足首が固定だと脛の向きに足が引きずられて爪先立ちの人形に見える。
      const footPitchFor = (uu: number, sweep: number): number => {
        void sweep;
        // 脛の傾きの打ち消しは IK 側で行う。ここでは歩行周期の底屈/背屈だけを返す。
        if (uu < duty) return 0;
        const a = (uu - duty) / Math.max(0.01, 1 - duty);
        // 蹴り出しの底屈は足が持ち上がってから入れる。離地直後に全開だと
        // 足首が床近くにある間に爪先が下を向き、床へめり込む。
        const toeOff = 22 * smooth(a / 0.18) * Math.max(0, 1 - a / 0.45);
        const heelIn = -12 * smooth((a - 0.55) / 0.45);
        return toeOff + heelIn;
      };
      pose.FootPitchR = footPitchFor(u, R.sweep);
      pose.FootPitchL = footPitchFor(Mathf.repeat(u + 0.5, 1), L.sweep);

      pose.HipsX = Math.cos(2 * Math.PI * (u - 0.30)) * h * 0.016 * amp;
      pose.TorsoRoll = -dirX * 4.5 * amp;
      // 足首の目標（腰から見たローカル）。applyPose で IK の目標に使う。
      pose.legTargetR = new THREE.Vector3(dirX * R.sweep, R.lift - hipBase, dirY * R.sweep);
      pose.legTargetL = new THREE.Vector3(dirX * L.sweep, L.lift - hipBase, dirY * L.sweep);
      pose.LegsExact = true;

      const s = -Math.cos(2 * Math.PI * u);
      const swing = lerp(22, 34, jog);
      pose.ArmRPitch = -s * swing * amp * fwdness;
      pose.ArmLPitch = s * swing * amp * fwdness;
      pose.ArmRSpread = -8 - s * 6 * amp * latness;
      pose.ArmLSpread = 8 - s * 6 * amp * latness;
      // 歩行中の肘は軽く曲がる程度。深く曲がっていると腕が常に前へ掲げているように見える。
      const elbowBase = lerp(14, 42, jog * fwdness);
      pose.ElbowR = elbowBase + Math.abs(s) * 8 * (0.35 + 0.65 * fwdness);
      pose.ElbowL = elbowBase + Math.abs(s) * 8 * (0.35 + 0.65 * fwdness);
      pose.TorsoPitch = 5 * amp * (dirY >= 0 ? dirY : dirY * 0.45);
      pose.TorsoYaw = s * lerp(4, 7, jog) * amp;

      const guard = clamp(1 - amp * 2, 0, 1);
      if (guard > 0) {
        // 立ち止まりは脚を真っ直ぐにする。Knee=10 のままだと、すねが前へ出て膝が前折れに見える。
        pose.KneeR = 0;
        pose.KneeL = 0;
        // 警戒の腕上げは間合いの近さに比例させる。遠くで待つ敵まで腕を前へ突き出していると、
        // 常時ゾンビのような姿勢に見える（間合いに入った敵だけが構える）。
        // 構えは腕を水平に突き出すのではなく、肘を曲げて腰の前に手を保つ程度にする。
        // 水平に突き出すとゾンビのように見える。
        const menace = input.menace ?? 1;
        const g2 = guard * menace;
        pose.ArmRPitch += -8 * g2;
        pose.ElbowR += 46 * g2;
        pose.ArmLPitch += -5 * g2;
        pose.ElbowL += 36 * g2;
        pose.TorsoPitch += 3 * g2;
        pose.TorsoYaw += -6 * g2;
        if (motion.idlePhase < 0) motion.idlePhase = input.random * 6.283;
        const idle = input.time * 1.6 + motion.idlePhase;
        const breath = Math.sin(idle) * guard;
        pose.TorsoPitch += breath * 1.6;
        pose.TorsoYaw += Math.sin(idle * 0.37) * 2.6 * guard;
        pose.HipsY += breath * 0.006;
        pose.ArmRPitch += breath * 2.2;
        pose.ArmLPitch += breath * 2.2;
        pose.ElbowR += breath * 3.0;
        pose.ElbowL += breath * 3.0;
        // 呼吸に合わせた頭のわずかな上下。静止画の連なりに見えないように。
        pose.HeadPitch += breath * 1.5;
      }
      break;
    }
    case EnemyPhase.Windup: {
      const t = input.windup;
      const attack = input.attack;
      const breakAttack = attack === AttackId.Break;
      const pull = 0.55;
      const x = clamp(t / pull, 0, 1);
      const k = 1 - (1 - x) * (1 - x);
      pose.ArmRPitch = lerp(-8, Cock.Arm(attack), k);
      pose.ElbowR = lerp(22, Cock.Elbow(attack), k);
      pose.ArmRSpread = lerp(-8, -21, k);
      pose.ArmLSpread = lerp(8, breakAttack ? 17 : 11, k);
      const creep = clamp((t - pull) / Math.max(0.01, 1 - pull), 0, 1);
      pose.TorsoYaw = -lerp(0, Cock.Yaw(attack) * 1.35, k) - 3 * creep;
      pose.TorsoPitch = lerp(4, Cock.Pitch(attack), k);
      pose.HipsY = restY - 0.05 * k;
      pose.HipsZ = -0.035 * k;
      if (breakAttack) {
        pose.ArmLPitch = lerp(-8, 58, k);
        pose.ElbowL = lerp(22, 46, k);
      } else {
        pose.ArmLPitch = lerp(-8, -26, k);
        pose.ElbowL = lerp(22, 70, k);
      }
      pose.LegRPitch = lerp(0, 5, k);
      pose.LegLPitch = lerp(0, -6, k);
      pose.LegRSpread = lerp(6, 12, k);
      pose.LegLSpread = lerp(6, 12, k);
      // 膝は正が自然な屈曲。負だと逆関節気味に絡まって見える。
      pose.KneeR = lerp(10, 20, k);
      pose.KneeL = lerp(10, 22, k);
      const release = clamp((t - 0.88) / 0.12, 0, 1);
      if (release > 0) {
        pose.ArmRPitch = lerp(pose.ArmRPitch, Strike.Arm(attack), release);
        pose.ElbowR = lerp(pose.ElbowR, Strike.Elbow(attack), release);
        pose.ArmRSpread = lerp(pose.ArmRSpread, -12, release);
        pose.ArmLSpread = lerp(pose.ArmLSpread, breakAttack ? 9 : 7, release);
        pose.TorsoYaw = lerp(pose.TorsoYaw, Strike.Yaw(attack), release);
        pose.TorsoPitch = lerp(pose.TorsoPitch, Strike.Pitch(attack), release);
        pose.HipsZ = lerp(pose.HipsZ, Strike.Hips(attack), release);
        pose.HeadPitch = lerp(pose.HeadPitch, 7, release);
      }
      break;
    }
    case EnemyPhase.Attack: {
      const attack = input.attack;
      const breakAttack = attack === AttackId.Break;
      pose.ArmRPitch = Strike.Arm(attack);
      pose.ElbowR = Strike.Elbow(attack);
      pose.ArmRSpread = -12;
      pose.ArmLSpread = breakAttack ? 9 : 7;
      pose.TorsoYaw = Strike.Yaw(attack);
      pose.TorsoPitch = Strike.Pitch(attack);
      pose.HeadPitch = 7;
      pose.HipsY = restY - 0.10;
      pose.HipsZ = Strike.Hips(attack);
      if (breakAttack) { pose.ArmLPitch = -70; pose.ElbowL = 10; }
      else { pose.ArmLPitch = -34; pose.ElbowL = 86; }
      pose.LegRPitch = 14; pose.LegLPitch = -10;
      pose.LegRSpread = 14; pose.LegLSpread = 14;
      // 踏み込みのランジ: 前脚の膝を曲げて体重を乗せる。膝は正が自然な屈曲。
      pose.KneeR = 24; pose.KneeL = 16;
      break;
    }
    case EnemyPhase.Recover: {
      let s = 0;
      const t = input.swingTime;
      if (t >= 0) {
        if (t < 0.055) s = smooth(t / 0.055);
        else if (t < 0.24) s = 1;
        else s = 1 - smooth((t - 0.24) / 0.18);
      }
      const attack = input.attack;
      const breakAttack = attack === AttackId.Break;
      pose.ArmRPitch = lerp(Cock.Arm(attack), Strike.Arm(attack), s);
      pose.ElbowR = lerp(Cock.Elbow(attack), Strike.Elbow(attack), s);
      pose.TorsoYaw = lerp(-Cock.Yaw(attack), Strike.Yaw(attack), s);
      pose.TorsoPitch = lerp(Cock.Pitch(attack), Strike.Pitch(attack), s);
      pose.HipsY = restY - lerp(0.05, 0.10, s);
      pose.HeadPitch = lerp(0, 7, s);
      pose.HipsZ = lerp(-0.02, Strike.Hips(attack), s);
      if (breakAttack) {
        pose.ArmLPitch = lerp(58, -70, s); pose.ElbowL = lerp(46, 10, s);
      } else {
        pose.ArmLPitch = lerp(-26, -34, s); pose.ElbowL = lerp(70, 86, s);
      }
      pose.LegRPitch = lerp(5, 14, s); pose.LegLPitch = lerp(-6, -10, s);
      pose.LegRSpread = lerp(12, 14, s); pose.LegLSpread = lerp(12, 14, s);
      pose.KneeR = lerp(20, 24, s); pose.KneeL = lerp(22, 16, s);
      break;
    }
    case EnemyPhase.Stagger: {
      const e = input.staggerElapsed;
      const w = clamp(input.staggerProgress, 0, 1);
      const heaviness = input.staggerWeight;
      const lagHead = clamp((e - 0.05) / 0.05, 0, 1);
      const lagArm = clamp((e - 0.08) / 0.09, 0, 1);
      const back = 31 * w * heaviness;
      const settle = Math.sin(e * 16) * Math.exp(-e * 7);
      pose.TorsoPitch = 4 - back - 4 * settle;
      pose.TorsoYaw = (26 * w + 7 * settle) * heaviness * 0.8;
      pose.HeadPitch = 2 - back * 0.72 * lagHead + 4 * settle;
      pose.ArmRPitch = 24 + 34 * w * lagArm * heaviness * 0.7;
      pose.ArmLPitch = 24 + 16 * w * lagArm;
      pose.ElbowR = 46 - 18 * w;
      pose.ElbowL = 40 - 8 * w;
      pose.HipsY = restY - 0.03 - 0.06 * w * heaviness;
      pose.HipsZ = -0.03 - 0.12 * w * heaviness;
      pose.LegLPitch = -11 * w;
      pose.LegRPitch = 13 * w;
      pose.KneeL = 10 + 8 * w;
      pose.KneeR = 10 + 20 * w * heaviness * 0.7;
      if (heaviness >= 1.6) {
        const fold = smooth(clamp((e - 0.14) / 0.14, 0, 1)) * clamp(1 - (e - 0.34) / 0.26, 0, 1);
        pose.TorsoPitch += 24 * fold;
        pose.TorsoYaw += -10 * fold;
        pose.HeadPitch += 8 * fold;
        pose.HipsY -= 0.05 * fold;
        pose.KneeR += 12 * fold;
        pose.ArmRPitch += -12 * fold;
        pose.ArmLPitch += -10 * fold;
        pose.ElbowR += 8 * fold;
        pose.ElbowL += 6 * fold;
      }
      break;
    }
    case EnemyPhase.Dead: {
      motion.deadProgress = clamp(motion.deadProgress + dt / 0.5, 0, 1);
      const p = smooth(motion.deadProgress);
      const buckle = Math.sin(motion.deadProgress * Math.PI);
      pose.Fall = -84;
      pose.HipsY = lerp(restY, restY * 0.35, p);
      pose.ArmRPitch = 12 - 26 * buckle;
      pose.ArmLPitch = 12 - 24 * buckle;
      pose.ElbowR = 16 + 26 * buckle;
      pose.ElbowL = 16 + 24 * buckle;
      pose.LegRPitch = -8 - 14 * buckle;
      pose.LegLPitch = -8 - 12 * buckle;
      pose.KneeR = 12 + 66 * buckle;
      pose.KneeL = 12 + 60 * buckle;
      break;
    }
    default: break;
  }
}

/** 補間後の現在値（C# の _hipsY などのフィールド）。 */
export interface EnemyPoseState {
  hipsY: number; hipsZ: number; hipsX: number;
  torsoPitch: number; torsoRoll: number; torsoYaw: number; headPitch: number;
  armRPitch: number; armLPitch: number; armRSpread: number; armLSpread: number;
  shoulderROffset: THREE.Vector3; shoulderLOffset: THREE.Vector3;
  elbowRAngle: number; elbowLAngle: number;
  wristRBend: number; wristLBend: number; wristRTwist: number; wristLTwist: number;
  legRPitch: number; legLPitch: number; legRSpread: number; legLSpread: number; kneeRAngle: number; kneeLAngle: number;
  /**
   * 足 IK に実際へ渡した足の目標（腰から見たローカル）。脚は LegsExact のとき補間されないので、
   * 歩行の遊脚や段の切り替わりで足首が 1 コマ 0.3〜0.46m 飛ぶ（実測 idle #69 / haul #73）。
   * ここで速度を制限して、飛ばずに運ぶ。
   */
  legTargetR: THREE.Vector3 | null; legTargetL: THREE.Vector3 | null;
  /** 足の目標を動かす速さの上限（m/秒）。 */
  legTargetSpeed: number;
  fallAngle: number;
}

export function newEnemyPoseState(height = 1.75): EnemyPoseState {
  return {
    hipsY: height * 0.515, hipsZ: 0, hipsX: 0,
    torsoPitch: 0, torsoRoll: 0, torsoYaw: 0, headPitch: 0,
    armRPitch: -8, armLPitch: -8, armRSpread: -8, armLSpread: 8,
    shoulderROffset: new THREE.Vector3(), shoulderLOffset: new THREE.Vector3(),
    elbowRAngle: 22, elbowLAngle: 22,
    wristRBend: 0, wristLBend: 0, wristRTwist: 0, wristLTwist: 0,
    legRPitch: 0, legLPitch: 0, legRSpread: 6, legLSpread: 6, kneeRAngle: 10, kneeLAngle: 10,
    legTargetR: null, legTargetL: null, legTargetSpeed: 3.0,
    fallAngle: 0,
  };
}

/** 目標点へ最大 maxStep だけ近づける（足の目標の速度制限）。 */
function approachPoint(cur: THREE.Vector3 | null | undefined, target: THREE.Vector3 | null | undefined, maxStep: number): THREE.Vector3 | null {
  if (!target) return null;
  if (!cur) return target.clone();
  const dx = target.x - cur.x, dy = target.y - cur.y, dz = target.z - cur.z;
  const d = Math.hypot(dx, dy, dz);
  if (d <= maxStep || !Number.isFinite(maxStep)) return target.clone();
  const k = maxStep / d;
  return new THREE.Vector3(cur.x + dx * k, cur.y + dy * k, cur.z + dz * k);
}

const deg = (d: number) => d * Math.PI / 180;
const setEuler = (o: THREE.Object3D, x: number, y: number, z: number) => {
  o.rotation.set(deg(x), deg(y), deg(z));
};

/**
 * 目標姿勢を関節へ流し込む（C# の ApplyPoseTarget の内、拘束・IK を除く部分）。
 * 補間は exp(-14*dt)、倒れは死亡時 exp(-4*dt)（C# どおり）。
 */
export function applyPhasePose(joints: EnemyJoints, pose: PoseTarget, state: EnemyPoseState,
  input: PoseInput & { instant?: boolean; isTagFacePunch?: boolean }, dt: number): void {
  const instant = input.instant === true;
  const k2 = instant ? 1 : 1 - Math.exp(-14 * dt);
  state.hipsY = lerp(state.hipsY, pose.HipsY, k2);
  state.hipsZ = lerp(state.hipsZ, pose.HipsZ, k2);
  state.hipsX = lerp(state.hipsX, pose.HipsX, k2);
  state.torsoPitch = lerp(state.torsoPitch, pose.TorsoPitch, k2);
  state.torsoRoll = lerp(state.torsoRoll, pose.TorsoRoll, k2);
  state.torsoYaw = lerp(state.torsoYaw, pose.TorsoYaw, k2);
  state.headPitch = lerp(state.headPitch, pose.HeadPitch, k2);
  state.armRPitch = lerp(state.armRPitch, pose.ArmRPitch, k2);
  state.armLPitch = lerp(state.armLPitch, pose.ArmLPitch, k2);
  state.armRSpread = lerp(state.armRSpread, pose.ArmRSpread, k2);
  state.armLSpread = lerp(state.armLSpread, pose.ArmLSpread, k2);
  state.shoulderROffset.copy(lerpV(state.shoulderROffset, pose.ShoulderROffset, k2));
  state.shoulderLOffset.copy(lerpV(state.shoulderLOffset, pose.ShoulderLOffset, k2));
  state.elbowRAngle = lerp(state.elbowRAngle, pose.ElbowR, k2);
  state.elbowLAngle = lerp(state.elbowLAngle, pose.ElbowL, k2);
  state.wristRBend = lerp(state.wristRBend, pose.WristR, k2);
  state.wristLBend = lerp(state.wristLBend, pose.WristL, k2);
  state.wristRTwist = lerp(state.wristRTwist, pose.TwistR, k2);
  state.wristLTwist = lerp(state.wristLTwist, pose.TwistL, k2);
  const legK = pose.LegsExact ? 0 : k2;
  state.legRPitch = lerp(state.legRPitch, pose.LegRPitch, legK);
  state.legRSpread = lerp(state.legRSpread, pose.LegRSpread, legK);
  state.legLSpread = lerp(state.legLSpread, pose.LegLSpread, legK);
  state.legLPitch = lerp(state.legLPitch, pose.LegLPitch, legK);
  state.kneeRAngle = lerp(state.kneeRAngle, pose.KneeR, legK);
  state.kneeLAngle = lerp(state.kneeLAngle, pose.KneeL, legK);
  // 足の目標は脚の IK に直接使われる（LegsExact のとき補間されない）。速さの上限を掛けて運ぶ。
  const legStep = instant ? Infinity : Math.max(1e-6, state.legTargetSpeed * dt);
  state.legTargetR = approachPoint(state.legTargetR, pose.legTargetR, legStep);
  state.legTargetL = approachPoint(state.legTargetL, pose.legTargetL, legStep);
  const fallK = instant ? 1 : input.phase === EnemyPhase.Dead ? 1 - Math.exp(-4 * dt) : k2;
  state.fallAngle = lerp(state.fallAngle, pose.Fall, fallK);

  const d = figureDimensions(input.height);
  joints.hips.position.set(state.hipsX, state.hipsY, state.hipsZ);
  setEuler(joints.hips, 0, state.torsoYaw * 0.45, 0);
  setEuler(joints.chest, -state.torsoPitch, state.torsoYaw * 0.55, state.torsoRoll);
  const headCounterYaw = input.isTagFacePunch === true ? 0.90 : 0.25;
  setEuler(joints.head, -state.headPitch * 0.5, -state.torsoYaw * headCounterYaw, 0);
  joints.shoulderR.position.set(d.shoulderX + state.shoulderROffset.x,
    d.shoulderY + state.shoulderROffset.y, state.shoulderROffset.z);
  joints.shoulderL.position.set(-d.shoulderX + state.shoulderLOffset.x,
    d.shoulderY + state.shoulderLOffset.y, state.shoulderLOffset.z);
  setEuler(joints.shoulderR, state.armRPitch, 0, state.armRSpread);
  setEuler(joints.shoulderL, state.armLPitch, 0, state.armLSpread);
  setEuler(joints.elbowR, -state.elbowRAngle, 0, 0);
  setEuler(joints.elbowL, -state.elbowLAngle, 0, 0);
  setEuler(joints.wristR, state.wristRBend, state.wristRTwist, 0);
  setEuler(joints.wristL, state.wristLBend, state.wristLTwist, 0);
  setEuler(joints.hipR, state.legRPitch, 0, state.legRSpread);
  setEuler(joints.hipL, state.legLPitch, 0, -state.legLSpread);
  setEuler(joints.kneeR, state.kneeRAngle, 0, 0);
  setEuler(joints.kneeL, state.kneeLAngle, 0, 0);
  setEuler(joints.ankleR, 0, 0, 0);
  setEuler(joints.ankleL, 0, 0, 0);

  // 倒れる: 根元を回す（床合わせは C# の ApplyFloorClamp を次の段で足す）
  joints.root.position.set(0, 0, 0);
  setEuler(joints.root, state.fallAngle, 0, 0);
}

// lerpV をここでも使う（import を増やさずローカルに定義）
function lerpV(a: THREE.Vector3, b: THREE.Vector3, t: number): THREE.Vector3 {
  return a.clone().lerp(b, Mathf.clamp01(t));
}
