// WallSequence（壁拘束の進行）のテスト。時間を 1/60 秒ずつ進めて、段階・重み・腹パンの数値を確かめる。
import { describe, expect, test } from 'vitest';
import { CombatConstants as C, BodyPart } from '../../src/core';
import { PunchZone } from '../../src/game/playerStats';
import { WallStage } from '../../src/game/grappleSession';
import {
  AssistArrivalSeconds, START, WallAdhereSeconds, WallHit, WallSequence, WallStageSeconds,
} from '../../src/game/wallSequence';
import { near } from '../core/helpers';

const DT = 1 / 60;

/** 条件が立つまで（または上限まで）進める。かかった秒を返す。 */
function runUntil(seq: WallSequence, done: () => boolean, maxSeconds = 30): number {
  let t = 0;
  while (!done() && t < maxSeconds) { seq.update(DT); t += DT; }
  return t;
}

const toHeld = (seq: WallSequence) => runUntil(seq, () => seq.session.stage === WallStage.Held);

describe('WallSequence: 壁の段階', () => {
  test('Grab から Restrain まで Unity と同じ順・同じ長さで進み、Held で止まる', () => {
    const seq = new WallSequence();
    const seen: WallStage[] = [WallStage.Grab];
    const at: Record<number, number> = {};
    seq.onStage = st => { seen.push(st); at[st] = seq.elapsed; };
    expect(seq.session.stage).toBe(WallStage.Grab);

    toHeld(seq);
    expect(seen).toEqual([
      WallStage.Grab, WallStage.Rise, WallStage.Throw, WallStage.Slam,
      WallStage.Lean, WallStage.Regrip, WallStage.Restrain, WallStage.Held,
    ]);

    const total = Object.values(WallStageSeconds).reduce((a, b) => a + b, 0);
    near(total, 2.48, 1e-9);
    // 段階を切り替えるたびに余りの時間を捨てる（Unity と同じ）ので、7 段階で最大 7 フレーム遅れる。
    near(at[WallStage.Held], total, DT * 7.5, 'Held に入るのは各段階の長さの合計');
    expect(at[WallStage.Held]).toBeGreaterThanOrEqual(total);
    near(at[WallStage.Slam], 0.22 + 0.46 + 0.30, DT * 3.5, '叩きつけは掴みから約 0.98 秒');
  });

  test('押さえつけの強さは Restrain で上がり、Held で 1', () => {
    const seq = new WallSequence();
    runUntil(seq, () => seq.session.stage === WallStage.Restrain);
    expect(seq.session.wallRestraintWeight).toBeLessThan(0.1);
    runUntil(seq, () => seq.session.stage === WallStage.Held);
    expect(seq.session.wallRestraintWeight).toBe(1);
    expect(seq.session.wallCaptorTravel).toBe(1);
  });

  test('手首が壁へ貼り付く見た目は Held になってから 0.40 秒で立ち上がる', () => {
    const seq = new WallSequence();
    toHeld(seq);
    expect(seq.adhereWeight).toBeLessThan(0.1);
    for (let i = 0; i < Math.round(WallAdhereSeconds / DT) + 1; i++) seq.update(DT);
    expect(seq.adhereWeight).toBe(1);
  });

  test('start() で最初からやり直せる', () => {
    const seq = new WallSequence();
    runUntil(seq, () => seq.punchesDone);
    seq.start();
    expect(seq.session.stage).toBe(WallStage.Grab);
    expect(seq.punchesDone).toBe(false);
    expect(seq.player.hp).toBe(C.MaxHp);
    expect(seq.heldBelly).toBe(0);
    expect(seq.session.splitWeight).toBe(0);
  });
});

