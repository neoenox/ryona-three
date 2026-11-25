// PlayerGrapple（掴まれた状態。Hold / Escape / Release / BearHug）の移植のテスト。期待値は PlayerGrapple*.cs の式・定数から出した。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { BodyPart, CombatConstants as C, GrappleKind, ResistanceMath } from '../../src/core';
import { LaunchOptions } from '../../src/game/launchOptions';
import { GrappleBody, GrappleCaptor, HugStage, PlayerGrapple } from '../../src/game/playerGrapple';
import { PlayerStats } from '../../src/game/playerStats';
import { v3 } from '../../src/unity/math';

const DT = 1 / 60;

class FakeCaptor implements GrappleCaptor {
  isAlive = true;
  isActiveAndEnabled = true;
  staggered = 0;
  held = 0;
  constructor(public position = v3(0, 0, 0), public forward = v3(0, 0, 1)) {}
  forceStagger(s: number) { this.staggered = s; }
  holdFire(s: number) { this.held = s; }
}

class FakeBody implements GrappleBody {
  position = v3(0, 0, 1.4);
  yaw = 0;
  faced: THREE.Vector3 | null = null;
  faceTowards(d: THREE.Vector3) { this.faced = d.clone(); }
}

const settings = { AnkleStandoff: 0.85, AnkleLimitSeconds: 1.6, AnkleMashInputs: 8 };

function setup() {
  const stats = new PlayerStats<FakeCaptor>(new LaunchOptions([]));
  const body = new FakeBody();
  const g = new PlayerGrapple<FakeCaptor>(stats, body, settings);
  const captor = new FakeCaptor();
  return { stats, body, g, captor };
}

function run(g: PlayerGrapple<FakeCaptor>, seconds: number, strugglePressed = false) {
  let t = g.now;
  for (let i = 0; i < Math.round(seconds / DT); i++) { t += DT; g.update(DT, t, strugglePressed); }
}

describe('掴まれる（Hold）', () => {
  test('掴まれると isGrappled になり、種類と必要入力数・制限時間が決まる', () => {
    const { g, captor } = setup();
    let began: GrappleKind | null = null;
    g.started.on(k => { began = k; });
    expect(g.begin(captor, GrappleKind.Pin)).toBe(true);
    expect(began).toBe(GrappleKind.Pin);
    expect(g.isGrappled).toBe(true);
    expect(g.kind).toBe(GrappleKind.Pin);
    expect(g.captor).toBe(captor);
    expect(g.requiredInputs).toBeCloseTo(ResistanceMath.requiredInputs(GrappleKind.Pin), 6);
    expect(g.session.limitRemaining).toBeCloseTo(C.GrappleLimitSeconds, 6);
    expect(g.hasTimeLimit).toBe(true);
  });

  test('後ろ拘束は時間切れが無い。ベアハッグ・足取りの制限時間は種類ごと', () => {
    const { g, captor } = setup();
    expect(g.holdDuration(GrappleKind.Back)).toBe(Infinity);
    expect(g.holdDuration(GrappleKind.BearHug)).toBeCloseTo(C.BearHugLimitSeconds, 6);
    expect(g.holdDuration(GrappleKind.AnkleGrab)).toBeCloseTo(1.6, 6);
    g.begin(captor, GrappleKind.Back);
    expect(g.hasTimeLimit).toBe(false);
    expect(g.remaining).toBe(0);
  });

  test('腕が壊れているほど逃げにくい（必要入力数が最大 1.25 倍）', () => {
    const healthy = setup(), hurt = setup();
    hurt.stats.state.body.apply(BodyPart.Arms, 100);
    healthy.g.begin(healthy.captor, GrappleKind.Back);
    hurt.g.begin(hurt.captor, GrappleKind.Back);
    expect(hurt.g.requiredInputs).toBeGreaterThan(healthy.g.requiredInputs * 1.2);
  });

  test('拘束中・死亡中は新しく掴まれない。手首ロックの猶予中も拒む。ロックの罰は必要入力数に掛かる', () => {
    const a = setup();
    expect(a.g.begin(a.captor)).toBe(true);
    expect(a.g.begin(new FakeCaptor())).toBe(false);
    const b = setup();
    b.stats.state.applyHpDamage(1000);
    expect(b.g.begin(b.captor)).toBe(false);
    const c = setup();
    c.g.hooks.wristPenalty = () => 'refuse';
    expect(c.g.begin(c.captor)).toBe(false);
    const d = setup();
    d.g.hooks.wristPenalty = () => ({ escapeNeedScale: 2 });
    d.g.begin(d.captor, GrappleKind.Back);
    expect(d.g.requiredInputs).toBeCloseTo(ResistanceMath.requiredInputs(GrappleKind.Back) * 2, 6);
  });

  test('引き寄せ: 後ろは密着（BackGrabStandoff）、押さえつけは正面へ向かせる。高さは変えない', () => {
    const back = setup();
    back.g.begin(back.captor, GrappleKind.Back);
    expect(back.body.position.distanceTo(v3(0, 0, C.BackGrabStandoff))).toBeLessThan(1e-9);
    expect(back.body.faced).toBeNull();
    const pin = setup();
    pin.body.position = v3(0, 0.2, 1.4);
    pin.g.begin(pin.captor, GrappleKind.Pin);
    expect(pin.body.position.z).toBeCloseTo(C.GrabStandoff, 9);
    expect(pin.body.position.y).toBeCloseTo(0.2, 9);
    expect(pin.body.faced!.z).toBeLessThan(0); // 相手（原点）の方を向く
  });

  test('壁押さえつけは「相手の前」へ引き寄せない（位置は壁の段階が決める）', () => {
    const { g, captor, body } = setup();
    g.session.isWall = true;
    g.begin(captor, GrappleKind.Pin);
    expect(body.position.z).toBeCloseTo(1.4, 9);
  });

  test('掴まれると移動が止まる', () => {
    const { g, captor, stats } = setup();
    stats.isMoving = true;
    g.begin(captor);
    expect(stats.isMoving).toBe(false);
  });
});

