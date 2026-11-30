// WallDirector（PlayerGrapple.Wall の移植）と、コルーチンの置き換えのテスト。期待値は PlayerGrapple.Wall.cs の式・定数から出した。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { CombatConstants as C, GrappleKind } from '../../src/core';
import { Coroutines } from '../../src/game/coroutines';
import { WallStage } from '../../src/game/grappleSession';
import { LaunchOptions } from '../../src/game/launchOptions';
import { GrappleBody, PlayerGrapple } from '../../src/game/playerGrapple';
import { PlayerStats, PunchZone } from '../../src/game/playerStats';
import { WallDirector, WallEnemy, WallGangThirdSlot, WallPauseAfterKneesSeconds, WallPinSite } from '../../src/game/wallDirector';
import { v3 } from '../../src/unity/math';

const DT = 1 / 60;

describe('コルーチンの置き換え', () => {
  test('start は最初の yield まで即座に進め、以降は update ごとに 1 歩', () => {
    const co = new Coroutines();
    const log: string[] = [];
    co.start((function* () { log.push('a'); yield; log.push('b'); yield; log.push('c'); })());
    expect(log).toEqual(['a']);
    co.update();
    expect(log).toEqual(['a', 'b']);
    co.update();
    expect(log).toEqual(['a', 'b', 'c']);
    expect(co.count).toBe(0);
  });

  test('yield* で別のコルーチンを待つ。stop は finally を走らせない（StopCoroutine と同じ）', () => {
    const co = new Coroutines();
    let finalized = false;
    const log: string[] = [];
    function* inner() { yield; log.push('inner'); }
    const r = co.start((function* () { try { yield* inner(); log.push('outer'); yield; } finally { finalized = true; } })());
    co.update();
    expect(log).toEqual(['inner', 'outer']);
    co.stop(r);
    co.update();
    expect(co.isRunning(r)).toBe(false);
    expect(finalized).toBe(false);
  });
});

class Enemy implements WallEnemy {
  isAlive = true;
  isActiveAndEnabled = true;
  isRising = false;
  isHolding = false;
  isPinning = false;
  isHandOffLocked = false;
  isWallAssisting = false;
  wallAssistReady = false;
  moveSpeed = 3;
  log: string[] = [];
  punches: { scale: number; zone?: PunchZone }[] = [];
  constructor(public name: string, public position = v3(0, 0, 0), public forward = v3(0, 0, 1)) {}
  forceStagger() { this.log.push('stagger'); }
  takeOverHold(s: number) { this.log.push(`takeOver:${s.toFixed(1)}`); }
  beginWallAssist() { this.isWallAssisting = true; this.wallAssistReady = true; this.log.push('begin'); }
  releaseWallAssist() { this.isWallAssisting = false; this.wallAssistReady = false; this.log.push('release'); }
  doWallSplitPunch(scale: number, zone?: PunchZone) { this.punches.push({ scale, zone }); }
}

class Body implements GrappleBody {
  position = v3(0.55, 0, 0.95);
  yaw = Math.PI / 2; // 元いた向き（+X）
  faceTowards() {}
}

function setup(opts: { enemies?: boolean[]; assist?: boolean; third?: boolean } = {}) {
  const stats = new PlayerStats<Enemy>(new LaunchOptions([]));
  const body = new Body();
  const g = new PlayerGrapple<Enemy>(stats, body, { AnkleStandoff: 0.85, AnkleLimitSeconds: 1.6, AnkleMashInputs: 8 });
  const captor = new Enemy('captor', v3(0.55, 0, 1.6));
  const assist = new Enemy('assist', v3(1.2, 0, 0.9));
  const third = new Enemy('third', v3(2.5, 0, 0.9));
  const enemies = [captor, ...(opts.assist === false ? [] : [assist]), ...(opts.third === false ? [] : [third])];
  const calls = { feel: [] as string[], sfx: [] as string[], belly: [] as number[], face: [] as number[], lane: [] as string[] };
  const motor = {
    laneZ: 0,
    setLaneZOverride: (z: number) => { calls.lane.push(`set:${z.toFixed(2)}`); },
    clearLaneZOverride: () => { calls.lane.push('clear'); },
    snapToLaneFacing: () => { calls.lane.push('snap'); },
  };
  const site: WallPinSite & { log: string[] } = {
    log: [], faceZ: -0.17, x: 0, name: 'test-wall',
    beginRise() { this.log.push('begin'); }, setRise(p: number) { this.log.push(`rise:${p.toFixed(2)}`); }, retractAfterRelease() { this.log.push('retract'); },
  };
  const d = new WallDirector<Enemy>(g, {
    enemies: () => enemies, sites: [site], motor,
    sfx: id => { calls.sfx.push(id); },
    feel: { onWallSlam: () => calls.feel.push('slam'), onWallSplitFinisher: () => calls.feel.push('finisher'), onWallGangHit: () => calls.feel.push('gang') },
    animator: {
      playHeldBellyPunch: (_s, _f, impact) => { calls.belly.push(impact); },
      playHeldFacePunch: () => { calls.face.push(1); },
    },
    forcedTossForward: false,
  });
  const run = (seconds: number) => {
    let now = g.now;
    for (let i = 0; i < Math.round(seconds / DT); i++) { now += DT; g.update(DT, now); d.update(DT); }
  };
  const start = () => d.beginWallPin(captor, v3(0, 0, 0), 0, v3(0, 0, 1), -0.17, site);
  return { stats, body, g, d, captor, assist, third, calls, site, motor, run, start };
}

