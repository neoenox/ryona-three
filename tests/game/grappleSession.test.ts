// GrappleSession の移植のテスト。
// 1 件目は Unity の PlayMode/GrappleSessionTests.cs の移植（Unity では敵の GameObject が要るため PlayMode だった）。
// 残りは移植で増やしたもの: GrappleSession.cs のコードから期待値を出し、段階・重み・Y 字のタイミングを固定する。
import { describe, expect, test } from 'vitest';
import { GrappleSession, SessionBrain, WallStage } from '../../src/game/grappleSession';
import { Mathf } from '../../src/game/mathf';
import { near } from '../core/helpers';

const brain = (name: string): SessionBrain & { name: string; isAlive: boolean; isActiveAndEnabled: boolean } =>
  ({ name, isAlive: true, isActiveAndEnabled: true });

/** dt ずつ seconds 秒ぶん tickSplitWeight を回す。 */
function tickSplit(session: GrappleSession, seconds: number, dt = 1 / 60) {
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) session.tickSplitWeight(dt);
}

/** 二体目が着いて、二人で押さえ始めた状態を作る。 */
function heldWithAssist() {
  const s = new GrappleSession();
  const assist = brain('assist');
  s.isWall = true;
  s.setStage(WallStage.Held);
  s.assist = assist;
  s.splitReady = true;
  return { s, assist };
}

describe('Mathf（Unity 互換）', () => {
  test('SmoothStep は端で 0 と 1、中央で半分、範囲外は丸める', () => {
    expect(Mathf.smoothStep(0, 1, 0)).toBe(0);
    expect(Mathf.smoothStep(0, 1, 1)).toBe(1);
    near(Mathf.smoothStep(0, 1, 0.5), 0.5, 1e-9);
    near(Mathf.smoothStep(0, 1, 0.25), 0.15625, 1e-9); // 3t² − 2t³
    expect(Mathf.smoothStep(0, 1, -1)).toBe(0);
    expect(Mathf.smoothStep(0, 1, 2)).toBe(1);
    near(Mathf.smoothStep(2, 4, 0.5), 3, 1e-9);
  });

  test('MoveTowards は行き過ぎない', () => {
    near(Mathf.moveTowards(0, 1, 0.3), 0.3, 1e-9);
    expect(Mathf.moveTowards(0.9, 1, 0.3)).toBe(1);
    near(Mathf.moveTowards(1, 0, 0.3), 0.7, 1e-9);
    expect(Mathf.moveTowards(0.5, 0.5, 0.3)).toBe(0.5);
  });

  test('Lerp は t を丸める', () => {
    expect(Mathf.lerp(0, 10, 1.5)).toBe(10);
    expect(Mathf.lerp(0, 10, -1)).toBe(0);
    expect(Mathf.lerpUnclamped(0, 10, 1.5)).toBe(15);
  });
});

describe('GrappleSessionTests（Unity PlayMode の移植）', () => {
  test('打撃枠が満杯ならNullを返し既存の枠を壊さない', () => {
    const session = new GrappleSession();
    const a = brain('striker-a');
    const b = brain('striker-b');
    const c = brain('striker-c');

    const slotA = session.claimStrike(a);
    const slotB = session.claimStrike(b);
    expect(slotA).not.toBeNull();
    expect(slotB).not.toBeNull();
    expect(slotA, '同時に打てるのは 2 枠まで').not.toBe(slotB);
    slotA!.age = 0.2;

    expect(session.claimStrike(c), '満杯なら 0 枠を使い回さない').toBeNull();
    expect(slotA!.puncher, '既存の枠の持ち主が変わらない').toBe(a);
    near(slotA!.age, 0.2, 0.001, '経過秒がリセットされない');

    session.clearStrikes();
    expect(session.claimStrike(c), '空けば次の打撃が入る').not.toBeNull();
  });
});

describe('GrappleSession: 打撃枠', () => {
  test('0 枠目の近道は 0 枠目を読み書きする', () => {
    const s = new GrappleSession();
    const a = brain('a');
    s.claimStrike(a);
    expect(s.splitPuncher).toBe(a);
    expect(s.splitPunchAge).toBe(0);
    s.splitWindup = 0.45;
    s.splitFace = true;
    expect(s.strikes[0].windup).toBe(0.45);
    expect(s.strikes[0].face).toBe(true);
  });

  test('打ち終えた枠（age < 0）は空きとして使い回せる', () => {
    const s = new GrappleSession();
    const a = brain('a'), b = brain('b'), c = brain('c');
    const slotA = s.claimStrike(a)!;
    s.claimStrike(b);
    slotA.age = -1; // 打ち終えた
    const slotC = s.claimStrike(c);
    expect(slotC).toBe(slotA);
    expect(slotC!.puncher).toBe(c);
    expect(s.strikeOf(a)).toBeNull();
    expect(s.strikeOf(c)).toBe(slotC);
  });
});