describe('もがく・解ける（Struggle / Escape / Fail / Release）', () => {
  test('必要回数ぶんもがくと振りほどく: 掴んでいた側がよろけ、解除時刻が残る', () => {
    const { g, captor } = setup();
    g.begin(captor, GrappleKind.Back);
    let escaped = 0;
    g.escaped.on(() => { escaped++; });
    g.now = 5;
    const need = Math.ceil(g.requiredInputs);
    for (let i = 0; i < need - 1; i++) g.struggle();
    expect(g.isGrappled).toBe(true);
    expect(g.progress).toBeGreaterThan(0.5);
    g.struggle();
    expect(g.isGrappled).toBe(false);
    expect(escaped).toBe(1);
    expect(captor.staggered).toBeCloseTo(C.GrappleEscapeStun, 6);
    expect(g.releasedAt).toBe(5);
    expect(g.captor).toBeNull();
  });

  test('もがきの抑制中は入力を数えない。抑制は時間で減り、解除もできる', () => {
    const { g, captor } = setup();
    g.begin(captor, GrappleKind.Back);
    g.suppressStruggle(0.5);
    g.struggle();
    expect(g.inputCount).toBe(0);
    run(g, 0.6);
    g.struggle();
    expect(g.inputCount).toBe(1);
    g.suppressStruggle(10);
    g.clearStruggleSuppression();
    g.struggle();
    expect(g.inputCount).toBe(2);
  });

  test('もがくと strugglePulse が 1 になり、時間で減る', () => {
    const { g, captor } = setup();
    g.begin(captor, GrappleKind.Back);
    g.struggle();
    expect(g.strugglePulse).toBe(1);
    run(g, 0.1);
    expect(g.strugglePulse).toBeLessThan(0.7); // 抑制なしでは 4/秒で減る
  });

  test('押さえつけの時間切れ（Fail）: 解放され、腹ダメージをダウンとして消化する。後ろ拘束は切れない', () => {
    const pin = setup();
    pin.g.begin(pin.captor, GrappleKind.Pin);
    let failed = 0, released = 0;
    pin.g.failed.on(() => { failed++; });
    pin.g.released.on(() => { released++; });
    run(pin.g, C.GrappleLimitSeconds + 0.1);
    expect(pin.g.isGrappled).toBe(false);
    expect(failed).toBe(1);
    expect(released).toBe(1);

    const back = setup();
    back.g.begin(back.captor, GrappleKind.Back);
    run(back.g, 30);
    expect(back.g.isGrappled).toBe(true);
  });

  test('足取りは、振りほどけなければ前へ転ぶ（ダウン）。拘束を解いた直後、周りの敵は追撃を待たされる', () => {
    const { g, captor, stats } = setup();
    const other = new FakeCaptor(v3(2, 0, 1.4));
    const far = new FakeCaptor(v3(20, 0, 0));
    g.hooks.nearbyEnemies = () => [captor, other, far];
    g.begin(captor, GrappleKind.AnkleGrab);
    run(g, settings.AnkleLimitSeconds + 0.1);
    expect(g.isGrappled).toBe(false);
    expect(stats.isDown).toBe(true);
    expect(other.held).toBeCloseTo(C.GrappleReleaseGraceSeconds, 6);
    expect(captor.held).toBe(0); // 掴んでいた本人は除く
    expect(far.held).toBe(0); // 6m より遠い敵は除く
  });

  test('Release は、実際に解けたときだけ解除時刻を進める。掴まれていなければ何も起きない', () => {
    const { g, captor } = setup();
    g.now = 3;
    g.release();
    expect(g.releasedAt).toBeLessThan(0);
    g.begin(captor);
    g.now = 4;
    g.release();
    expect(g.releasedAt).toBe(4);
  });

  test('掴んでいた相手が倒れたら、罰なしで解放する。彼女が倒れても解放する', () => {
    const a = setup();
    a.g.begin(a.captor);
    a.captor.isAlive = false;
    run(a.g, DT * 2);
    expect(a.g.isGrappled).toBe(false);
    const b = setup();
    b.g.begin(b.captor);
    b.stats.state.applyHpDamage(1000);
    run(b.g, DT * 2);
    expect(b.g.isGrappled).toBe(false);
  });

  test('正面の拘束は、逃げられる猶予（FrontGrappleEscapeSeconds）が減る。後ろ拘束・足取りには無い', () => {
    const pin = setup();
    pin.g.begin(pin.captor, GrappleKind.Pin);
    expect(pin.g.frontEscapeRemaining).toBeCloseTo(C.FrontGrappleEscapeSeconds, 6);
    run(pin.g, 1.0);
    expect(pin.g.frontEscapeRemaining).toBeCloseTo(C.FrontGrappleEscapeSeconds - 1.0, 1);
    expect(pin.g.frontEscapePoseWeight).toBeGreaterThan(0.9);
    const back = setup();
    back.g.begin(back.captor, GrappleKind.Back);
    expect(back.g.frontEscapeRemaining).toBe(0);
  });

  test('正面でもがくと frontEscapeEffort が上がる（0.30 秒で満ちる）', () => {
    const { g, captor } = setup();
    g.begin(captor, GrappleKind.Pin);
    run(g, 0.1);
    g.struggle();
    run(g, 0.3);
    expect(g.frontEscapeEffort).toBeGreaterThan(0.9);
  });
});

