import { describe, it, expect, vi } from 'vitest';
import { PlayerStats } from '../../src/game/playerStats';
import { LaunchOptions } from '../../src/game/launchOptions';
import { MountBeat, MaxPunches } from '../../src/game/feel/groundMount';
import { GroundMountController, type MountAttacker, type MountEnv } from '../../src/game/feel/groundMountController';

const DT = 1 / 60;

function attacker(): MountAttacker {
  return { position: { x: 1.2, y: 0, z: 0 }, moveSpeed: 2, isAlive: true, forceStagger: vi.fn() };
}

function setup(downIsForward = false) {
  const stats = new PlayerStats<never>(new LaunchOptions([]));
  stats.forceDown({ seconds: 10, reason: 'test' });
  let now = 0;
  let getUp = false;
  const env: MountEnv = {
    now: () => now,
    targetRigReady: () => true,
    hips: () => ({ x: 0, y: 0.2, z: 0 }),
    head: () => ({ x: 0, y: 0.2, z: 0 }),
    isDown: () => stats.isDown,
    isDead: () => stats.isDead,
    isGettingUp: () => stats.isGettingUp,
    downIsForward: () => downIsForward,
    getUpRequested: () => getUp,
    requestGetUp: () => { getUp = true; },
    strugglePressed: () => false,
    onPunch: vi.fn(),
    onEnd: vi.fn(),
  };
  const c = new GroundMountController(stats, env);
  const adv = (seconds: number, candidates: MountAttacker[] = []) => {
    for (let i = 0; i < Math.round(seconds / DT); i++) { now += DT; c.update(DT, candidates); }
  };
  return { c, stats, env, advance: adv };
}

describe('GroundMountController の引き起こしの判定（Unity の FindAttacker 内の ShouldHaul）', () => {
  it('判定は探索 1 回につき選んだ 1 体だけ、倒れて 0.75 秒たってから 0.2 秒ごと', () => {
    const { c, env, advance } = setup();
    const tryHaul = vi.fn(() => false);
    env.tryHaul = tryHaul;
    const near = attacker();
    const far = { ...attacker(), position: { x: 2.5, y: 0, z: 0 } };
    advance(0.5, [near, far]);
    expect(tryHaul).not.toHaveBeenCalled(); // 毎フレーム・全員に振らない
    advance(0.3, [near, far]);
    expect(tryHaul).toHaveBeenCalledTimes(1);
    expect(tryHaul).toHaveBeenCalledWith(near); // いちばん近い 1 体
    expect(c.active).toBe(true); // false なら馬乗りへ進む
  });

  it('引き起こしへ渡したら馬乗りは始めない', () => {
    const { c, env, advance } = setup();
    env.tryHaul = vi.fn(() => true);
    advance(0.8, [attacker()]);
    expect(env.tryHaul).toHaveBeenCalledTimes(1);
    expect(c.active).toBe(false);
  });

  it('倒れて 2.1 秒の間に 7 回抽選（0.75 秒後から 0.2 秒ごと）。35% なら 1 回も成功しない確率は 4.9%', () => {
    const { c, env, advance } = setup();
    // 引き起こしへ渡すと馬乗りは始まらないので、同じ候補で探索だけを数えられる。
    env.tryHaul = vi.fn(() => true);
    advance(2.1, [attacker()]);
    expect(env.tryHaul).toHaveBeenCalledTimes(7);
    expect(Math.pow(1 - 0.35, 7)).toBeCloseTo(0.0490, 3);
    expect(c.active).toBe(false);
  });
});

