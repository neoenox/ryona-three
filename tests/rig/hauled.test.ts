// Hauled（引きずり起こしの姿勢）の移植のテスト。期待値は CharacterAnimator.Hauled.cs の式・定数から出した。
import { describe, expect, test } from 'vitest';
import { LaunchOptions } from '../../src/game/launchOptions';
import { PlayerStats } from '../../src/game/playerStats';
import { CharacterAnimator } from '../../src/rig/characterAnimator';
import { HaulView, applyHaulDaze, lerpPose, poseHauled, proneHauledArmDirections } from '../../src/rig/hauled';
import { zeroPose } from '../../src/rig/poseValues';
import { angleBetween, v3 } from '../../src/unity/math';
import { UTransform } from '../../src/unity/transform';
import { buildSkeleton } from './skeleton';

const haul = (o: Partial<HaulView> = {}): HaulView =>
  ({ posesHer: true, lift: 0, grabbedLeftSide: false, yank: 0, strugglePulse: 0, ...o });

function setup() {
  const sk = buildSkeleton();
  const stats = new PlayerStats(new LaunchOptions([]));
  const anim = new CharacterAnimator({ rig: sk.rig, model: UTransform.of(sk.root), stats });
  anim.lateUpdate({ time: 0.1, deltaTime: 1 / 60 });
  return anim;
}

describe('PoseHauled', () => {
  test('持ち上がりきると、腕は脇の下の前腕に押し上げられて垂れる（左 0.66,−0.70 / 右は X 反転）', () => {
    const p = poseHauled(setup(), haul({ lift: 1 }));
    expect(p.ArmLUpper.x).toBeCloseTo(0.66, 5);
    expect(p.ArmLUpper.y).toBeCloseTo(-0.70, 5);
    expect(p.ArmRUpper.x).toBeCloseTo(-0.66, 5);
    expect(p.ArmLFore.y).toBeCloseTo(-0.95, 5);
    expect(p.Grip).toBeCloseTo(0.55, 5); // 脱力した手はゆるく曲がる。開きっぱなしはマネキンに見えるため変更
  });

  test('持ち上がりきると肘が曲がり、手は真っ直ぐ下ろした旧ポーズより体側（腿の前）へ寄る', () => {
    const a = setup();
    const p = poseHauled(a, haul({ lift: 1 }));
    const R = a.rig;
    const upperLen = R.LUpperArm!.position.distanceTo(R.LLowerArm!.position);
    const foreLen = R.LLowerArm!.position.distanceTo(R.LHand!.position);
    // armDirection は x を「外へ」の大きさとして使うので、手の横位置は |x| で測る。
    const outward = (s: typeof p.ArmLUpper) => v3(Math.abs(s.x), s.y, s.z).normalize();
    const wrist = (fore: typeof p.ArmLFore) =>
      outward(p.ArmLUpper).multiplyScalar(upperLen).add(outward(fore).multiplyScalar(foreLen));
    const bent = wrist(p.ArmLFore);
    const straight = wrist(v3(0.22, -0.95, 0.16)); // 旧ポーズ（前腕を真っ直ぐ下ろす）
    expect(angleBetween(p.ArmLUpper, p.ArmLFore)).toBeGreaterThan(30); // 肘が曲がっている
    expect(bent.x).toBeLessThan(straight.x - 0.02); // 手首が体の中心線へ寄る
    expect(bent.z).toBeGreaterThan(straight.z + 0.02); // 腿の前へ回り込む
    // 右も鏡像で同じ（前腕が外へ突っ張らず、体の前へ巻き込まれる）
    expect(angleBetween(p.ArmRUpper, p.ArmRFore)).toBeGreaterThan(30);
    expect(p.ArmRFore.x).toBeCloseTo(-p.ArmLFore.x, 5);
  });

  test('横へ転がらず真っ直ぐ起こされる（LaySide 0）。立つまでに腰が床から上がる', () => {
    const a = setup();
    const lo = poseHauled(a, haul({ lift: 0.05 }));
    const hi = poseHauled(a, haul({ lift: 1 }));
    expect(lo.LaySide).toBe(0);
    expect(hi.LayAngle).toBeGreaterThan(lo.LayAngle + 80); // 寝た角度（−92°）から 0° へ
  });

  test('ぐいっと引かれた瞬間（yank）は頭が後ろへ残る（−12°）', () => {
    const a = setup();
    const calm = poseHauled(a, haul({ lift: 0.4 }));
    const yank = poseHauled(a, haul({ lift: 0.4, yank: 1 }));
    expect(calm.HeadPitch - yank.HeadPitch).toBeCloseTo(12, 5);
  });

  test('掴まれた側で首が傾く（左なら +、右なら −。9° × lift）', () => {
    const a = setup();
    expect(poseHauled(a, haul({ lift: 1, grabbedLeftSide: true })).HeadRoll).toBeCloseTo(9, 5);
    expect(poseHauled(a, haul({ lift: 1, grabbedLeftSide: false })).HeadRoll).toBeCloseTo(-9, 5);
  });

  test('引き上げの途中は足が引きずられて遅れる。連打のもがきで肩と首が振れる', () => {
    const a = setup();
    const mid = poseHauled(a, haul({ lift: 0.5 }));
    expect(mid.FootL.z - a.poseGetUp(0.5).FootL.z).toBeCloseTo(-0.08, 5); // sin(π·0.5) · 0.08
    expect(mid.FootR.z - a.poseGetUp(0.5).FootR.z).toBeCloseTo(-0.08 * 0.85, 5);
    const still = poseHauled(a, haul({ lift: 0.5 }));
    const fight = poseHauled(a, haul({ lift: 0.5, strugglePulse: 1 }));
    expect(fight.HipsOffset.y).toBeCloseTo(still.HipsOffset.y - 0.02, 5);
    expect(Math.abs(fight.TorsoYaw - still.TorsoYaw)).toBeLessThanOrEqual(10 + 1e-6);
  });
});

