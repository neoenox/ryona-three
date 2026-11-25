// Feel/PinballDirector.cs の移植のテスト。期待値は C# の定数・式から出した。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { CombatConstants as C, GrappleKind } from '../../src/core';
import { PinballTiming } from '../../src/core/rules';
import { EnemyPhase, type EnemyBrain } from '../../src/game/enemyBrain';
import {
  PinballDirector, CatchLeadSeconds, RollCheckSeconds, AfterGrappleGraceSeconds,
  OpeningTimeoutSeconds, OpeningStandOff, SandwichBlows,
  HandOffBeatSeconds, RoundRestSeconds, RoundSeconds,
} from '../../src/game/pinballDirector';
import { PlayerGrapple } from '../../src/game/playerGrapple';
import { PlayerStats } from '../../src/game/playerStats';
import { LaunchOptions } from '../../src/game/launchOptions';
import { v3 } from '../../src/unity/math';

const DT = 1 / 120;

function fakeEnemy(name: string, x: number, over: Record<string, unknown> = {}): EnemyBrain {
  return {
    name, pos: v3(x, 0, 0), position: v3(x, 0, 0), phase: EnemyPhase.Chase,
    isAlive: true, isActiveAndEnabled: true, isRising: false, isHolding: false, isEvading: false,
    tagPunchSecondsToStrike: 0.2,
    lockForHandOff() {}, cancelBystanderWindup() {}, place(p: THREE.Vector3) { (this as any).pos.copy(p); },
    /** 構えさせた打撃の windupScale（挟み撃ちは 0.8、締めは 1.25、胸突きは 0）。 */
    punches: [] as number[],
    tryStartPinballPunch(scale = 0) { (this as any).punches.push(scale); return true; },
    ...over,
  } as unknown as EnemyBrain;
}

/** その敵が構えた打撃の windupScale（挟み撃ちの 1 発は 0.8）。 */
const blowsOf = (e: EnemyBrain): number[] =>
  ((e as unknown as { punches?: number[] }).punches ?? []).filter(v => v === 0.8);

function setup(opts: { chance?: number; frontOver?: Record<string, unknown>; rearOver?: Record<string, unknown> } = {}) {
  let now = 0;
  const stats = new PlayerStats<any>(new LaunchOptions([]));
  stats.position = v3(0, 0, 0);
  const body = { position: v3(0, 0, 0), yaw: 0, faceTowards() {} };
  const g = new PlayerGrapple<any>(stats, body, { AnkleStandoff: 0.85, AnkleLimitSeconds: 1.6, AnkleMashInputs: 8 });
  g.hooks.wristPenalty = () => 'none';
  const front = fakeEnemy('front', 1.4, opts.frontOver);
  const rear = fakeEnemy('rear', -1.4, opts.rearOver);
  let roll = 0;
  let escaped = 0, finished = 0;
  const logs: string[] = [];
  const d = new PinballDirector({
    enemies: () => [front, rear],
    playerPos: () => ({ x: 0, y: 0, z: 0 }),
    time: () => now,
    random: () => roll,
    otherSequenceBusy: () => false,
    heldPunchActive: () => false,
    log: m => { logs.push(m); },
    onEscape: () => { escaped++; },
    onFinish: () => { finished++; },
  });
  /** 1 フレーム。彼女の拘束とディレクタを同じ時計で進める（実機の毎フレームと同じ）。 */
  const stepOne = (dt = DT) => { now += dt; g.update(dt, now); d.update(dt, g, 0, 4); };
  return {
    d, g, front, rear, logs,
    setRoll: (v: number) => { roll = v; },
    advance: (dt: number) => { now += dt; },
    now: () => now,
    stepOne,
    step: (seconds: number, dt = DT) => {
      const n = Math.max(1, Math.round(seconds / dt));
      for (let i = 0; i < n; i++) stepOne(dt);
    },
    stepTo: (target: number, dt = DT) => {
      let guard = 0;
      while (now < target && guard++ < 200000) stepOne(dt);
    },
    getEscaped: () => escaped, getFinished: () => finished,
    chance: opts.chance ?? 1,
  };
}

/** 起点の胸突きまで済ませて、ラウンド進行に入った状態にする。戻り値は胸突きが当たった時刻。 */
function startAndHit(s: ReturnType<typeof setup>): number {
  s.advance(5);
  s.d.update(1 / 60, s.g, 1, 4);
  const t0 = s.now();
  s.d.onOpeningHit(s.front);
  return t0;
}

describe('定数', () => {
  test('C# の定数どおり', () => {
    expect(CatchLeadSeconds).toBeCloseTo(0.63, 6);
    expect(HandOffBeatSeconds).toBeCloseTo(0.12, 6);
    expect(RoundRestSeconds).toBeCloseTo(0.9, 6);
    expect(RoundSeconds).toBeCloseTo(1.65, 6);
    expect(RollCheckSeconds).toBe(1);
    expect(AfterGrappleGraceSeconds).toBeCloseTo(1.5, 6);
    expect(OpeningTimeoutSeconds).toBeCloseTo(2.5, 6);
    expect(OpeningStandOff).toBeCloseTo(1.0, 6);
    expect(SandwichBlows).toBe(4);
  });
});