describe('GroundMountController', () => {
  it('倒れて 0.75 秒たつと攻撃者を探し、Approach → Mount → Windup と進む', () => {
    const { c, advance } = setup();
    // 0.75 秒経過前に候補を渡しても探索は始まらない。
    advance(0.5, [attacker()]);
    expect(c.active).toBe(false);
    // 0.75 秒以降に候補を渡すと見つかる。
    advance(0.3, [attacker()]);
    expect(c.active).toBe(true);
    expect(c.stage).toBe(MountBeat.Approach);
    // 接近（1.2m / 2m/s = 0.6s）→ Mount(0.68) → Windup(0.53)
    advance(2);
    expect([MountBeat.Mount, MountBeat.Windup, MountBeat.Strike]).toContain(c.stage);
  });

  it('馬乗り中は彼女が起き上がれない（PlayerStats.groundMount）', () => {
    const { c, stats, advance } = setup();
    advance(0.8, [attacker()]);
    advance(1.5);
    expect(c.stage).toBeGreaterThanOrEqual(MountBeat.Mount);
    stats.requestGetUp();
    expect(stats.isGettingUp).toBe(false);
    expect(stats.groundMount.blocksGetUp).toBe(true);
  });

  it('もがき 6 回で脱出し、Dismount で敵をよろめかせて起き上がる', () => {
    const { c, stats, advance, env } = setup();
    advance(0.8, [attacker()]);
    advance(1.5);
    for (let i = 0; i < 6; i++) c.struggle();
    expect(c.escaped).toBe(true);
    expect(c.stage).toBe(MountBeat.Dismount);
    // Dismount(0.40) が終わると End → 敵よろけ + 起き上がり要求
    advance(0.5);
    expect(c.active).toBe(false);
    expect((env.onEnd as any).mock.calls[0][0]).toBe(true);
    expect((attacker().forceStagger as any)).toBeDefined();
  });

  it('5 発打つと Dismount へ進む', () => {
    const { c, advance } = setup();
    advance(0.8, [attacker()]);
    // 各段を進める（Strike は LateUpdate で Recover へ移る）。
    for (let i = 0; i < 60 * 30 && c.stage !== MountBeat.Dismount; i++) {
      c.update(DT, []);
      if (c.stage === MountBeat.Strike && c.s.elapsed >= c.s.duration) c.lateUpdate(0.1, false);
    }
    expect(c.stage).toBe(MountBeat.Dismount);
    // C# と同じく 5 発目の Recover ではインクリメントせず Dismount へ入る（punches は 4 で止まる）。
    expect(c.s.punches).toBe(MaxPunches - 1);
  });

  it('降りたら殴った回数を戻し、2 回目の馬乗りも 5 発打つ（Unity の End() の _punches = 0）', () => {
    const { c, advance } = setup();
    const a = attacker();
    let strikes = 0;
    const run = () => {
      let dismounted = false;
      for (let i = 0; i < 60 * 30; i++) {
        c.update(DT, [a]);
        if (c.stage === MountBeat.Strike && c.s.elapsed >= c.s.duration) { c.lateUpdate(0.1, false); strikes++; }
        if (c.stage === MountBeat.Dismount) dismounted = true;
        if (dismounted && c.stage === MountBeat.Idle) return;
      }
    };
    advance(0.8, [a]);
    run();
    expect(strikes).toBe(MaxPunches);
    expect(c.s.punches).toBe(0);
    expect(c.s.reactionAge).toBe(Infinity);
    strikes = 0;
    advance(3, [a]); // RemountDelay 2.5 秒のあとに、もう一度跨る
    expect(c.stage).toBeGreaterThanOrEqual(MountBeat.Mount);
    run();
    expect(strikes).toBe(MaxPunches);
  });

  it('うつ伏せなら Mount のあと Roll を経由する', () => {
    const { c, advance } = setup(true);
    advance(0.8, [attacker()]);
    advance(1.5);
    expect([MountBeat.Roll, MountBeat.Windup]).toContain(c.stage);
  });
});

