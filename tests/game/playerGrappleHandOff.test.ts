// PlayerGrapple.HandOff（引き渡し: 即座の入れ替え / 突き飛ばしと受け止め / 正面から後ろへの受け渡し）の移植のテスト。
// 期待値は PlayerGrapple.HandOff.cs の式・定数から出した。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { CombatConstants as C, GrappleKind } from '../../src/core';
import { LaunchOptions } from '../../src/game/launchOptions';
import { GrappleBody, GrappleCaptor, PlayerGrapple, PushContactSeconds, ShoveLandingFraction } from '../../src/game/playerGrapple';
import { PlayerStats } from '../../src/game/playerStats';
import { v3 } from '../../src/unity/math';

const DT = 1 / 60;

class Enemy implements GrappleCaptor {
  isAlive = true;
  isActiveAndEnabled = true;
  isStaggering = false;
  isPushing = true;
  isPinning = true;
  isHandOffLocked = true;
  moveSpeed = 3;
  yaw = 0;
  log: string[] = [];
  constructor(public name: string, public position = v3(0, 0, 0), public forward = v3(0, 0, 1)) {}
  forceStagger() { this.log.push('stagger'); }
  lockForHandOff(s: number) { this.log.push(`lock:${s}`); this.isHandOffLocked = true; }
  releaseHandOffLock() { this.log.push('unlock'); this.isHandOffLocked = false; }
  pushAway() { this.log.push('pushAway'); }
  endPush() { this.log.push('endPush'); }
  beginCatch(s: number) { this.log.push(`catch:${s}`); }
  takeOverHold(s: number) { this.log.push(`takeOver:${s.toFixed(2)}`); }
  place(p: THREE.Vector3, yaw?: number) { this.position = p.clone(); if (yaw !== undefined) this.yaw = yaw; }
}

class Body implements GrappleBody {
  position = v3(0, 0, 0.34);
  yaw = 0;
  faceTowards(d: THREE.Vector3) { this.yaw = Math.atan2(d.x, d.z); }
}

const settings = { AnkleStandoff: 0.85, AnkleLimitSeconds: 1.6, AnkleMashInputs: 8 };

function setup() {
  const stats = new PlayerStats<Enemy>(new LaunchOptions([]));
  const body = new Body();
  const g = new PlayerGrapple<Enemy>(stats, body, settings);
  const a = new Enemy('A', v3(0, 0, 0));
  const b = new Enemy('B', v3(2, 0, 0.34));
  return { stats, body, g, a, b };
}

function run(g: PlayerGrapple<Enemy>, seconds: number) {
  let t = g.now;
  for (let i = 0; i < Math.round(seconds / DT); i++) { t += DT; g.update(DT, t); }
}

describe('即座の引き渡し（たらい回し）', () => {
  test('掴まれたまま相手だけが入れ替わる。もがきの進捗と制限時間はやり直し。解除時刻は更新しない', () => {
    const { g, a, b } = setup();
    g.begin(a, GrappleKind.Pin);
    for (let i = 0; i < 3; i++) g.struggle();
    run(g, 0.5);
    let started: GrappleKind | null = null;
    g.started.on(k => { started = k; });
    g.handOff(b, GrappleKind.Back);
    expect(g.captor).toBe(b);
    expect(g.kind).toBe(GrappleKind.Back);
    expect(g.inputCount).toBe(0);
    expect(g.hasTimeLimit).toBe(false);
    expect(g.isGrappled).toBe(true);
    expect(started).toBe(GrappleKind.Back);
    expect(g.releasedAt).toBeLessThan(0);
  });

  test('掴まれていない・引き渡し中・死んだ相手・同じ相手・死亡中には渡せない', () => {
    const none = setup();
    none.g.handOff(none.b);
    expect(none.g.captor).toBeNull();
    const same = setup();
    same.g.begin(same.a);
    same.g.handOff(same.a);
    expect(same.g.captor).toBe(same.a);
    const dead = setup();
    dead.g.begin(dead.a);
    dead.b.isAlive = false;
    dead.g.handOff(dead.b);
    expect(dead.g.captor).toBe(dead.a);
  });

  test('渡した先の前へ寄せる（掴み方の間合い）。正面の拘束は相手の方を向かせる', () => {
    const { g, body, a, b } = setup();
    g.begin(a, GrappleKind.Back);
    g.handOff(b, GrappleKind.Pin);
    const dist = Math.hypot(body.position.x - b.position.x, body.position.z - b.position.z);
    expect(dist).toBeCloseTo(C.GrabStandoff, 5);
  });
});