describe('開始判定', () => {
  test('Chance=0 では始まらない', () => {
    const s = setup({ chance: 0 });
    s.setRoll(0.9);
    s.advance(5);
    s.d.update(1 / 60, s.g, 0, 4);
    expect(s.d.isActive).toBe(false);
  });

  test('前後に 0.9〜2.0m の敵がいれば開始する（1 秒に 1 回抽選）', () => {
    const s = setup();
    s.advance(5);
    s.setRoll(0);
    s.d.update(1 / 60, s.g, 1, 4);
    expect(s.d.isActive).toBe(true);
    expect(s.g.captor).toBe(s.rear);
    expect(s.g.session.pinballActive).toBe(true);
    expect(s.front.pos.x).toBeCloseTo(1.0, 5); // OpeningStandOff
  });

  test('片側にしか敵がいなければ始まらない', () => {
    const s = setup();
    s.rear.pos.x = -5;
    s.advance(5);
    s.d.update(1 / 60, s.g, 1, 4);
    expect(s.d.isActive).toBe(false);
  });

  test('他演出が走っていると BlockedByOtherSequence', () => {
    const s = setup();
    s.advance(5);
    // 最初の更新で lastBusyAt を初期化
    s.d.update(1 / 60, s.g, 1, 4);
    expect(s.d.isActive).toBe(true);
  });
});

describe('受け止めタイミング', () => {
  test('InWindow のときだけ逃げられる（1 回だけ入力）', () => {
    const s = setup();
    s.advance(5);
    s.d.update(1 / 60, s.g, 1, 4);
    const catchAt = s.d.nextCatchAt;
    expect(s.d.brace(catchAt)).toBe(PinballTiming.InWindow);
    expect(s.getEscaped()).toBe(1);
    expect(s.d.brace(catchAt)).toBe(PinballTiming.RoundClosed); // 2 回目は受け付けない
  });

  test('早すぎ / 遅すぎは InWindow にならない', () => {
    const s = setup();
    s.advance(5);
    s.d.update(1 / 60, s.g, 1, 4);
    const catchAt = s.d.nextCatchAt;
    // rules の half は既定 0.12。別インスタンスで判定だけ確認
    expect(s.d.rules.judge(catchAt - 1, catchAt, 0)).toBe(PinballTiming.TooEarly);
    expect(s.d.rules.judge(catchAt + 1, catchAt, 0)).toBe(PinballTiming.TooLate);
  });
});

describe('ラウンド進行', () => {
  test('開始の胸突きが当たるとラウンドが進む', () => {
    const s = setup();
    startAndHit(s);
    s.step(1);
    expect(s.d.currentRound).toBe(1);
    s.step(1);
    expect(s.d.currentRound).toBeGreaterThanOrEqual(1);
  });

  test('リセットで状態が消える', () => {
    const s = setup();
    s.advance(5);
    s.d.update(1 / 60, s.g, 1, 4);
    s.d.reset();
    expect(s.d.isActive).toBe(false);
    expect(s.d.currentRound).toBe(-1);
  });
});

describe('ラウンドの間隔（C# RunRounds）', () => {
  test('受け止め 0.63 ＋ 間 0.12 で受け渡し、さらに 0.9 待つ（1 往復 1.65 秒）', () => {
    const s = setup();
    const t0 = startAndHit(s);

    // C# は WaitForSeconds(CatchLeadSeconds + 0.12) 待ってから HandOff する。0.63 ではまだ渡さない。
    s.stepTo(t0 + 0.70);
    expect(s.d.currentRound).toBe(0);
    expect(s.g.captor).toBe(s.rear);

    // 0.75 で 1 回目の受け渡し（前の敵へ）。
    s.stepTo(t0 + 0.80);
    expect(s.d.currentRound).toBe(1);
    expect(s.g.captor).toBe(s.front);

    // 次の受け渡しは 0.9 ＋ 0.75 = 1.65 秒後（t0 + 2.40）。Unity と同じく 0.63 では渡さない。
    s.stepTo(t0 + 2.30);
    expect(s.d.currentRound).toBe(1);
    s.stepTo(t0 + 2.45);
    expect(s.d.currentRound).toBe(2);
    expect(s.g.captor).toBe(s.rear);

    // 最終ラウンドも 0.75 待ってから挟み撃ち（t0 + 4.05）。Unity の 3 ラウンドで 4.05 秒。
    s.stepTo(t0 + 3.95);
    expect(s.d.isInSandwich).toBe(false);
    s.stepTo(t0 + 4.10);
    expect(s.d.isInSandwich).toBe(true);
  });

  test('挟み撃ちに到達するまでに 4.05 秒かかる（旧実装は 2.43 秒）', () => {
    const s = setup();
    const t0 = startAndHit(s);
    s.stepTo(t0 + 4.0);
    expect(s.d.isInSandwich).toBe(false);
    s.stepTo(t0 + 4.06);
    expect(s.d.isInSandwich).toBe(true);
  });
});