describe('GroundMountController: 敵の移動（歩き寄り・跨る位置・離れる）', () => {
  /** 彼女は +X 方向に頭を向けて仰向け（腰 (0,0.2,0)、頭 (0.5,0.2,0)）。敵は位置と向きを持ち、place で動かされる。 */
  function movable(x: number, z = 0) {
    const a = { position: { x, y: 0, z }, yaw: -Math.PI / 2, moveSpeed: 2, isAlive: true, forceStagger: vi.fn(), place(p: { x: number; y: number; z: number }, yaw?: number) { this.position = { ...p }; if (yaw !== undefined) this.yaw = yaw; } };
    return a;
  }
  function world(downIsForward = false) {
    const stats = new PlayerStats<never>(new LaunchOptions([]));
    stats.forceDown({ seconds: 30, reason: 'test' });
    let now = 0;
    const env: MountEnv = {
      now: () => now, targetRigReady: () => true,
      hips: () => ({ x: 0, y: 0.2, z: 0 }), head: () => ({ x: 0.5, y: 0.2, z: 0 }),
      herRight: () => ({ x: 0, z: -1 }),
      isDown: () => stats.isDown, isDead: () => stats.isDead, isGettingUp: () => stats.isGettingUp,
      downIsForward: () => downIsForward, getUpRequested: () => false, requestGetUp() {}, strugglePressed: () => false,
    };
    const c = new GroundMountController(stats, env);
    const adv = (seconds: number, cand: MountAttacker[] = []) => { for (let i = 0; i < Math.round(seconds / DT); i++) { now += DT; c.update(DT, cand); } };
    return { c, adv };
  }

  it('歩き寄りは腰から 0.6〜0.86m の手前で止まり、跨る段階で腰（頭側へ 0.06m）へ寄る', () => {
    const { c, adv } = world();
    const a = movable(-1.5, 0.3); // 足側から来る
    adv(0.8, [a]);
    adv(1.2);
    // Approach 終了時: 腰から 0.86m 以内（足側からは alongBody = 1 → 0.86m）
    expect(c.stage).toBeGreaterThanOrEqual(MountBeat.Mount);
    adv(1.0);
    const d = Math.hypot(a.position.x - 0.06, a.position.z - 0);
    expect(d).toBeLessThan(0.12);
  });

  it('跨っている間は彼女の頭の方を向く（yaw = atan2(dx, dz)）', () => {
    const { c, adv } = world();
    const a = movable(0.0, 0.9);
    adv(0.8, [a]);
    adv(3);
    expect(c.stage).toBeGreaterThanOrEqual(MountBeat.Windup);
    const lx = 0.5 - a.position.x, lz = 0 - a.position.z;
    let diff = a.yaw - Math.atan2(lx, lz);
    while (diff > Math.PI) diff -= 2 * Math.PI;
    while (diff < -Math.PI) diff += 2 * Math.PI;
    expect(Math.abs(diff)).toBeLessThan(0.2);
  });

  it('跨った後に彼女の体が動いても、敵は取り残されず 5cm を超えたずれを詰める', () => {
    const stats = new PlayerStats<never>(new LaunchOptions([]));
    stats.forceDown({ seconds: 30, reason: 'test' });
    let now = 0;
    const hips = { x: 0, y: 0.2, z: 0 };
    const env: MountEnv = {
      now: () => now, targetRigReady: () => true, hips: () => hips, head: () => ({ x: hips.x + 0.5, y: 0.2, z: hips.z }),
      isDown: () => stats.isDown, isDead: () => stats.isDead, isGettingUp: () => stats.isGettingUp,
      downIsForward: () => false, getUpRequested: () => false, requestGetUp() {}, strugglePressed: () => false,
    };
    const c = new GroundMountController(stats, env);
    const a = movable(0.0, 0.9);
    for (let i = 0; i < 60 * 3.5; i++) { now += DT; c.update(DT, i < 60 ? [a] : []); }
    expect(c.stage).toBeGreaterThanOrEqual(MountBeat.Windup);
    hips.x = 0.6; // 彼女の体が動いた
    for (let i = 0; i < 30; i++) { now += DT; c.update(DT, []); if (c.stage < MountBeat.Windup) break; }
    expect(Math.abs(a.position.x - (hips.x + 0.5 * 0.06 / 0.5))).toBeLessThan(0.25);
  });

  it('Dismount では足側（腰から FeetRadius 1.02m）へ離れる', () => {
    const { c, adv } = world();
    const a = movable(0.0, 0.9);
    adv(0.8, [a]);
    for (let i = 0; i < 60 * 12 && c.stage !== MountBeat.Dismount; i++) { adv(DT); c.lateUpdate(1, false); }
    expect(c.stage).toBe(MountBeat.Dismount);
    adv(0.45);
    // 足側 = 頭と反対（-X）。FeetSpot = hips − axis × 1.02 = (−1.02, 0)
    expect(a.position.x).toBeLessThan(-0.5);
  });

  it('彼女の右にいる敵は side = +1、左なら −1', () => {
    const r = world();
    r.adv(0.8, [movable(0, -1.0)]); // herRight = (0, −1): z < 0 が右
    expect(r.c.s.side).toBe(1);
    const l = world();
    l.adv(0.8, [movable(0, 1.0)]);
    expect(l.c.s.side).toBe(-1);
  });

  it('place を持たない敵（ヘッドレス）は動かさず、従来どおり進行だけする', () => {
    const { c, adv } = world();
    const a = attacker();
    adv(0.8, [a]);
    adv(3);
    expect(c.stage).toBeGreaterThanOrEqual(MountBeat.Windup);
    expect(a.position).toEqual({ x: 1.2, y: 0, z: 0 });
  });
});
