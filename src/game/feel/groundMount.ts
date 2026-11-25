// Feel/GroundMountAttack.cs の移植（状態機械と姿勢用の純粋な値）。
// カメラ候補の全探索（FaceVisibility 依存、約 600 行）はここでは扱わない。
import { Mathf } from '../../unity/math';

/** 馬乗りの段階（C# の GroundMountAttack.Beat）。 */
export enum MountBeat {
  Idle = 0, Approach = 1, Mount = 2, Roll = 3,
  Windup = 4, Strike = 5, Recover = 6, Dismount = 7,
}

export const MaxPunches = 5;
export const EscapeInputs = 6;
export const RemountDelay = 2.5;
export const FeetRadius = 1.02;
export const ResettleSeconds = 0.18;
export const OverlapLift = 0.31;
export const MountMaxElevation = 60;
export const MountMinLens = 0.5;
export const MountSelectLens = 0.62;
export const MountMinFaceSize = 0.04;

/** 馬乗りの状態（C# のフィールド）。 */
export interface GroundMountState {
  stage: MountBeat;
  elapsed: number;
  duration: number;
  approachDistance: number;
  approachTravel: number;
  punches: number;
  struggles: number;
  reactionAge: number;
  side: number;
  escaped: boolean;
  downIsForward: boolean;
  attackerPresent: boolean;
  haulActive: boolean;
}

export function newGroundMountState(): GroundMountState {
  return {
    stage: MountBeat.Idle, elapsed: 0, duration: 0,
    approachDistance: 0, approachTravel: 0,
    punches: 0, struggles: 0, reactionAge: Infinity,
    side: 1, escaped: false, downIsForward: false,
    attackerPresent: false, haulActive: false,
  };
}

/** 進行度（C# の Progress）。 */
export function progress(s: GroundMountState): number {
  if (s.stage === MountBeat.Approach) {
    return s.approachDistance > 0 ? Mathf.inverseLerp(0, s.approachDistance, s.approachTravel) : 0;
  }
  return s.duration > 0 ? Mathf.clamp01(s.elapsed / s.duration) : 0;
}

/** 起き上がりを止めているか（MountBlocksGetUp）。 */
export function blocksGetUp(s: GroundMountState): boolean {
  return (s.attackerPresent && s.stage >= MountBeat.Mount) || s.haulActive;
}

/** 彼女の恐怖（C# の Fear）。 */
export function fear(s: GroundMountState): number {
  const p = progress(s);
  switch (s.stage) {
    case MountBeat.Mount: return s.downIsForward ? 0 : Mathf.smoothStep(0, 1, p);
    case MountBeat.Windup:
    case MountBeat.Strike:
    case MountBeat.Recover: return 1;
    case MountBeat.Dismount: return 1 - Mathf.smoothStep(0, 1, p);
    default: return 0;
  }
}

/** 段階内の位相（C# の RollPhase）。 */
export function rollPhase(s: GroundMountState, start: number, end: number): number {
  return Mathf.smoothStep(0, 1, Mathf.inverseLerp(start, end, progress(s)));
}

/** 肩を返す量・ロールの進み。 */
export function shoulderRoll(s: GroundMountState): number { return rollPhase(s, 0.20, 0.77); }
export function rollProgress(s: GroundMountState): number {
  return Math.pow(rollPhase(s, 0.28, 0.92), 1.50);
}

/** 疲労（0..1）。 */
export function mountFatigue(s: GroundMountState): number {
  return Mathf.clamp01(s.punches / MaxPunches);
}

/** 反動の山（C# の Recoil）。 */
export function recoil(s: GroundMountState, start: number, peak: number, end: number): number {
  const t = s.reactionAge;
  const rise = Mathf.smoothStep(0, 1, Mathf.inverseLerp(start, peak, t));
  return rise * (1 - Mathf.smoothStep(0, 1, Mathf.inverseLerp(peak, end, t)));
}

function recoilScale(s: GroundMountState): number { return Mathf.lerp(1, 1.25, mountFatigue(s)); }

/** 各部位の反動（C# の HeadRecoil / TorsoRecoil / ...）。 */
export function headRecoil(s: GroundMountState, lastWasLeftPunch: boolean): number {
  return (lastWasLeftPunch ? recoil(s, -0.012, 0.058, 0.24) : recoil(s, -0.018, 0.036, 0.22)) * recoilScale(s);
}
export function torsoRecoil(s: GroundMountState): number {
  return recoil(s, 0.010, 0.073, 0.28) * recoilScale(s);
}
export function armRecoil(s: GroundMountState): number { return recoil(s, -0.052, 0.10, 0.30); }
export function legRecoil(s: GroundMountState): number { return recoil(s, 0.044, 0.118, 0.33); }

/** 溜め・打ち込み（C# の Cock / Drive）。 */
export function cock(s: GroundMountState): number {
  switch (s.stage) {
    case MountBeat.Windup: return Mathf.smoothStep(0, 1, progress(s));
    case MountBeat.Strike: return 1 - drive(s);
    default: return 0;
  }
}
export function drive(s: GroundMountState): number {
  switch (s.stage) {
    case MountBeat.Strike: return Mathf.smoothStep(0, 1, progress(s));
    case MountBeat.Recover: return 1 - Mathf.smoothStep(0, 1, progress(s) / 0.80);
    default: return 0;
  }
}

/** 腕の振りかぶり（C# の ArmWindup / NextArmWindup）。 */
export function armWindup(s: GroundMountState): number {
  if (s.stage !== MountBeat.Windup) return 0;
  return Mathf.lerp(s.punches === 0 ? 0 : OverlapLift, 1, cock(s));
}
export function nextArmWindup(s: GroundMountState): number {
  if (s.stage !== MountBeat.Recover || s.punches + 1 >= MaxPunches) return 0;
  return OverlapLift * Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.35, 1, progress(s)));
}

/** 左フックのcentering（C# の LeftHookCentering）。 */
export function leftHookCentering(s: GroundMountState, leftPunch: boolean): number {
  if (!leftPunch) return 0;
  switch (s.stage) {
    case MountBeat.Windup: return cock(s);
    case MountBeat.Strike: return 1;
    case MountBeat.Recover: return 1 - Mathf.smoothStep(0, 1, progress(s));
    default: return 0;
  }
}

/** もがきの進み。 */
export function escapeProgress(s: GroundMountState): number { return s.struggles / EscapeInputs; }
/** 5 発食らって反応が抜けた（ノックアウト）。 */
export function isMountKnockedOut(s: GroundMountState): boolean {
  return s.punches >= MaxPunches && s.reactionAge > 0.22;
}
/** 今パンチを当てている瞬間。 */
export function isApplyingPunch(s: GroundMountState): boolean {
  return s.attackerPresent && s.stage === MountBeat.Strike && s.reactionAge === 0;
}
/** 左手で打つか（打数が偶数なら右）。 */
export function isLeftPunch(s: GroundMountState): boolean { return (s.punches & 1) !== 0; }