describe('突き飛ばしと受け止め（Shove）', () => {
  test('押されている間は isHandingOff。両者を固定し、送り手は押す。接触（0.13 秒）まではその場で踏ん張る', () => {
    const { g, body, a, b } = setup();
    g.begin(a, GrappleKind.Back);
    const start = body.position.clone();
    g.handOff(b, GrappleKind.Back, true);
    expect(g.isHandingOff).toBe(true);
    expect(a.log).toEqual(expect.arrayContaining(['lock:1.3', 'pushAway']));
    expect(b.log).toContain('lock:1.3');
    run(g, PushContactSeconds - 0.04);
    expect(body.position.distanceTo(start)).toBeLessThan(1e-9);
    expect(g.pushPulse).toBe(0);
  });

  test('接触すると突き飛ばされる: pushPulse が 1 から減り、押された向きと距離が決まり、体が受け手へ運ばれる', () => {
    const { g, body, a, b } = setup();
    g.begin(a, GrappleKind.Back);
    g.handOff(b, GrappleKind.Back, true);
    run(g, PushContactSeconds + 0.03);
    expect(g.pushPulse).toBeGreaterThan(0.7);
    expect(g.pushDirection.x).toBeGreaterThan(0.9); // 受け手は +X
    expect(g.recoveryDistance).toBeGreaterThan(1);
    const before = body.position.x;
    run(g, 0.2);
    expect(body.position.x).toBeGreaterThan(before + 0.3);
    expect(g.recoveryPoseWeight).toBeGreaterThan(0.5);
    expect(g.recoveryStep).toBeGreaterThan(0.3);
  });

  test('受け止められると、受け手が受ける。後ろ拘束なら二人で回り込み（handOffTurn）、終わると受け手が拘束を引き継ぐ', () => {
    const { g, body, a, b } = setup();
    g.begin(a, GrappleKind.Back);
    g.handOff(b, GrappleKind.Back, true);
    let started = 0;
    g.started.on(() => { started++; });
    let sawCatch = false, maxTurn = 0;
    for (let i = 0; i < 200 && g.isHandingOff; i++) {
      run(g, DT);
      if (b.log.some(l => l.startsWith('catch:'))) sawCatch = true;
      maxTurn = Math.max(maxTurn, g.handOffTurn);
    }
    expect(sawCatch).toBe(true);
    expect(maxTurn).toBeGreaterThan(0.9);
    expect(g.isHandingOff).toBe(false);
    expect(g.captor).toBe(b);
    expect(g.kind).toBe(GrappleKind.Back);
    expect(started).toBe(1);
    expect(b.log).toContain(`takeOver:${(C.GrappleLimitSeconds + 4).toFixed(2)}`);
    expect(a.log).toContain('endPush');
    // 受け手の後ろ（掴み位置）に収まる
    expect(Math.hypot(body.position.x - b.position.x, body.position.z - b.position.z)).toBeLessThan(0.6);
    // 状態は片付く
    expect(g.pushPulse).toBe(0);
    expect(g.recoveryPoseWeight).toBe(0);
    expect(g.recoveryDistance).toBe(0);
  });

  test('受け止めの間隔は後ろ拘束 0.45 秒、正面 0.32 秒。ピンポン中の引き継ぎは短い（0.65 秒）', () => {
    const back = setup();
    back.g.begin(back.a, GrappleKind.Back);
    back.g.handOff(back.b, GrappleKind.Back, true);
    for (let i = 0; i < 300 && back.g.isHandingOff; i++) run(back.g, DT);
    expect(back.b.log).toContain('catch:0.45');
    const pin = setup();
    pin.g.begin(pin.a, GrappleKind.Back);
    pin.g.handOff(pin.b, GrappleKind.Pin, true);
    for (let i = 0; i < 300 && pin.g.isHandingOff; i++) run(pin.g, DT);
    expect(pin.b.log).toContain('catch:0.32');
    const ball = setup();
    ball.g.begin(ball.a, GrappleKind.Back);
    ball.g.session.pinballActive = true;
    ball.g.handOff(ball.b, GrappleKind.Back, true);
    for (let i = 0; i < 300 && ball.g.isHandingOff; i++) run(ball.g, DT);
    expect(ball.b.log).toContain('takeOver:0.65');
  });

  test('途中で受け手が倒れる・よろける・彼女が倒れると、罰なしで解放し、固定と押し出し状態を戻す', () => {
    const { g, a, b } = setup();
    g.begin(a, GrappleKind.Back);
    g.handOff(b, GrappleKind.Back, true);
    run(g, 0.3);
    b.isStaggering = true;
    run(g, DT * 2);
    expect(g.isGrappled).toBe(false);
    expect(g.isHandingOff).toBe(false);
    // 送り手の固定は Release 内の EndShove が送り手を手放すので解けない（Unity の挙動どおり）。送り手の押しは終わる
    expect(a.log).toContain('endPush');
    expect(b.log).toContain('unlock');
    expect(g.pushPulse).toBe(0);
    expect(g.recoveryStep).toBe(0);
  });

  test('接触待ちの間に送り手が押すのをやめたら解放する', () => {
    const { g, a, b } = setup();
    g.begin(a, GrappleKind.Back);
    g.handOff(b, GrappleKind.Back, true);
    a.isPushing = false;
    run(g, DT * 2);
    expect(g.isGrappled).toBe(false);
    expect(g.isHandingOff).toBe(false);
  });

  test('送り手が死んでいるときは突き飛ばさない', () => {
    const { g, a, b } = setup();
    g.begin(a, GrappleKind.Back);
    a.isAlive = false;
    g.handOff(b, GrappleKind.Back, true);
    expect(g.isHandingOff).toBe(false);
    expect(g.captor).toBe(a);
  });

  test('ShoveLandingFraction は 0.8（姿勢の足運びと同じ値を共有）', () => {
    expect(ShoveLandingFraction).toBe(0.8);
  });
});