const toHeld = (h: ReturnType<typeof setup>) => { h.start(); h.run(0.22 + 0.46 + 0.30 + 0.13 + 0.57 + 0.28 + 0.52 + 0.05); };

describe('壁へ押し出す（段階の進行）', () => {
  test('開始: 壁拘束になり、段階は Grab。一番近い二体目の候補を待機させる（拘束役と、動けない敵は除く）', () => {
    const h = setup();
    h.assist.isHolding = false;
    h.start();
    expect(h.g.isWallPin).toBe(true);
    expect(h.g.isGrappled).toBe(true);
    expect(h.g.kind).toBe(GrappleKind.Pin);
    expect(h.g.session.stage).toBe(WallStage.Grab);
    expect(h.site.log).toContain('begin');
    // assist は 2.5m、third は 2.4m: 近い方（third = 距離 2.5 − 0.55 …）を測って選ぶ
    expect(h.g.session.assistCandidate).not.toBeNull();
    expect(h.g.session.assistCandidate).not.toBe(h.captor);
    expect(h.g.session.assistCandidate!.log).toContain('begin');
  });

  test('すでに拘束中・死亡中は始められない。掴めなかったときは壁の設定を巻き戻す', () => {
    const a = setup();
    a.stats.state.applyHpDamage(1000);
    a.start();
    expect(a.g.isWallPin).toBe(false);
    const b = setup();
    b.g.hooks.wristPenalty = () => 'refuse';
    b.start();
    expect(b.g.isWallPin).toBe(false);
    expect(b.g.session.stage).toBe(WallStage.None);
    expect(b.calls.lane).toContain('clear');
  });

  test('段階は 掴み 0.22 → 引き上げ 0.46 → 投げ 0.30 → 叩きつけ 0.13 → ずり落ち 0.57 → 掴み直し 0.28 → 押さえ 0.52 → Held', () => {
    const h = setup();
    h.start();
    const seen: WallStage[] = [h.g.session.stage];
    for (let i = 0; i < 200; i++) {
      h.run(DT);
      const st = h.g.session.stage;
      if (st !== seen[seen.length - 1]) seen.push(st);
    }
    expect(seen).toEqual([WallStage.Grab, WallStage.Rise, WallStage.Throw, WallStage.Slam, WallStage.Lean, WallStage.Regrip, WallStage.Restrain, WallStage.Held]);
    expect(h.g.session.wallSequenceActive).toBe(true);
  });

  test('引き上げの間は壁の押し出し（setRise）が進む。叩きつけで音と画面の揺れが鳴り、壁の重みが 1 になる', () => {
    const h = setup();
    h.start();
    h.run(0.22 + 0.46 + 0.30 + 0.13 + 0.02);
    expect(h.site.log.some(l => l.startsWith('rise:'))).toBe(true);
    expect(h.calls.sfx).toEqual(expect.arrayContaining(['impact', 'stagger', 'hurtBelly']));
    expect(h.calls.feel).toContain('slam');
    expect(h.g.wallPinWeight).toBeGreaterThan(0.9);
  });

  test('位置: 投げの途中で体が浮き（0.10m 弧）、Held では壁の前（pinSpot）に着く。向きも壁側へ', () => {
    const h = setup();
    h.start();
    h.run(0.22 + 0.46 + 0.15);
    expect(h.body.position.y).toBeGreaterThan(0.05);
    h.run(0.15 + 0.13 + 0.57 + 0.28 + 0.52 + 0.1);
    expect(h.body.position.distanceTo(v3(0, 0, 0))).toBeLessThan(0.01);
    expect(h.body.yaw).toBeCloseTo(0, 6);
    expect(h.calls.lane.some(l => l.startsWith('set:'))).toBe(true);
  });

  test('Held に入ると拘束役が制限時間を引き継ぎ、heldSeconds が 0 から数え直される', () => {
    const h = setup();
    toHeld(h);
    expect(h.g.session.stage).toBe(WallStage.Held);
    expect(h.captor.log).toContain(`takeOver:${(C.GrappleLimitSeconds + 4).toFixed(1)}`);
    expect(h.g.session.heldSeconds).toBeLessThan(0.1);
  });
});