describe('GrappleSession: 壁の段階と見た目の重み', () => {
  test('段階を変えると進捗は捨てる', () => {
    const s = new GrappleSession();
    s.setStage(WallStage.Restrain);
    s.advanceStage(0.25, 0.5);
    near(s.stageProgress, 0.5, 1e-9);
    near(s.stageElapsed, 0.25, 1e-9);
    s.setStage(WallStage.Held);
    expect(s.stageProgress).toBe(0);
    expect(s.stageElapsed).toBe(0);
  });

  test('長さ 0 の段階はすぐ終わる', () => {
    const s = new GrappleSession();
    s.setStage(WallStage.Slam);
    s.advanceStage(0.01, 0);
    expect(s.stageProgress).toBe(1);
  });

  test('拘束役は叩きつけまでで 55% 詰め、掴み直しと固定で壁際まで来る', () => {
    const s = new GrappleSession();
    const travelAt = (stage: WallStage, progress: number) => {
      s.setStage(stage);
      s.advanceStage(progress, 1);
      return s.wallCaptorTravel;
    };
    expect(travelAt(WallStage.Grab, 0.5)).toBe(0);
    near(travelAt(WallStage.Throw, 0.5), 0.275, 1e-9);
    expect(travelAt(WallStage.Slam, 0.5)).toBe(0.55);
    expect(travelAt(WallStage.Lean, 0.5)).toBe(0.55);
    near(travelAt(WallStage.Regrip, 0.5), 0.725, 1e-9);
    near(travelAt(WallStage.Restrain, 0.5), 0.95, 1e-9);
    expect(travelAt(WallStage.Held, 0)).toBe(1);
    expect(travelAt(WallStage.TossLand, 0)).toBe(1);
  });

  test('ずり落ち → 掴み直し → 押さえつけの重みがつながる', () => {
    const s = new GrappleSession();
    s.setStage(WallStage.Lean);
    s.advanceStage(1, 1);
    expect(s.wallSlideWeight).toBe(1);
    expect(s.wallGripWeight).toBe(0);

    s.setStage(WallStage.Regrip);
    expect(s.wallSlideWeight, '掴み直しの間は落ちたまま').toBe(1);
    s.advanceStage(0.5, 1);
    near(s.wallGripWeight, 0.5, 1e-9);
    expect(s.wallRestraintWeight).toBe(0);

    s.setStage(WallStage.Restrain);
    expect(s.wallGripWeight, '押さえつけに入ったら掴みは完了').toBe(1);
    s.advanceStage(0.5, 1);
    near(s.wallRestraintWeight, 0.5, 1e-9);
    near(s.wallSlideWeight, 0.5, 1e-9);

    s.setStage(WallStage.Held);
    expect(s.wallRestraintWeight).toBe(1);
    expect(s.wallSlideWeight).toBe(0);
    expect(s.wallGripWeight).toBe(1);
  });

  test('投げ捨ての振りかぶりまでは押さえたまま、宙に浮いたら外れる', () => {
    const s = new GrappleSession();
    s.isWall = true;
    s.setStage(WallStage.TossWindup);
    expect(s.wallRestraintWeight).toBe(1);
    expect(s.isWallToss).toBe(true);
    s.setStage(WallStage.TossAir);
    expect(s.wallRestraintWeight).toBe(0);
    s.setStage(WallStage.Held);
    expect(s.isWallToss).toBe(false);
    expect(s.isWallTransition).toBe(false);
    s.setStage(WallStage.Rise);
    expect(s.isWallTransition).toBe(true);
  });

  test('壁でなければ段階の判定は立たない', () => {
    const s = new GrappleSession();
    s.setStage(WallStage.TossAir);
    expect(s.isWallToss).toBe(false);
    expect(s.isWallTransition).toBe(false);
  });

  test('clearWall で段階が None に戻る', () => {
    const s = new GrappleSession();
    s.isWall = true;
    s.wallSequenceActive = true;
    s.setStage(WallStage.Held);
    s.advanceStage(0.3, 1);
    s.clearWall();
    expect(s.isWall).toBe(false);
    expect(s.wallSequenceActive).toBe(false);
    expect(s.stage).toBe(WallStage.None);
    expect(s.stageProgress).toBe(0);
  });
});

