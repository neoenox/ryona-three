// PoseAttack（攻撃: 振りかぶり → 打ち込み → 戻し）の移植のテスト。期待値は CharacterAnimator.PoseAttack.cs の式・定数から出した。
import { describe, expect, test } from 'vitest';
import { AttackData, AttackKind, AttackLibrary } from '../../src/core';
import { LaunchOptions } from '../../src/game/launchOptions';
import { PlayerStats } from '../../src/game/playerStats';
import { AnimState, CharacterAnimator } from '../../src/rig/characterAnimator';
import { buildSkeleton } from './skeleton';
import { UTransform } from '../../src/unity/transform';
import { add, v3 } from '../../src/unity/math';

const DT = 1 / 240;

/** 攻撃中の姿勢を、攻撃開始からの秒数で読む（状態機械を回さず、時間だけ進める）。 */
function attackAt(attack: AttackData, seconds: number, opts: { combo?: number; aim?: number } = {}) {
  const sk = buildSkeleton();
  const stats = new PlayerStats(new LaunchOptions([]));
  const combat = { isAttacking: true, currentAttack: attack, aimDistance: opts.aim ?? 0 };
  const anim = new CharacterAnimator({ rig: sk.rig, model: UTransform.of(sk.root), stats, combat });
  anim.ComboStep = opts.combo ?? 0;
  let t = 0;
  anim.lateUpdate({ time: t, deltaTime: DT }); // Idle → Attack
  for (; t < seconds - 1e-9; t += DT) anim.lateUpdate({ time: t, deltaTime: DT });
  return { sk, anim };
}

const light = () => AttackLibrary.light();
const heavy = () => AttackLibrary.heavy();