describe('膝蹴り（押さえつけ）', () => {
  test('蹴るたびに数が増え、0.18 秒は形を保ってから 4/秒で減衰する', () => {
    const { g, captor } = setup();
    g.begin(captor, GrappleKind.Pin);
    g.kickKnee();
    expect(g.kneeCount).toBe(1);
    run(g, 0.1);
    expect(g.kneePulse).toBe(1);
    run(g, 0.5);
    expect(g.kneePulse).toBe(0);
  });

  test('膝の合間は腹を晒す（kneeResetLift）。5 発食らい切ると脱力する（kneeExhaustion）。壁では出ない', () => {
    const { g, captor } = setup();
    g.begin(captor, GrappleKind.Pin);
    g.kickKnee();
    run(g, 0.18 + 0.15); // 減衰して 0.45 を下回る
    expect(g.kneeResetLift).toBeGreaterThan(0);
    expect(g.kneeExhaustion).toBe(0);
    for (let i = 0; i < C.PinKneeCount - 1; i++) g.kickKnee();
    run(g, 0.18 + 0.2);
    expect(g.kneeCount).toBe(C.PinKneeCount);
    expect(g.kneeExhaustion).toBeGreaterThan(0);
    expect(g.kneeResetLift).toBe(0);
    g.session.isWall = true;
    expect(g.kneeExhaustion).toBe(0);
  });
});

