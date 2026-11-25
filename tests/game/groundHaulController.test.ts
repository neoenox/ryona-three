// GroundHaulUp の敵の移動（歩き寄り・頭の向こう側へ立つ・抱え直し・拘束の位置へ回る）のテスト。期待値は C# の式・定数から出した。
import { describe, expect, it, vi } from 'vitest';
import { PlayerStats } from '../../src/game/playerStats';
import { LaunchOptions } from '../../src/game/launchOptions';
import { HaulBeat, StandBeyondHead, SupineHugBack } from '../../src/game/feel/groundHaul';
import { GroundHaulController, type HaulEnv } from '../../src/game/feel/groundHaulController';
import { CombatConstants } from '../../src/core';

const DT = 1 / 60;

function movable(x: number, z: number) {
  return { position: { x, y: 0, z }, yaw: 0, moveSpeed: 2, isAlive: true, forceStagger: vi.fn(),
    place(p: { x: number; y: number; z: number }, yaw?: number) { this.position = { ...p }; if (yaw !== undefined) this.yaw = yaw; } };
}

/** 彼女は仰向けで、腰 (0, 0.2, 0)、頭 (0.5, 0.2, 0)（頭は +X）。根の向きは +Z。 */
function setup(prone = false) {
  const stats = new PlayerStats<never>(new LaunchOptions([]));
  stats.forceDown({ seconds: 60, reason: 'test' });
  const env: HaulEnv = {
    targetRigReady: () => true,
    hips: () => ({ x: 0, y: 0.2, z: 0 }), head: () => ({ x: 0.5, y: 0.2, z: 0 }),
    isDead: () => false, isDown: () => true, isGettingUp: () => false, getUpRequested: () => false, strugglePressed: () => false,
    downIsForward: () => prone,
    herRoot: () => ({ x: 0, z: 0, forwardX: 0, forwardZ: 1 }),
  };
  const c = new GroundHaulController(stats, env);
  const run = (seconds: number) => { for (let i = 0; i < Math.round(seconds / DT); i++) c.update(DT); };
  return { c, run };
}

describe('GroundHaulController: 敵の移動', () => {
  it('歩き寄りは頭の向こう側（頭 + 軸 × 0.40m）へ着く。軸は腰から頭の向き', () => {
    const { c, run } = setup();
    const a = movable(2.5, 0.8);
    c.begin(a);
    expect(c.stage).toBe(HaulBeat.Approach);
    run(2.5);
    expect(c.stage).toBeGreaterThanOrEqual(HaulBeat.Grab);
    expect(Math.abs(a.position.x - (0.5 + StandBeyondHead))).toBeLessThan(0.15);
    expect(Math.abs(a.position.z - 0)).toBeLessThan(0.15);
  });

  it('着いたら彼女の方（頭の向こうから腰の方 = −X）を向く。歩き出しは進む方向を向く', () => {
    const { c, run } = setup();
    const a = movable(2.5, 0.8);
    c.begin(a);
    run(0.3);
    // 歩き出し: 進行方向（−X 寄り・−Z 寄り）。向き = atan2(dx, dz)
    expect(Math.sin(a.yaw)).toBeLessThan(0);
    run(2.3);
    expect(Math.sin(a.yaw)).toBeLessThan(-0.8); // 着いたあとは −X を向く（faceHer = atan2(−axis.x, −axis.z)）
  });

  it('抱え直し（Haul）では、仰向けなら彼女の背後（腰から −forward × SupineHugBack）へ寄る', () => {
    const { c, run } = setup(false);
    const a = movable(0.9, 0);
    c.begin(a);
    run(0.1 + 0.7 + 1.8); // 抱え直しの重み（embrace）は Haul の進み 0.34〜0.62 で 1 へ上がる
    expect(c.stage).toBeGreaterThanOrEqual(HaulBeat.Haul);
    // 腰 (0,0) の −forward(+Z) = (0, −SupineHugBack)
    expect(Math.abs(a.position.z - (-SupineHugBack))).toBeLessThan(0.35);
  });

  it('Settle では拘束の位置（仰向けなら背後 BackGrabStandoff）へ回って終わる', () => {
    const { c, run } = setup(false);
    const a = movable(0.9, 0);
    c.begin(a);
    for (let i = 0; i < 60 * 12 && c.active; i++) c.update(DT);
    expect(c.active).toBe(false);
    // 背後 = −forward。BackGrabStandoff だけ離れる
    expect(Math.abs(a.position.z - (-CombatConstants.BackGrabStandoff))).toBeLessThan(0.1);
    expect(Math.abs(a.position.x)).toBeLessThan(0.1);
    void run;
  });

  it('place を持たない敵（ヘッドレス）は動かさず、進行だけする', () => {
    const { c } = setup();
    const a = { position: { x: 1, y: 0, z: 0.5 }, moveSpeed: 2, isAlive: true, forceStagger: vi.fn() };
    c.begin(a);
    for (let i = 0; i < 60 * 12 && c.active; i++) c.update(DT);
    expect(a.position).toEqual({ x: 1, y: 0, z: 0.5 });
  });
});