describe('WallSequence: 二人がかりの腹パン', () => {
  const play = () => {
    const seq = new WallSequence();
    const hits: (WallHit & { at: number })[] = [];
    seq.onHit = h => hits.push({ ...h, at: seq.elapsed });
    const t = runUntil(seq, () => seq.punchesDone);
    return { seq, hits, t };
  };

  test('6 発入って終わる。打つ人はアシストから交互', () => {
    const { seq, hits } = play();
    expect(hits).toHaveLength(C.WallSplitPunchCount);
    expect(hits.map(h => h.puncher.name)).toEqual(['二体目', '拘束役', '二体目', '拘束役', '二体目', '拘束役']);
    expect(hits.map(h => h.left)).toEqual([false, true, false, true, false, true]);
    expect(seq.session.splitHits).toBe(6);
    expect(seq.session.splitPuncher).toBeNull();
    expect(seq.session.splitPunchAge).toBe(-1);
  });

  test('腕を取り終えてから打ち始める（右腕 → 一拍 → 左腕 の後）', () => {
    const { hits } = play();
    // Held に入る 2.48 秒 + 二体目が着く 1.6 秒 + 待ち 0.30 + 右腕 0.55 + 一拍 0.35 + 左腕 0.6 の途中から打てる
    const heldAt = 2.48;
    expect(hits[0].at).toBeGreaterThan(heldAt + AssistArrivalSeconds + 0.30 + 0.55 + 0.35);
  });

  test('倍率・重さ・疲労は段階（序盤 3 発 → 中盤 → 締め）で変わる', () => {
    const { hits } = play();
    expect(hits.map(h => h.scale)).toEqual([0.75, 0.75, 0.75, 1.0, 1.0, 2.0]);
    expect(hits.map(h => h.impact)).toEqual([0.85, 0.85, 0.85, 1.1, 1.1, 1.7]);
    expect(hits.map(h => h.finisher)).toEqual([false, false, false, false, false, true]);
    expect(hits.map(h => h.interval)).toEqual([0.5, 0.5, 0.5, 0.65, 0.65, 0.95]);
    expect(hits[0].fatigue).toBeCloseTo(1 / 6);
    expect(hits[5].fatigue).toBe(1);
  });

  test('発と発の間は、その段階の間隔（Unity の WallSplitHitInterval）になる', () => {
    const { hits } = play();
    for (let i = 1; i < hits.length; i++) {
      const gap = hits[i].at - hits[i - 1].at;
      // 当たりは振りかぶりの終わりに来る。前の発の間隔 − 前の振りかぶり + 次の振りかぶり
      const expected = C.wallSplitHitInterval(i - 1) - C.wallSplitHitWindup(i - 1) + C.wallSplitHitWindup(i);
      near(gap, expected, DT * 2, `${i} → ${i + 1} 発目`);
    }
  });

  test('HP・腹ダメージ・ひるみが、Unity の DoWallSplitPunch と同じ経路（PlayerStats.receiveHit）で積み上がる', () => {
    const { seq, hits } = play();
    // 拘束役（1・3・5 発目 = 0.75 / 1 / 2）は等倍、二体目（0・2・4 発目 = 0.75 / 0.75 / 1）は 0.5 倍に弱まる
    const scales = [0.75, 0.75, 0.75, 1, 1, 2];
    const dmg = scales.map((sc, i) => C.WallSplitPunchDamage * sc * (i % 2 === 0 ? C.GrabbedDamageFromOthers : 1));
    expect(hits.map(h => h.damage)).toEqual(dmg);
    near(seq.player.hp, C.MaxHp - dmg.reduce((a, b) => a + b, 0), 1e-9); // 100 − 20 = 80

    const sum = scales.reduce((a, b) => a + b, 0); // 6.25
    near(seq.heldBelly, C.WallSplitPunchBelly * sum, 1e-9); // 62.5（上限 100 の内側）。弱まる前の値で溜まる
    expect(seq.heldBelly).toBeLessThan(C.MaxHeldBellyDamage);
    near(seq.player.flinch, 4 * sum, 1e-9); // ひるみは 4 × 倍率が溜まる（25）
    expect(seq.player.body.get(BodyPart.Torso), '壁の腹パンは部位ダメージを与えない（partDamage = 0）').toBe(0);
    expect(seq.player.isAlive).toBe(true);
  });

  test('掴まれている間は、ひるみが溜まってもダウンしない・最後に殴られた場所は腹', () => {
    const { seq } = play();
    expect(seq.stats.isDown).toBe(false);
    expect(seq.stats.lastHitZone).toBe(PunchZone.Body);
    expect(seq.stats.lastHitWasHeldBelly).toBe(true);
    expect(seq.stats.lastAttackerBrain).toBe(seq.captor); // 最後の 6 発目は拘束役
  });

  test('腹パンは怯み（小）を起こす。連続しても怯み時間は上書きされない', () => {
    const seq = new WallSequence();
    const stuns: number[] = [];
    seq.stats.staggered.on(r => stuns.push(r.stunSeconds));
    runUntil(seq, () => seq.punchesDone);
    expect(stuns).toHaveLength(6);
    expect(new Set(stuns)).toEqual(new Set([C.StunSmall]));
  });

  test('同時に打てるのは 1 発だけ（打つ人の枠が 1 つ）', () => {
    const seq = new WallSequence();
    let maxBusy = 0;
    runUntil(seq, () => {
      maxBusy = Math.max(maxBusy, seq.session.strikes.filter(s => s.age >= 0).length);
      return seq.punchesDone;
    });
    expect(maxBusy).toBe(1);
  });

  test('二体目が倒れていたら、二人がかりは始まらない', () => {
    const seq = new WallSequence();
    seq.assist.isAlive = false;
    const hits: WallHit[] = [];
    seq.onHit = h => hits.push(h);
    runUntil(seq, () => seq.punchesDone, 15);
    expect(hits).toHaveLength(0);
    expect(seq.session.splitWeightR).toBe(0);
  });

  test('打ち終えたあとも Y 字（二人で腕を持つ形）は解かない', () => {
    const { seq } = play();
    for (let i = 0; i < 60; i++) seq.update(DT);
    expect(seq.session.splitWeight).toBe(1);
    expect(seq.session.splitWeightR).toBe(1);
    expect(seq.session.stage).toBe(WallStage.Held);
  });
});