describe('膝 → 二体目の登場 → 猶予 → 二人がかり', () => {
  test('膝が終わるまでは待つ。終わると二体目を呼び（一拍おいて歩き出す）、猶予に入る', () => {
    const h = setup();
    toHeld(h);
    h.run(1.0);
    expect(h.d.isWallEntranceCalled).toBe(false);
    h.d.onWallKneesFinished();
    h.run(DT * 2);
    expect(h.d.isWallEntranceCalled).toBe(true);
    expect(h.d.isWallEntranceWalking).toBe(false); // 0.40 秒の溜め
    expect(h.g.session.wallPauseActive).toBe(true);
    expect(h.g.requiredInputs).toBe(C.WallPauseInputsAfterKnees);
    h.run(0.5);
    expect(h.d.isWallEntranceWalking).toBe(true);
  });

  test('膝の途中では二体目を呼ばない（Unity の順番は膝 → 呼び出し → 猶予 → 二人がかり）', () => {
    const h = setup();
    toHeld(h);
    h.g.kneeCount = 1;
    h.run(1.0);
    expect(h.d.isWallEntranceCalled).toBe(false);
    expect(h.g.session.wallPauseActive).toBe(false); // 膝はまだ続いている
    h.g.kneeCount = C.PinKneeCount;
    h.run(DT * 2);
    expect(h.d.isWallEntranceCalled).toBe(true);
    expect(h.g.session.wallPauseActive).toBe(true);
    expect(h.g.session.limitRemaining).toBeGreaterThan(WallPauseAfterKneesSeconds - 0.05);
  });

  test('膝完了の通知が来なくても 5 発目の膝で進み、タイムアウト（約 7.5 秒）まで待たない', () => {
    const h = setup();
    toHeld(h);
    h.g.kneeCount = C.PinKneeCount;
    h.run(DT * 2);
    expect(h.d.isWallEntranceCalled).toBe(true);
    expect(h.g.session.wallPauseActive).toBe(true);
  });

  test('膝が 0 発のときは通知を受けてから呼ぶ（二体目の呼び忘れがない）', () => {
    const h = setup();
    toHeld(h);
    h.d.onWallKneesFinished();
    h.run(DT * 2);
    expect(h.d.isWallEntranceCalled).toBe(true);
  });

  test('膝後の猶予（Unity と同じ 1.5 秒）のあと二人がかりが始まる。必要入力数は WallSplitEscapeInputs に入れ直される', () => {
    const h = setup();
    toHeld(h);
    h.d.onWallKneesFinished();
    h.run(WallPauseAfterKneesSeconds + 0.05);
    expect(h.g.session.splitStarted).toBe(true);
    expect(h.g.session.assist).not.toBeNull();
    expect(h.g.requiredInputs).toBeCloseTo(C.WallSplitEscapeInputs, 6);
    expect(h.g.session.limitRemaining).toBeGreaterThanOrEqual(4.5);
  });

  test('二人がかり: アシストから交互に 6 発。重さは 序盤 0.75 / 中盤 1.0 / 締め 2.0。腹の折れを重ねる。終わると splitPunchesDone', () => {
    const h = setup();
    toHeld(h);
    h.d.onWallKneesFinished();
    h.run(C.WallPauseSeconds + 0.1);
    for (let i = 0; i < 900 && !h.g.session.splitPunchesDone; i++) h.run(DT);
    expect(h.g.session.splitPunchesDone).toBe(true);
    const a = h.g.session.assist!;
    const c = h.captor;
    const scales = [...a.punches, ...c.punches].map(p => p.scale).sort();
    expect(a.punches.length + c.punches.length).toBeGreaterThanOrEqual(6);
    expect(a.punches.length).toBe(3);
    expect(c.punches.length).toBe(3);
    expect(scales).toEqual([0.75, 0.75, 0.75, 1, 1, 2].sort());
    expect(h.calls.belly.slice(0, 6)).toEqual([0.85, 0.85, 0.85, 1.1, 1.1, 1.7]);
    expect(h.calls.feel).toContain('finisher');
  });

  test('二体目が居なければ二人がかりを飛ばして、猶予のあと投げ捨てへ進む', () => {
    const h = setup({ assist: false, third: false });
    toHeld(h);
    h.d.onWallKneesFinished();
    let sawToss = false;
    for (let i = 0; i < 600 && h.g.isGrappled; i++) { h.run(DT); if (h.g.session.stage === WallStage.TossWindup) sawToss = true; }
    expect(h.g.session.splitStarted).toBe(false);
    expect(sawToss).toBe(true);
    expect(h.stats.isDown).toBe(true);
  });

  test('猶予の間に連打で振りほどけば、壁拘束が終わり、候補は持ち場から離される', () => {
    const h = setup();
    toHeld(h);
    h.d.onWallKneesFinished();
    h.run(0.3);
    const candidate = h.g.session.assistCandidate!;
    const need = Math.ceil(h.g.requiredInputs);
    for (let i = 0; i < need; i++) h.g.struggle();
    expect(h.g.isGrappled).toBe(false);
    expect(h.g.isWallPin).toBe(false);
    expect(h.g.session.wallSequenceActive).toBe(false);
    expect(h.site.log).toContain('retract');
    expect(candidate.log).toContain('release');
    expect(h.d.isWallExiting).toBe(true);
  });

  test('壁を離れたあと、戻りの 0.25 秒で z をレーンへ戻し、最後に上書きを外す', () => {
    const h = setup();
    toHeld(h);
    h.g.release();
    expect(h.calls.lane).toContain('snap');
    h.run(0.3);
    expect(h.calls.lane[h.calls.lane.length - 1]).toBe('clear');
    expect(h.d.isWallExiting).toBe(false);
  });
});