describe('ベアハッグ', () => {
  test('締め付け: Rest → Pull（0.12s）→ Contact（0.10s）→ Release（0.30s）→ Rest。密着の瞬間だけダメージ', () => {
    const { g, captor } = setup();
    g.begin(captor, GrappleKind.BearHug);
    expect(g.hugStageNow).toBe(HugStage.Rest);
    g.squeeze();
    expect(g.hugStageNow).toBe(HugStage.Pull);
    expect(g.isBearHugContact).toBe(false);
    run(g, 0.13);
    expect(g.hugStageNow).toBe(HugStage.Contact);
    expect(g.isBearHugContact).toBe(true);
    run(g, 0.11);
    expect(g.hugStageNow).toBe(HugStage.Release);
    expect(g.isBearHugContact).toBe(false);
    run(g, 0.31);
    expect(g.hugStageNow).toBe(HugStage.Rest);
    expect(g.squeezePulse).toBe(0);
  });

  test('密着すると体が相手へ寄る（BearHugStandoff − 0.16 × 密着度）。離すと元へ戻る', () => {
    const { g, captor, body } = setup();
    g.begin(captor, GrappleKind.BearHug);
    run(g, 0.1);
    const rest = body.position.z;
    expect(rest).toBeCloseTo(C.BearHugStandoff, 2);
    g.squeeze();
    run(g, 0.2);
    expect(body.position.z).toBeLessThan(rest - 0.1);
    run(g, 0.5);
    expect(body.position.z).toBeCloseTo(C.BearHugStandoff, 2);
  });

  test('引き寄せの勢い（pullPulse）は中盤で最大、密着で 0 へ戻る。密着度は 0..1', () => {
    const { g, captor } = setup();
    g.begin(captor, GrappleKind.BearHug);
    g.squeeze();
    let peak = 0, squeezeMax = 0;
    for (let i = 0; i < 60; i++) {
      run(g, DT);
      peak = Math.max(peak, g.pullPulse);
      squeezeMax = Math.max(squeezeMax, g.squeezePulse);
    }
    expect(peak).toBeGreaterThan(0.9);
    expect(squeezeMax).toBe(1);
    expect(g.pullPulse).toBeLessThan(0.05);
  });

  test('抱え上げ: 逃げる猶予が尽きるか締め付けが始まると上がる。解放で下がる', () => {
    const { g, captor } = setup();
    g.begin(captor, GrappleKind.BearHug);
    run(g, 0.5);
    expect(g.liftPulse).toBe(0); // 猶予の間は上がらない
    g.squeeze();
    run(g, 0.5);
    expect(g.liftPulse).toBe(1);
    g.release();
    run(g, 0.3);
    expect(g.liftPulse).toBe(0);
  });

  test('ベアハッグ以外では squeeze しても何も起きない', () => {
    const { g, captor } = setup();
    g.begin(captor, GrappleKind.Pin);
    g.squeeze();
    expect(g.hugStageNow).toBe(HugStage.Rest);
  });
});

describe('壁の見た目の重み', () => {
  test('壁押さえつけの重みは Slam 以降で上がり、抜けるのは 0.25 秒。手首の貼り付きは Held で 0.40 秒', () => {
    const { g, captor } = setup();
    g.session.isWall = true;
    g.begin(captor, GrappleKind.Pin);
    g.session.setStage(4); // Slam
    run(g, 0.3);
    expect(g.wallPinWeight).toBe(1);
    expect(g.wallAdhereWeight).toBe(0);
    g.session.setStage(8); // Held
    run(g, 0.41);
    expect(g.wallAdhereWeight).toBe(1);
    g.session.clearWall();
    g.release();
    run(g, 0.26);
    expect(g.wallPinWeight).toBe(0);
    run(g, 0.15);
    expect(g.wallAdhereWeight).toBe(0);
  });

  test('壁の移動中・投げ捨ては、壁側の進行（hooks）が走り、時間切れの判定は走らない', () => {
    const { g, captor } = setup();
    g.session.isWall = true;
    g.begin(captor, GrappleKind.Pin);
    g.session.setStage(3); // Throw
    let transitions = 0;
    g.hooks.tickWallTransition = () => { transitions++; };
    run(g, 0.1);
    expect(transitions).toBeGreaterThan(0);
    expect(g.isStruggleSuppressed).toBe(true); // Throw〜Lean はもがけない
    g.session.setStage(9); // TossWindup（投げ捨て）
    let tosses = 0;
    g.hooks.tickWallToss = () => { tosses++; };
    run(g, 0.1);
    expect(tosses).toBeGreaterThan(0);
  });

  test('壁の段階が Held のまま時間切れになったら、投げ捨てへ（解放しない）。壁の段階進行が動いている間は時間切れにならない', () => {
    const a = setup();
    a.g.session.isWall = true;
    a.g.begin(a.captor, GrappleKind.Pin);
    a.g.session.setStage(8);
    let tossed = 0;
    a.g.hooks.beginWallToss = () => { tossed++; };
    a.g.fail();
    expect(tossed).toBe(1);
    expect(a.g.isGrappled).toBe(true);

    const b = setup();
    b.g.session.isWall = true;
    b.g.session.wallSequenceActive = true;
    b.g.begin(b.captor, GrappleKind.Pin);
    b.g.session.setStage(8);
    run(b.g, C.GrappleLimitSeconds + 1);
    expect(b.g.isGrappled).toBe(true);
  });
});