describe('WallSequence: 猶予 → 投げ捨て → ダウン → 起き上がり', () => {
  /** 6 発のあと、局面が変わるたびの経過秒を取る。 */
  const trace = (configure: (s: WallSequence) => void = () => {}) => {
    const seq = new WallSequence();
    configure(seq);
    const at: Record<string, number> = {};
    let phase = seq.phase;
    const tosses: { forward: boolean; side: number }[] = [];
    seq.onToss = i => tosses.push(i);
    const stages: WallStage[] = [];
    seq.onStage = st => stages.push(st);
    for (let t = 0; t < 40 && !seq.isDone; t += DT) {
      seq.update(DT);
      if (seq.phase !== phase) { phase = seq.phase; at[phase] = seq.elapsed; }
    }
    return { seq, at, tosses, stages };
  };

  test('6 発のあと 1.5 秒の猶予 → 0.26 秒の引き上げ → 投げ捨て → ダウン → 起き上がり、の順に進む', () => {
    const { seq, at, stages } = trace(s => { s.forcedTossForward = false; });
    expect(seq.isDone).toBe(true);
    expect(stages.slice(-1)).toEqual([WallStage.TossWindup]);
    near(at.toss - at.pause, C.WallPauseSeconds, DT * 2, '猶予は 1.5 秒');
    near(at.down - at.toss, 0.26, DT * 2, '引き上げは 0.26 秒');
    // ダウン 2.0 秒（起き上がり入力は自動）+ 起き上がり 0.8 秒
    near(at.done - at.down, C.DownDuration + 0.8, 0.1);
  });

  test('猶予のあいだは Y 字のまま。引き上げに入ると Y 字が解ける', () => {
    const seq = new WallSequence();
    runUntil(seq, () => seq.phase === 'pause');
    expect(seq.session.wallPauseActive).toBe(true);
    near(seq.session.limitRemaining, C.WallPauseSeconds, DT * 2);
    for (let i = 0; i < 30; i++) seq.update(DT);
    expect(seq.session.splitWeight).toBe(1);
    expect(seq.session.limitRemaining).toBeLessThan(C.WallPauseSeconds);

    runUntil(seq, () => seq.phase === 'toss');
    expect(seq.session.wallPauseActive).toBe(false);
    expect(seq.session.splitWeight, '二人がかりが終わると Y 字は一度に解ける').toBe(0);
    expect(seq.session.stage).toBe(WallStage.TossWindup);
    expect(seq.session.isWallToss).toBe(true);
  });

  test('引き上げで壁から 0.10m 手前まで出てくる', () => {
    const seq = new WallSequence();
    runUntil(seq, () => seq.phase === 'toss');
    expect(seq.herPosition.z).toBeCloseTo(0, 1);
    runUntil(seq, () => seq.phase === 'down', 5);
    // 投げ捨てた瞬間の z は壁から 0.10m 手前（引き上げの終点）
    near(seq.motor.hasLaneZOverride ? seq.motor.laneZOverride : seq.herPosition.z, 0.10, 0.02);
  });

  test('投げ捨てで拘束が解け、腹ダメージが消化されてダウンする（Unity: Fail → ClearHeldBellyDamage → ForceDown）', () => {
    const { seq, tosses } = trace();
    expect(tosses).toHaveLength(1);
    expect(seq.session.isWall).toBe(false);
    expect(seq.session.stage).toBe(WallStage.None);
    expect(seq.stats.heldBellyDamage, '腹ダメージは捨てられる').toBe(0);
    expect(seq.stats.grapple!.isGrappled).toBe(false);
    // 掴まれていないので、ダウン中でもひるみは 0 から（ForceDown で 0 に戻る）
    expect(seq.stats.state.flinch).toBeLessThan(25);
  });

  test('前へ崩れる場合も後ろへ倒れる場合も、投げ飛ばす（launchWhenForward）', () => {
    for (const forward of [true, false]) {
      const seq = new WallSequence();
      seq.forcedTossForward = forward;
      const launches: number[] = [];
      const orig = seq.stats.onLaunch!;
      seq.stats.onLaunch = (d, h, dir) => { launches.push(d); orig(d, h, dir); };
      runUntil(seq, () => seq.phase === 'down');
      expect(seq.stats.downIsForward).toBe(forward);
      expect(launches, `forward=${forward}`).toEqual([1.7]);
      expect(seq.motor.isAirborne).toBe(true);
    }
  });

  test('投げる向きは元いた向き（アリーナの内側）。放物線は最高 0.95m・約 0.59 秒で 1.7m 飛ぶ', () => {
    const seq = new WallSequence();
    seq.forcedTossForward = false;
    expect(seq.tossSide).toBe(1);
    runUntil(seq, () => seq.phase === 'down');
    const x0 = seq.herPosition.x;
    let maxY = 0, t = 0;
    while (seq.motor.isAirborne && t < 2) { seq.update(DT); maxY = Math.max(maxY, seq.herPosition.y); t += DT; }
    near(maxY, 0.95, 0.06);
    near(t, 0.59, 0.05);
    near(seq.herPosition.x - x0, 1.7, 0.1);
    expect(seq.herPosition.y).toBe(0);
  });

  test('飛んでいる間に z が壁際からレーンへ戻る（0.34 秒、SmoothStep）', () => {
    const seq = new WallSequence();
    runUntil(seq, () => seq.phase === 'down');
    const z0 = seq.herPosition.z;
    near(z0, 0.10, 0.02);
    for (let i = 0; i < 10; i++) seq.update(DT);
    const mid = seq.herPosition.z;
    expect(mid).toBeGreaterThan(z0);
    expect(mid).toBeLessThan(START.z);
    runUntil(seq, () => !seq.motor.hasLaneZOverride, 2);
    seq.update(DT);
    near(seq.herPosition.z, START.z, 1e-9); // レーンへ戻りきる
  });

  test('倒れている間は動けず、もがくと起き上がり、起き上がり直後は 1 秒ひるみが溜まらない', () => {
    const seq = new WallSequence();
    seq.autoGetUp = false;
    seq.forcedTossForward = false;
    runUntil(seq, () => seq.phase === 'down');
    runUntil(seq, () => seq.stats.downRemaining <= 0, 5);
    expect(seq.stats.isDown, '入力しない間は倒れたまま').toBe(true);
    expect(seq.isDone).toBe(false);

    seq.autoGetUp = true;
    runUntil(seq, () => seq.isDone, 5);
    expect(seq.stats.isDown).toBe(false);
    expect(seq.isDone).toBe(true);
  });

  test('downAge は倒れている間だけ進む', () => {
    const seq = new WallSequence();
    runUntil(seq, () => seq.phase === 'down');
    expect(seq.downAge).toBe(0);
    for (let i = 0; i < 30; i++) seq.update(DT);
    near(seq.downAge, 0.5, DT * 3);
    runUntil(seq, () => seq.isDone);
    expect(seq.downAge).toBe(0);
  });

  test('やり直すと、壁の段階・位置・ダウンがすべて戻る', () => {
    const seq = new WallSequence();
    runUntil(seq, () => seq.isDone);
    seq.start();
    expect(seq.phase).toBe('wall');
    expect(seq.stats.isDown).toBe(false);
    expect(seq.herPosition).toEqual({ x: START.x, y: 0, z: START.z });
    near(seq.stats.state.hp, C.MaxHp, 1e-9);
    expect(seq.session.isWall).toBe(true);
  });
});