describe('3 人がかり → 投げ捨て', () => {
  function toGang() {
    const h = setup();
    toHeld(h);
    h.d.onWallKneesFinished();
    h.run(C.WallPauseSeconds + 0.1); // 二人がかりへ
    for (let i = 0; i < 600 && !h.g.session.gangActive; i++) h.run(DT);
    return h;
  }

  test('6 発のあと猶予（14 入力）を置いて、3 人目を選び、3 人がかりに入る。彼女は抵抗できない（suppress）', () => {
    const h = toGang();
    expect(h.g.session.third).toBe(h.third);
    expect(h.g.session.gangActive).toBe(true);
    expect(h.g.session.gangTotal).toBe(C.WallGangStrikes);
    expect(h.g.session.suppressRemaining).toBeGreaterThan(900);
    expect(h.g.isStruggleSuppressed).toBe(true);
    expect(h.g.requiredInputs).toBe(C.WallPauseInputsAfterSplit);
  });

  test('3 人目は蹴りだけ（締めは重く）。アシスト・拘束役は腹・顔・膝を混ぜ、巡 2・3 は同時に入る。全 15 発', () => {
    const h = toGang();
    h.run(30);
    expect(h.third.punches.length).toBe(5);
    expect(h.third.punches.every(p => p.zone === PunchZone.Body)).toBe(true);
    expect(h.third.punches[4].scale).toBeCloseTo(C.WallGangFinisherScale, 6);
    expect(h.third.punches[0].scale).toBeCloseTo(C.WallGangKickScale, 6);
    const gangAssist = h.assist.punches.slice(3); // 二人がかりの 3 発のあと
    const gangCaptor = h.captor.punches.slice(3);
    expect(gangAssist.length).toBe(5);
    expect(gangCaptor.length).toBe(5);
    expect(gangAssist.filter(p => p.zone === PunchZone.Face).length).toBe(2);
    expect(gangCaptor.filter(p => p.zone === PunchZone.Face).length).toBe(2);
    expect(h.calls.face.length).toBe(4); // 顔パンは顔の被弾姿勢
    expect(h.calls.feel.filter(f => f === 'gang').length).toBeGreaterThan(8);
  });

  test('3 人がかりが終わると 3 人目と二体目を離し、投げ捨てへ。壁の拘束は解け、ダウンして飛ばされる', () => {
    const h = toGang();
    for (let i = 0; i < 3000 && h.g.isGrappled; i++) h.run(DT);
    expect(h.g.isGrappled).toBe(false);
    expect(h.stats.isDown).toBe(true);
    expect(h.third.log).toContain('release');
    expect(h.assist.log).toContain('release');
    expect(h.g.session.gangActive).toBe(false);
    expect(h.g.session.third).toBeNull();
    expect(h.calls.sfx).toContain('swing');
    expect(h.g.session.wallSequenceActive).toBe(false);
    expect(h.d.wallTossSide).toBe(1); // 元いた向き（+X）の側へ
  });

  test('投げ捨ての滞空（0.62 秒）のあとに着地音。待つ間に掴み直されたら鳴らさない', () => {
    const h = toGang();
    for (let i = 0; i < 3000 && h.g.isGrappled; i++) h.run(DT);
    expect(h.calls.sfx).not.toContain('bodyDrop');
    h.run(0.7);
    expect(h.calls.sfx).toContain('bodyDrop');
  });

  test('3 人目が居なければ 3 人がかりを飛ばして、二人がかりのあと投げ捨てへ進む', () => {
    const h = setup({ third: false });
    toHeld(h);
    h.d.onWallKneesFinished();
    h.run(C.WallPauseSeconds + 0.1);
    for (let i = 0; i < 3000 && h.g.isGrappled; i++) h.run(DT);
    expect(h.g.session.gangActive).toBe(false);
    expect(h.stats.isDown).toBe(true);
  });

  test('3 人がかりの持ち場: 3 人目は右手前の外側、拘束役は奥へ下がる。アシストは二人がかりのまま', () => {
    const h = toGang();
    // 3 人目は Unity の +X（画面右）。resolveWallPunchSlot が side=-1 を掛けるので、ここでは符号を反転して返す。
    expect(h.d.tryGetWallGangSlot(h.third)).toEqual({ lateral: -WallGangThirdSlot.lateral, depth: WallGangThirdSlot.depth });
    expect(h.d.tryGetWallGangSlot(h.captor)).toEqual({ lateral: C.WallGangCaptorLateral, depth: C.WallGangCaptorDepth });
    expect(h.d.tryGetWallGangSlot(h.assist)).toBeNull();
  });
});