describe('GroundHaulController: 引き起こしのカメラ（RequestShot）', () => {
  function withCamera(prone: boolean) {
    const shots: { pos: { x: number; y: number; z: number }; target: { x: number; y: number; z: number }; cut: boolean }[] = [];
    const stats = new PlayerStats<never>(new LaunchOptions([]));
    stats.forceDown({ seconds: 60, reason: 'test' });
    const env: HaulEnv = {
      targetRigReady: () => true,
      hips: () => ({ x: 0, y: 0.2, z: 0 }), head: () => ({ x: 0.5, y: 0.2, z: 0 }),
      isDead: () => false, isDown: () => true, isGettingUp: () => false, getUpRequested: () => false, strugglePressed: () => false,
      downIsForward: () => prone, herRoot: () => ({ x: 0, z: 0, forwardX: 0, forwardZ: 1 }),
      camera: { requestCinematicShot: (pos, target, cut = false) => { shots.push({ pos: { x: pos.x, y: pos.y, z: pos.z }, target: { x: target.x, y: target.y, z: target.z }, cut }); } },
    };
    const c = new GroundHaulController(stats, env);
    return { c, shots, run: (sec: number) => { for (let i = 0; i < Math.round(sec / DT); i++) c.update(DT); } };
  }

  it('歩き寄り（Approach）の間は撮らず、掴む（Grab）から撮る。最初の 1 回だけ cut', () => {
    const { c, shots, run } = withCamera(false);
    c.begin(movable(2.5, 0.8));
    run(0.5);
    expect(c.stage).toBe(HaulBeat.Approach);
    expect(shots.length).toBe(0);
    run(2.5);
    expect(shots.length).toBeGreaterThan(10);
    expect(shots[0].cut).toBe(true);
    expect(shots.slice(1).every(s => !s.cut)).toBe(true);
  });

  it('仰向け: 彼女の顔より高く、敵と反対の脇・足の先の側から顔を見下ろす', () => {
    const { c, shots, run } = withCamera(false);
    const a = movable(2.5, 0.8); // 敵は +Z 側の脇
    c.begin(a);
    run(3.0);
    const s = shots[shots.length - 1];
    expect(s.pos.y).toBeGreaterThan(0.9);
    // 足の先の方向 = 頭と反対（−X）へ 1.4m 以上、敵のいる側（+Z）と反対（−Z）へ寄る
    expect(s.pos.x).toBeLessThan(0.5 - 1.2);
    expect(s.pos.z).toBeLessThan(0.1);
    // 注視点は顔（0.5, 0.2, 0）の近く
    expect(Math.hypot(s.target.x - 0.5, s.target.z - 0)).toBeLessThan(0.8);
  });

  it('うつ伏せ: 顔を中央に、敵と反対の脇へ約 2.6m 離して低めに撮る', () => {
    const { c, shots, run } = withCamera(true);
    c.begin(movable(2.5, 0.8));
    run(3.0);
    const s = shots[shots.length - 1];
    expect(Math.abs(s.pos.z - 0)).toBeGreaterThan(2.0);
    expect(s.pos.y).toBeLessThan(1.4);
  });

  it('カメラが無ければ撮らない（ヘッドレス）', () => {
    const { c, run } = setup();
    c.begin(movable(2.5, 0.8));
    expect(() => run(3)).not.toThrow();
  });
});

describe('GroundHaulController: 間合い（KeepHeadsApart）', () => {
  /** 敵の頭を、彼女の頭 (0.5, 0.2, 0) から 0.1m の所に置く（0.32m の下限を大きく割る）。 */
  function crowded(prone: boolean, near = true) {
    const stats = new PlayerStats<never>(new LaunchOptions([]));
    stats.forceDown({ seconds: 60, reason: 'test' });
    const a = movable(0.9, 0);
    const env: HaulEnv = {
      targetRigReady: () => true,
      hips: () => ({ x: 0, y: 0.2, z: 0 }), head: () => ({ x: 0.5, y: 0.2, z: 0 }),
      isDead: () => false, isDown: () => true, isGettingUp: () => false, getUpRequested: () => false, strugglePressed: () => false,
      downIsForward: () => prone, herRoot: () => ({ x: 0, z: 0, forwardX: 0, forwardZ: 1 }),
      attackerHead: () => (near ? { x: 0.6, y: 0.2, z: 0 } : { x: 3, y: 1.5, z: 3 }),
      attackerChest: () => (near ? { x: 0.7, y: 0.2, z: 0 } : { x: 3, y: 1.2, z: 3 }),
    };
    const c = new GroundHaulController(stats, env);
    c.begin(a);
    let maxBack = 0;
    for (let i = 0; i < 60 * 12 && c.active; i++) {
      c.update(DT);
      if (c.stage === HaulBeat.Haul) maxBack = Math.max(maxBack, Math.hypot((c as unknown as { headPush: { x: number; z: number } }).headPush.x, (c as unknown as { headPush: { x: number; z: number } }).headPush.z));
    }
    return { a, maxBack };
  }

  it('頭・胸が 0.32 / 0.34m を割っていると、敵を押し下げる量が増える。仰向けは上限 0.45m', () => {
    const r = crowded(false);
    expect(r.maxBack).toBeGreaterThan(0.2);
    expect(r.maxBack).toBeLessThanOrEqual(0.45 + 1e-6);
  });

  it('うつ伏せは腕が伸び切らないよう、上限 0.22m', () => {
    const r = crowded(true);
    expect(r.maxBack).toBeGreaterThan(0.1);
    expect(r.maxBack).toBeLessThanOrEqual(0.22 + 1e-6);
  });

  it('十分離れていれば押し下げない', () => {
    expect(crowded(false, false).maxBack).toBe(0);
  });

  it('頭と胸の位置を渡さなければ（ヘッドレス）押し下げない', () => {
    const { c, run } = setup();
    c.begin(movable(0.9, 0));
    expect(() => run(8)).not.toThrow();
    expect((c as unknown as { headPush: { x: number; z: number } }).headPush).toEqual({ x: 0, z: 0 });
  });
});