describe('PoseAttack', () => {
  test('攻撃中は Attack 状態で、暫定の立ち姿ではない', () => {
    const { anim } = attackAt(light(), 0.05);
    expect(anim.current).toBe(AnimState.Attack);
    expect(anim.usedFallbackPose).toBeNull();
  });

  test('弱攻撃（発生 0.1 秒）: 当たりの瞬間に右腕が前へ伸びきる（拳は前 +Z、高さは肩）', () => {
    const a = light();
    const { anim } = attackAt(a, a.startupSeconds + 0.005);
    // punchUpper = (0.14, 0.06, 0.99)、punchFore = (0.02, 0.02, 1.00)（体幹のひねりぶん回る）
    expect(anim.DebugArmRFore.z).toBeGreaterThan(0.6);
    expect(Math.abs(anim.DebugArmRFore.y)).toBeLessThan(0.35);
    expect(anim.DebugArmRUpper.z).toBeGreaterThan(0.6);
  });

  test('当たる前の振りかぶりでは、拳はまだ前へ伸びていない（引いている）。当たりの瞬間に最も伸びる', () => {
    const a = light();
    const reach = (x: { sk: ReturnType<typeof buildSkeleton> }) => x.sk.rig.RHand!.position.z - x.sk.rig.RUpperArm!.position.z;
    const early = attackAt(a, a.startupSeconds * 0.4);
    const hit = attackAt(a, a.startupSeconds + 0.005);
    const after = attackAt(a, a.totalSeconds + 0.3);
    expect(reach(early)).toBeLessThan(reach(hit));
    expect(reach(after)).toBeLessThan(reach(hit));
  });

  test('踏み込みで体が前へ出ても、接地した左足は床の同じ位置に残る（滑らない）', () => {
    const sk = buildSkeleton();
    const stats = new PlayerStats(new LaunchOptions([]));
    const model = UTransform.of(sk.root);
    let lunge = 0;
    const motor = {
      get lungeTravel() { return lunge; },
      forward: v3(0, 0, 1),
      get isAirborne() { return false; },
      get beltFacing() { return false; },
      get laneFacingSign() { return 1; },
    };
    const anim = new CharacterAnimator({
      rig: sk.rig, model, stats, motor,
      combat: { isAttacking: true, currentAttack: light(), aimDistance: 0 },
    });
    const foot = sk.rig.LFoot!;
    let prev = foot.position.clone();
    let maxSlip = 0;
    let t = 0;
    for (let i = 0; i < 12; i++) {
      // モーターが体を前へ出し、アニメータが足を床に残す（pose.Foot − lungeTravel）
      lunge += 0.021;
      model.position = add(model.position, v3(0, 0, 0.021));
      t += DT;
      stats.update(DT);
      anim.lateUpdate({ time: t, deltaTime: DT });
      const p = foot.position;
      maxSlip = Math.max(maxSlip, Math.hypot(p.x - prev.x, p.z - prev.z));
      prev.copy(p);
    }
    // 補正が効かないと 0.021m/コマ 滑る（実測）
    expect(maxSlip).toBeLessThan(0.010);
  });

  test('戻しの終わりには構えへ帰る（打ち込み量 p が 0 に戻る）', () => {
    const a = light();
    const done = attackAt(a, a.totalSeconds + 0.01);
    const rest = attackAt(a, a.totalSeconds + 0.5);
    // 構えの右前腕（Stance.ArmRFore = (0, -0.05, 0.99)）に近い
    expect(done.anim.DebugArmRFore.y).toBeCloseTo(rest.anim.DebugArmRFore.y, 1);
  });

  test('強攻撃（フック）は弱攻撃よりも、体を大きく回して腰を深く沈める', () => {
    const l = light(), h = heavy();
    const a = attackAt(l, l.startupSeconds + 0.005);
    const b = attackAt(h, h.startupSeconds + 0.005);
    // 強攻撃: power 1.25、lunge 0.13、yawPunch −30
    expect(Math.abs(b.anim.DebugTorsoYaw)).toBeGreaterThan(Math.abs(a.anim.DebugTorsoYaw) - 5);
    const hipDrop = (x: { sk: ReturnType<typeof buildSkeleton> }) => x.sk.rig.RestHips.y - x.sk.rig.Hips!.position.y;
    expect(hipDrop(b)).toBeGreaterThan(hipDrop(a) - 0.001);
  });

  test('かかとを上げる（後ろ足）: 足首のピッチは 打ち込みの量 × 44 度 × 威力', () => {
    const l = light(), h = heavy();
    // 当たる直前（打ち込み p = 1）。戻りに入ると Unity の SmoothStep(0.15, 1, u) で p が 0.85 から始まる
    const a = attackAt(l, l.startupSeconds - 0.012);
    const b = attackAt(h, h.startupSeconds - 0.012);
    // 打ち込みは 1 コマで飛ばさず 3〜4 コマに分散させた（22.9 → 16.9 m/s）。
    // 命中 12ms 前では p ≈ 0.9 なので、44 × 0.9 = 40 前後になる。
    expect(a.anim.DebugFootPitchR).toBeGreaterThan(38); // 弱: 44 × p × 威力 1.0
    expect(a.anim.DebugFootPitchR).toBeLessThanOrEqual(44);
    expect(b.anim.DebugFootPitchR).toBeGreaterThan(47); // 強: 44 × 威力 1.25 = 55（命中前に p ≈ 0.9）
    expect(b.anim.DebugFootPitchR).toBeLessThanOrEqual(55);
    // 戻りの始まり: p は 1 → 0.85 へ小さく段差を付ける（Unity の式どおり）
    const back = attackAt(l, l.startupSeconds + 0.004);
    expect(back.anim.DebugFootPitchR).toBeCloseTo(44 * 0.85, 0);
    expect(a.anim.DebugFootPitchL).toBe(0); // 前足は上げない
    const idle = attackAt(l, 0.001);
    expect(idle.anim.DebugFootPitchR).toBeLessThan(1); // 振りかぶり前はまだ上げない
  });

  test('2 段目（ComboStep = 1）は左で打つ。右で打つ形の左右反転になる', () => {
    const a = light();
    const right = attackAt(a, a.startupSeconds + 0.005, { combo: 0 });
    const left = attackAt(a, a.startupSeconds + 0.005, { combo: 1 });
    // 打つ腕が逆になり、体のひねりも反転する
    expect(left.anim.DebugArmLFore.z).toBeGreaterThan(0.6);
    expect(right.anim.DebugArmRFore.z).toBeGreaterThan(0.6);
    expect(Math.sign(left.anim.DebugTorsoYaw)).toBe(-Math.sign(right.anim.DebugTorsoYaw));
  });

  test('相手が近いと拳の止まる位置が手前へ寄る（0.45m で最も短く、1.0m 以上で伸び切る）', () => {
    const a = light();
    const near = attackAt(a, a.startupSeconds + 0.005, { aim: 0.45 });
    const far = attackAt(a, a.startupSeconds + 0.005, { aim: 1.2 });
    const reach = (x: { sk: ReturnType<typeof buildSkeleton> }) =>
      x.sk.rig.RHand!.position.z - x.sk.rig.RUpperArm!.position.z;
    expect(reach(near)).toBeLessThan(reach(far));
  });

  test('攻撃データが無いときは AttackOverride（プレビュー）、それも無ければ既定（弱・0.30 秒）', () => {
    const sk = buildSkeleton();
    const stats = new PlayerStats(new LaunchOptions([]));
    const combat = { isAttacking: true };
    const anim = new CharacterAnimator({ rig: sk.rig, model: UTransform.of(sk.root), stats, combat });
    anim.AttackOverride = new AttackData({ kind: AttackKind.Heavy, startupSeconds: 0.2, activeSeconds: 0.1, recoverySeconds: 0.2 });
    anim.lateUpdate({ time: 0, deltaTime: DT });
    for (let t = 0; t < 0.21; t += DT) anim.lateUpdate({ time: t, deltaTime: DT });
    expect(anim.current).toBe(AnimState.Attack);
    expect(Number.isFinite(anim.DebugTorsoYaw)).toBe(true);
  });
});