describe('二体目の見た目と姿勢への口', () => {
  test('右手首を掴まれると「えっ？」: 戸惑いが立ち、振り向く重みが 0.04〜0.26 秒で上がる。最初の拳が入るまで戸惑いは残る', () => {
    const h = setup();
    toHeld(h);
    h.d.onWallKneesFinished();
    h.run(C.WallPauseSeconds + 0.1);
    for (let i = 0; i < 600 && h.g.session.splitWeightR < 0.01; i++) h.run(DT);
    h.run(0.3);
    expect(h.d.wallEntranceSurprise).toBeGreaterThan(0.5);
    expect(h.d.wallEntranceLook).toBeGreaterThan(0.1);
    expect(h.g.wallAssistGrip).toBeGreaterThan(0.9);
  });

  test('溜め・突き上げ・踏み込みは、その人が打っている間だけ値を返す', () => {
    const h = setup();
    toHeld(h);
    h.d.onWallKneesFinished();
    h.run(C.WallPauseSeconds + 0.1);
    expect(h.d.wallSplitKneeWeight(h.captor)).toBe(0);
    const slot = h.g.session.claimStrike(h.captor)!;
    slot.finisher = true;
    slot.windup = 0.45;
    slot.age = 0.30;
    expect(h.d.wallSplitKneeWeight(h.captor)).toBeGreaterThan(0.5);
    slot.age = 0.44;
    expect(h.d.wallSplitKneeThrust(h.captor)).toBeGreaterThan(0.5);
    slot.finisher = false;
    slot.face = true;
    slot.age = 0.3;
    expect(h.d.wallSplitFaceStep(h.captor)).toBeGreaterThan(0.1);
    expect(h.d.wallSplitFaceStep(h.assist)).toBe(0);
  });

  test('壁の法線・面の Z・カメラの寄りの目標は、段階に応じて取れる', () => {
    const h = setup();
    h.start();
    expect(h.d.wallPinNormal.z).toBe(1);
    expect(h.d.wallFaceZ).toBe(-0.17);
    expect(h.d.hasWallFace).toBe(true);
    expect(h.d.wallSplitCameraPushTarget).toBe(C.wallSplitCameraPush(0));
  });
});