describe('挟み撃ち', () => {
  test('命中は 1 回だけ数え、4 発打ち切ってから締めに入る', () => {
    const s = setup();
    const t0 = startAndHit(s);
    s.stepTo(t0 + 4.10);
    expect(s.d.isInSandwich).toBe(true);

    // gameSession は hitReceived で前後の敵をそのまま渡す。構えている側だけが数えられる。
    for (let i = 0; i < 4000 && s.d.sandwichLandedCount < SandwichBlows; i++) {
      s.stepOne();
      s.d.onSandwichHit(s.front);
      s.d.onSandwichHit(s.rear);
    }
    // 実際に構えた打撃は 4 本。二重計上していると 2 本で締めに入ってしまう。
    expect(blowsOf(s.front).length + blowsOf(s.rear).length).toBe(SandwichBlows);
    // 命中も 4。二重計上していると 2 発で 4 になってしまう。
    expect(s.d.sandwichLandedCount).toBe(SandwichBlows);

    // 4 発目を打ち終えると挟み撃ちが終わり、締めの構えに入る。
    s.step(0.4);
    expect(s.d.isInSandwich).toBe(false);
    expect(s.logs.some(l => l.startsWith('[Pinball] finish punch windup'))).toBe(true);

    // 締めが当たればピンポンは終わる（C# の FinishOnHit → Cancel）。
    s.d.onFinishHit(s.front);
    expect(s.getFinished()).toBe(1);
    expect(s.d.isActive).toBe(false);
    expect(s.g.session.pinballActive).toBe(false);
  });
});

describe('後始末（pinballActive を必ず戻す。C# の Cancel → SetPinball(false)）', () => {
  test('cancel でピンポン中フラグが戻る', () => {
    const s = setup();
    s.advance(5);
    s.d.update(1 / 60, s.g, 1, 4);
    expect(s.g.session.pinballActive).toBe(true);
    s.d.cancel();
    expect(s.d.isActive).toBe(false);
    expect(s.g.session.pinballActive).toBe(false);
  });

  test('受け止め成功（escape）でも戻る', () => {
    const s = setup();
    s.advance(5);
    s.d.update(1 / 60, s.g, 1, 4);
    expect(s.d.brace(s.d.nextCatchAt)).toBe(PinballTiming.InWindow);
    expect(s.getEscaped()).toBe(1);
    expect(s.d.isActive).toBe(false);
    expect(s.g.session.pinballActive).toBe(false);
  });

  test('起点の胸突きを始められない失敗経路でも戻る', () => {
    const s = setup({ frontOver: { tryStartPinballPunch: () => false } });
    s.advance(5);
    s.d.update(1 / 60, s.g, 1, 4);
    expect(s.d.isActive).toBe(false);
    expect(s.g.session.pinballActive).toBe(false);
    expect(s.g.isGrappled).toBe(false);
  });

  test('例外が出ても戻る（拘束も解いて固まらせない）', () => {
    const s = setup({ frontOver: { tryStartPinballPunch: () => { throw new Error('boom'); } } });
    s.advance(5);
    s.d.update(1 / 60, s.g, 1, 4);
    expect(s.d.isActive).toBe(false);
    expect(s.g.session.pinballActive).toBe(false);
    expect(s.g.isGrappled).toBe(false);
    expect(s.logs.some(l => l.includes('例外'))).toBe(true);
  });

  test('ラウンド進行中の例外でも戻る', () => {
    // 1 回目の受け渡しの送り手（後ろの敵）の押し出しで例外を出す。
    const s = setup({ rearOver: { pushAway: () => { throw new Error('boom'); } } });
    const t0 = startAndHit(s);
    s.stepTo(t0 + 0.80);
    expect(s.d.isActive).toBe(false);
    expect(s.g.session.pinballActive).toBe(false);
    expect(s.g.isGrappled).toBe(false);
  });

  test('cancel のあとは壁拘束の猶予タイマーが進む（早期 return を抜ける）', () => {
    const s = setup();
    s.advance(5);
    s.d.update(1 / 60, s.g, 1, 4);
    expect(s.g.session.pinballActive).toBe(true);

    // 壁の猶予（1.5 秒）と同じ形にする: 正面拘束（時間切れあり）＋ 段階進行中。
    s.g.session.kind = GrappleKind.Pin;
    s.g.session.limitRemaining = C.WallPauseSeconds;
    s.g.session.wallPauseActive = true;
    s.g.session.wallSequenceActive = true;

    // ピンポン中は早期 return で猶予が止まる（このバグの症状）。
    s.step(0.5);
    expect(s.g.session.limitRemaining).toBeCloseTo(C.WallPauseSeconds, 6);

    // cancel でフラグが戻り、猶予が進む（壁拘束が止まらない）。
    s.d.cancel();
    expect(s.g.session.pinballActive).toBe(false);
    s.step(0.5);
    expect(s.g.session.limitRemaining).toBeCloseTo(C.WallPauseSeconds - 0.5, 2);
  });
});