describe('うつ伏せの引き起こしの腕 / 引き起こし直後の拘束 / LerpPose', () => {
  const fwd = v3(0, 0, 1), left = v3(-1, 0, 0), up = v3(0, 1, 0);

  test('引き上げ前は床へ伸ばした腕、持ち上がると体の脇へ垂れる（どちらも単位ベクトル）', () => {
    const lo = proneHauledArmDirections(haul({ lift: 0 }), 0, fwd, left, up);
    const hi = proneHauledArmDirections(haul({ lift: 1 }), 0, fwd, left, up);
    expect(lo.upperL.z).toBeGreaterThan(0.8); // 頭の先へ
    expect(hi.upperL.y).toBeLessThan(-0.6); // 下へ垂れる
    for (const v of [lo.upperL, lo.foreR, hi.upperR, hi.foreL]) expect(v.length()).toBeCloseTo(1, 5);
  });

  test('持ち上がると肘が曲がり、前腕が体の内側（腿の前）へ巻き込まれる', () => {
    const d = proneHauledArmDirections(haul({ lift: 1 }), 0, fwd, left, up);
    expect(angleBetween(d.upperL, d.foreL)).toBeGreaterThan(30);
    expect(angleBetween(d.upperR, d.foreR)).toBeGreaterThan(30);
    expect(d.foreL.dot(left)).toBeLessThan(0); // 左前腕は胴の内側へ
    expect(d.foreR.dot(left)).toBeGreaterThan(0); // 右前腕も内側へ
    expect(d.foreL.dot(fwd)).toBeGreaterThan(0.2); // 手は体の前
  });

  test('もがくと二の腕が前へ振れる（strugglePulse）', () => {
    const calm = proneHauledArmDirections(haul({ lift: 1 }), 0.01, fwd, left, up);
    const fight = proneHauledArmDirections(haul({ lift: 1, strugglePulse: 1 }), 0.01, fwd, left, up);
    expect(fight.upperL.z).toBeGreaterThan(calm.upperL.z);
  });

  test('HaulDaze: 腕を 0.85 の割合で下ろし、上体を 12°・首を 14° へ寄せる', () => {
    const p = zeroPose();
    p.ArmLUpper = v3(1, 0, 0);
    applyHaulDaze(p);
    expect(p.ArmLUpper.x).toBeCloseTo(0.15 * 1 + 0.85 * 0.18, 5);
    expect(p.ArmLUpper.y).toBeCloseTo(0.85 * -0.96, 5);
    expect(p.TorsoPitch).toBeCloseTo(7.2, 5);
    expect(p.HeadPitch).toBeCloseTo(8.4, 5);
  });

  test('LerpPose: 端は元の値そのまま、中間は各値の線形補間', () => {
    const a = zeroPose(), b = zeroPose();
    b.TorsoPitch = 20; b.FootL = v3(1, 2, 3);
    expect(lerpPose(a, b, 0)).toBe(a);
    expect(lerpPose(a, b, 1)).toBe(b);
    const m = lerpPose(a, b, 0.25);
    expect(m.TorsoPitch).toBeCloseTo(5, 5);
    expect(m.FootL.y).toBeCloseTo(0.5, 5);
  });

  test('haul が無い（null）ときは引き起こし姿勢にならない', () => {
    expect(setup().hauledNow).toBe(false);
  });
});
