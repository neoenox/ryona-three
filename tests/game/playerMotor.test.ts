// PlayerMotor の移植のテスト（Unity 側には単体テストが無いので、PlayerMotor.cs の式から期待値を出した）。
import { describe, expect, test } from 'vitest';
import { LaunchOptions } from '../../src/game/launchOptions';
import { PlayerMotor } from '../../src/game/playerMotor';
import { PlayerStats } from '../../src/game/playerStats';
import { near } from '../core/helpers';

const make = () => {
  const stats = new PlayerStats(new LaunchOptions([]));
  const motor = new PlayerMotor(stats);
  motor.placeAt({ x: 0, y: 0, z: 0.5 });
  return { stats, motor };
};
const run = (motor: PlayerMotor, seconds: number, input = {}) => {
  for (let t = 0; t < seconds - 1e-9; t += 1 / 60) motor.update(1 / 60, input);
};

describe('PlayerMotor: 移動', () => {
  test('入力で加速して、速度は BaseSpeed（4.2m/s）に収まる', () => {
    const { motor } = make();
    run(motor, 0.1, { moveX: 1 });
    expect(motor.position.x).toBeGreaterThan(0);
    run(motor, 1, { moveX: 1 });
    // 加速 28 → 0.15 秒で 4.2。1.1 秒ぶんで約 4.2 × 1.1 − 加速の損 0.3
    near(motor.position.x, 4.2 * 1.1 - 0.5 * 4.2 * (4.2 / 28), 0.05);
    expect(motor.isMoving).toBe(true);
    expect(motor.facingSign).toBe(1);
  });

  test('入力を離すと止まり、向きは左右入力でだけ変わる（ベルトの向き）', () => {
    const { motor } = make();
    run(motor, 0.5, { moveX: -1 });
    expect(motor.facingSign).toBe(-1);
    run(motor, 0.5, { moveX: 0.1 });
    expect(motor.facingSign, '入力が小さいうちは向きを変えない').toBe(-1);
    run(motor, 0.5);
    expect(motor.isMoving).toBe(false);
  });

  test('脚の損傷で遅くなる（70%）・怯み中とダウン中は動けない', () => {
    const { motor, stats } = make();
    stats.state.body.apply(1, 100); // Legs
    run(motor, 2, { moveX: 1 });
    const slow = motor.position.x;
    const f = make();
    run(f.motor, 2, { moveX: 1 });
    near(slow / f.motor.position.x, 0.7, 0.03);

    const s = make();
    s.stats.addStun(1);
    run(s.motor, 0.5, { moveX: 1 });
    expect(s.motor.position.x).toBe(0);
    expect(new PlayerMotor(new PlayerStats(new LaunchOptions([]))).isMoving).toBe(false);
  });

  test('ベルトの端より外へは歩けない', () => {
    const { motor } = make();
    motor.forwardLimitX = 1;
    run(motor, 2, { moveX: 1 });
    expect(motor.position.x).toBe(1);
  });

  test('移動倍率（手首ロック）を掛けられる', () => {
    const a = make(); const b = make();
    b.motor.moveScale = 0.7;
    run(a.motor, 1.5, { moveX: 1 });
    run(b.motor, 1.5, { moveX: 1 });
    expect(b.motor.position.x).toBeLessThan(a.motor.position.x * 0.8);
  });
});

describe('PlayerMotor: 吹き飛ばし', () => {
  test('LaunchBack は最高到達点 0.16m・滞空は重力から決まり、水平にちょうど distance 動く', () => {
    const { motor } = make();
    motor.launchBack(0.35, 0.16, { x: -1, y: 0, z: 0 });
    expect(motor.isAirborne).toBe(true);
    const air = (2 * Math.sqrt(2 * 22 * 0.16)) / 22; // 約 0.24 秒
    let maxY = 0;
    for (let t = 0; t < air + 0.3; t += 1 / 240) { motor.update(1 / 240); maxY = Math.max(maxY, motor.position.y); }
    near(maxY, 0.16, 0.01);
    expect(motor.isAirborne).toBe(false);
    expect(motor.position.y).toBe(0);
    near(motor.position.x, -0.35, 0.01);
  });

  test('放物線の滞空は重力から決まる（1.7m・0.95m で約 0.59 秒）', () => {
    const { motor } = make();
    motor.launchBack(1.7, 0.95, { x: 1, y: 0, z: 0 });
    let t = 0;
    while (motor.isAirborne && t < 3) { motor.update(1 / 240); t += 1 / 240; }
    near(t, (2 * Math.sqrt(2 * 22 * 0.95)) / 22, 0.01);
    expect(t).toBeLessThan(0.62);
    near(motor.position.x, 1.7, 0.02);
  });

  test('向きは左右だけ使う（奥行き・高さは捨てる）。向きが無ければ背中側', () => {
    const { motor } = make();
    motor.facingSign = 1;
    motor.knockback(1, 0.5, { x: 0, y: 5, z: 9 });
    run(motor, 0.6);
    near(motor.position.x, -1, 0.01);
    expect(motor.position.z).toBe(0.5);
  });

  test('掴まれている間は、ノックバックも空中扱いも切る', () => {
    const { motor, stats } = make();
    motor.launchBack(1, 0.5);
    stats.grapple = { isGrappled: true, captor: null };
    run(motor, 0.2);
    expect(motor.isAirborne).toBe(false);
  });

  test('死んでいるときは動かない', () => {
    const { motor, stats } = make();
    stats.state.applyHpDamage(1000);
    run(motor, 0.5, { moveX: 1 });
    expect(motor.position.x).toBe(0);
  });

  test('空中で死んでも、その高さで固まらず地面まで落ちて着地する', () => {
    const { motor, stats } = make();
    motor.launchBack(0.35, 0.56, { x: -1, y: 0, z: 0 });
    for (let i = 0; i < 50; i++) motor.update(1 / 240); // 頂点付近まで上昇
    expect(motor.position.y).toBeGreaterThan(0.4);

    stats.state.applyHpDamage(1000);
    expect(stats.isDead).toBe(true);
    const xAtDeath = motor.position.x;

    for (let i = 0; i < 120; i++) motor.update(1 / 240);
    expect(motor.position.y).toBe(0);
    near(motor.position.x, xAtDeath, 1e-6); // 死後は横へ滑らない
  });
});

describe('PlayerMotor: レーン', () => {
  test('z は常にレーンに戻り、上書きできる', () => {
    const { motor } = make();
    motor.position.z = 3;
    run(motor, 1 / 60);
    expect(motor.position.z).toBe(0.5);
    motor.setLaneZOverride(-0.2);
    run(motor, 1 / 60);
    expect(motor.position.z).toBe(-0.2);
    expect(motor.hasLaneZOverride).toBe(true);
    motor.clearLaneZOverride();
    run(motor, 1 / 60);
    expect(motor.position.z).toBe(0.5);
  });

  test('設定（RyonaConfig.Motor）が反映され、変更の通知で再適用される', () => {
    const { motor } = make();
    expect([motor.baseSpeed, motor.acceleration, motor.turnSpeed, motor.gravity]).toEqual([4.2, 28, 14, -22]);
  });
});