describe('GrappleSession: 二人がかり（Y 字）の腕の取り方', () => {
  test('二体目が着いても 0.30 秒は腕を取らない（拘束役が正面から退く間）', () => {
    const { s } = heldWithAssist();
    expect(s.isSplitActive).toBe(true);
    tickSplit(s, 0.25);
    expect(s.splitWeightR).toBe(0);
    expect(s.splitWeight).toBe(0);
  });

  test('右腕（二体目）が 0.55 秒で上がりきってから、一拍おいて左腕（拘束役）が上がる', () => {
    const { s } = heldWithAssist();
    // 0.30 待ち + 0.55 で右腕が上がりきる
    tickSplit(s, 0.30 + 0.55 + 0.05);
    expect(s.splitWeightR).toBe(1);
    expect(s.splitWeight, '右腕を取った直後は左腕はまだ').toBe(0);
    expect(s.isSplitCaptorShifting).toBe(false);

    // 一拍（0.35 秒）のあと、左腕が 0.6 秒で上がる
    tickSplit(s, 0.35);
    expect(s.isSplitCaptorShifting).toBe(true);
    tickSplit(s, 0.30);
    expect(s.splitWeight).toBeGreaterThan(0.2);
    expect(s.splitWeight).toBeLessThan(0.8);
    tickSplit(s, 0.35);
    expect(s.splitWeight).toBe(1);
  });

  test('重みは途中で飛ばない（1 フレームの変化が小さい）', () => {
    const { s } = heldWithAssist();
    let prevL = 0, prevR = 0, maxStep = 0;
    for (let i = 0; i < 180; i++) {
      s.tickSplitWeight(1 / 60);
      maxStep = Math.max(maxStep, Math.abs(s.splitWeight - prevL), Math.abs(s.splitWeightR - prevR));
      prevL = s.splitWeight;
      prevR = s.splitWeightR;
    }
    // 位相 1/36 〜 1/33 ずつ × SmoothStep の最大傾き 1.5 → 1 フレーム 0.05 以下
    expect(maxStep).toBeLessThan(0.05);
  });

  test('二体目が倒れたら腕は戻り、もう一度着いたら待ちからやり直す', () => {
    const { s, assist } = heldWithAssist();
    tickSplit(s, 2);
    expect(s.splitWeight).toBe(1);

    assist.isAlive = false;
    expect(s.isSplitActive).toBe(false);
    tickSplit(s, 1);
    expect(s.splitWeight).toBe(0);
    expect(s.splitWeightR).toBe(0);

    assist.isAlive = true;
    tickSplit(s, 0.25);
    expect(s.splitWeightR, '待ち時間がリセットされている').toBe(0);
  });

  test('場から外れた二体目（isActiveAndEnabled = false）は数えない', () => {
    const { s, assist } = heldWithAssist();
    assist.isActiveAndEnabled = false;
    expect(s.isSplitActive).toBe(false);
  });

  test('clearSplit で二人がかりと 3 人がかりの状態がすべて戻る', () => {
    const { s } = heldWithAssist();
    tickSplit(s, 2);
    s.claimStrike(brain('x'));
    s.splitHits = 4;
    s.splitPunchesDone = true;
    s.gangActive = true;
    s.tickGangWeight(1);
    s.clearSplit();
    expect(s.assist).toBeNull();
    expect(s.splitPuncher).toBeNull();
    expect(s.splitHits).toBe(0);
    expect(s.splitPunchesDone).toBe(false);
    expect(s.splitWeight).toBe(0);
    expect(s.splitWeightR).toBe(0);
    expect(s.gangActive).toBe(false);
    expect(s.gangWeight).toBe(0);
  });
});

describe('GrappleSession: 3 人がかり', () => {
  test('拘束役が手を離すと腕が 0.35 秒で下がり、終われば戻る', () => {
    const s = new GrappleSession();
    s.gangActive = true;
    s.tickGangWeight(0.175);
    near(s.gangWeight, 0.5, 1e-9);
    s.tickGangWeight(0.2);
    expect(s.gangWeight).toBe(1);
    s.gangActive = false;
    s.tickGangWeight(0.35);
    expect(s.gangWeight).toBe(0);
  });
});