describe('正面から後ろへの受け渡し（Pin → Back）', () => {
  test('受け手が後ろへ回り込み、腕を取る（grip）と、受け手だけの羽交い締めへ切り替わる', () => {
    const { g, body, a, b } = setup();
    g.begin(a, GrappleKind.Pin);
    expect(g.tryStartPinHandOff(b)).toBe(true);
    expect(g.isPreparingPinHandOff).toBe(true);
    b.position = v3(0, 0, 1.8); // 彼女の後ろ（彼女は押さえつけてくる送り手の方 = −Z を向くので、背中は +Z 側）
    let started = 0;
    g.started.on(() => { started++; });
    let grip = 0;
    for (let i = 0; i < 90 && g.captor === a; i++) { run(g, DT); grip = Math.max(grip, g.pinHandOffGrip(b)); }
    expect(g.captor).toBe(b);
    expect(g.kind).toBe(GrappleKind.Back);
    expect(g.isPreparingPinHandOff).toBe(false);
    expect(grip).toBeGreaterThan(0.5);
    expect(started).toBe(1);
    expect(b.log).toContain(`takeOver:${(C.GrappleLimitSeconds + 4).toFixed(2)}`);
    expect(a.log).toContain('lock:0.24');
    // 受け手は彼女の真後ろ（BackGrabStandoff）に着いている
    expect(b.position.z).toBeCloseTo(body.position.z + C.BackGrabStandoff, 3);
  });

  test('二重には始められない。引き渡し中・拘束していない間も不可', () => {
    const { g, a, b } = setup();
    expect(g.tryStartPinHandOff(b)).toBe(false);
    g.begin(a, GrappleKind.Pin);
    expect(g.tryStartPinHandOff(b)).toBe(true);
    expect(g.tryStartPinHandOff(new Enemy('C'))).toBe(false);
  });

  test('待機中に拘束が解けたら、受け手の固定を残さない。猶予（1.05 秒）が過ぎても打ち切る', () => {
    const early = setup();
    early.g.begin(early.a, GrappleKind.Pin);
    early.g.tryStartPinHandOff(early.b);
    early.g.release();
    expect(early.b.log).toContain('unlock');
    expect(early.g.isPreparingPinHandOff).toBe(false);

    const late = setup();
    late.g.begin(late.a, GrappleKind.Pin);
    late.g.tryStartPinHandOff(late.b);
    late.b.place(v3(50, 0, 0)); // 遠すぎて届かない
    run(late.g, 1.2);
    expect(late.g.isPreparingPinHandOff).toBe(false);
    expect(late.g.captor).toBe(late.a);
    expect(late.b.log).toContain('unlock');
  });
});
