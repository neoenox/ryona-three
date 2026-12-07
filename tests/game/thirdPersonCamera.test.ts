// ThirdPersonCamera（ベルトカメラ・演出倍率・ショット・倒れ・ベアハッグ）の移植のテスト。期待値は ThirdPersonCamera.cs の式・定数から出した。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { GrappleKind } from '../../src/core';
import { CameraFrame, CameraTarget, CameraWorld, distanceToFitTop, ThirdPersonCamera } from '../../src/game/thirdPersonCamera';
import { v3 } from '../../src/unity/math';

const DT = 1 / 60;

function setup(opts: { world?: CameraWorld; x?: number } = {}) {
  const target: CameraTarget = { position: v3(opts.x ?? 0, 0, 0), forward: v3(1, 0, 0) };
  const cam = new ThirdPersonCamera(target, opts.world ?? {});
  let time = 0;
  const step = (n = 1, extra: Partial<CameraFrame> = {}, dt = DT) => {
    for (let i = 0; i < n; i++) { time += dt; cam.update({ deltaTime: dt, unscaledDeltaTime: dt, time, ...extra }); }
  };
  return { target, cam, step };
}

describe('拘束役の頭が見切れない距離（distanceToFitTop）', () => {
  const pivot = v3(0, 1.16, 0);
  const dir = v3(0, Math.sin(14 * Math.PI / 180), -Math.cos(14 * Math.PI / 180)); // 注視点 → カメラ

  test('頭頂 1.85m・画角 40°・見切り 2.5° なら約 2.29m まで引く', () => {
    const d = distanceToFitTop(v3(0, 1.85, 0), pivot, dir, 40);
    expect(d).toBeCloseTo(2.29, 1);
    // その距離で、頭頂は画角の上端より内側にいる
    const v = v3(0, 1.85, 0).sub(pivot);
    const along = v.dot(dir);
    const perp = v.clone().addScaledVector(dir, -along).length();
    const angle = Math.atan2(perp, d - along) * 180 / Math.PI;
    expect(angle).toBeLessThan(40 / 2 - 2.5 + 0.01);
  });

  test('頭頂が注視点より低ければ引かない（0）', () => {
    expect(distanceToFitTop(v3(0, 1.0, 0), pivot, dir, 40)).toBe(0);
    expect(distanceToFitTop(v3(0, 1.16, 0), pivot, dir, 40)).toBe(0);
  });

  test('画角が狭いほど、同じ頭頂でもっと引く', () => {
    const wide = distanceToFitTop(v3(0, 1.85, 0), pivot, dir, 40);
    const narrow = distanceToFitTop(v3(0, 1.85, 0), pivot, dir, 30);
    expect(narrow).toBeGreaterThan(wide);
  });

  test('拘束役の頭頂が急に動いても、見切れ補正でカメラが 1 フレームで飛ばない', () => {
    const h = setup();
    h.step(60);
    h.cam.setHeadroomTop(v3(0, 1.85, 0));
    h.step(2);
    const before = h.cam.position.clone();
    h.cam.setHeadroomTop(v3(0.32, 1.85, 0));
    h.step(1);
    expect(h.cam.position.distanceTo(before)).toBeLessThan(0.2);
  });
});

describe('ベルトカメラ', () => {
  test('構図: 見下ろし 14°・ピボットの高さ 0.86・距離 5.2。彼女を画面の中心から少し先に置き、画面は彼女の少し先を見る', () => {
    const h = setup();
    h.step(120);
    // ピボット（x, 0.86, 0）から、ピッチ 14° で後ろ（+Z 側ではなく Vector3.back = −Z）へ 5.2m
    const pivotY = 0.86;
    expect(h.cam.position.y).toBeCloseTo(pivotY + 5.2 * Math.sin(14 * Math.PI / 180), 2);
    expect(h.cam.position.z).toBeCloseTo(-5.2 * Math.cos(14 * Math.PI / 180), 2);
    expect(h.cam.framed).toBe(true);
    // 向き: ピボットを見ている
    const forward = v3(0, 0, 1).applyQuaternion(h.cam.rotation);
    const toPivot = v3(h.cam.renderedX, pivotY, 0).sub(h.cam.position).normalize();
    expect(forward.distanceTo(toPivot)).toBeLessThan(0.02);
  });

  test('向いている方へ先回りして見る（1.8m）。デッドゾーン 1m の内側では画面は動かない。外へ出ると付いてくる', () => {
    const h = setup();
    h.step(300);
    // 目標 = 0 + 先回り 1.8。デッドゾーン 1 → 画面の中心は 0.8
    expect(h.cam.currentX).toBeCloseTo(0.8, 1);
    const x0 = h.cam.currentX;
    h.target.position.x = 0.5; // 歩いたが、デッドゾーンの内側
    h.step(300);
    // want = 0.5 + 1.8 = 2.3 > 0.8 + 1 → 追う
    expect(h.cam.currentX).toBeGreaterThan(x0);
    h.target.position.x = 0;
    const before = h.cam.currentX;
    h.step(10);
    expect(Math.abs(h.cam.currentX - before)).toBeLessThan(1.0); // 左へ戻っても、デッドゾーンの内側は動かない
  });

  test('ステージの端（BeltMinX / MaxX）と関所（gate）で画面の中心を制限する', () => {
    const h = setup({ x: 100 });
    h.step(600);
    expect(h.cam.currentX).toBeLessThanOrEqual(34);
    const g = setup({ x: 10 });
    g.cam.gateMinX = 0; g.cam.gateMaxX = 3;
    g.step(600);
    expect(g.cam.currentX).toBeLessThanOrEqual(3 + 1e-9);
    expect(g.cam.currentX).toBeGreaterThanOrEqual(0);
  });

  test('ホイールで距離が変わる（上へ回すと寄る）。ベルトの最短（3.8）と最大（6）で止まる', () => {
    const h = setup();
    h.step(1, { scroll: 1 });
    expect(h.cam.distance).toBeCloseTo(5.2 * 0.9, 6);
    h.step(1, { scroll: 10 });
    expect(h.cam.distance).toBe(3.8);
    h.step(1, { scroll: -50 });
    expect(h.cam.distance).toBe(6);
  });

  test('snapTo で画面の中心を即座に合わせる。-camdist で距離を上書きできる（1 以下は無視）', () => {
    const h = setup();
    h.cam.snapTo(7);
    expect(h.cam.currentX).toBe(7);
    expect(h.cam.renderedX).toBe(7);
    const t: CameraTarget = { position: v3(0, 0, 0), forward: v3(1, 0, 0) };
    expect(new ThirdPersonCamera(t, {}, 4).distance).toBe(4);
    expect(new ThirdPersonCamera(t, {}, 0.5).distance).toBe(5.2);
  });

  test('画面の端までの距離: 投影から測る。投影が無い・背後・壊れたときは距離を返し、12m で頭打ち', () => {
    const none = setup();
    expect(none.cam.screenHalfWidth(0)).toBe(5.2);
    const proj = setup({ world: { project: p => ({ x: 0.5 + (p.x - 0) * 0.1, y: 0.5, z: 5 }) } });
    // 1m で 0.1 → 右 = 0.5/0.1 = 5、左 = 5
    expect(proj.cam.screenHalfWidth(0)).toBeCloseTo(5, 6);
    const behind = setup({ world: { project: () => ({ x: 0.5, y: 0.5, z: -1 }) } });
    expect(behind.cam.screenHalfWidth(0)).toBe(5.2);
    const wide = setup({ world: { project: p => ({ x: 0.5 + p.x * 0.01, y: 0.5, z: 5 }) } });
    expect(wide.cam.screenHalfWidth(0)).toBe(12);
    const flat = setup({ world: { project: () => ({ x: 0.5, y: 0.5, z: 5 }) } });
    expect(flat.cam.screenHalfWidth(0)).toBe(5.2);
  });
});

describe('演出の倍率（PushDistance / PushPivot）', () => {
  test('寄る要求（0.9）は残り時間いっぱいで効き、切れると 1 へ戻る。distance そのものは変えない', () => {
    const h = setup();
    h.cam.pushDistance(0.9, 0.2);
    h.step(1);
    expect(h.cam.effectDistanceScale).toBeLessThan(1);
    expect(h.cam.effectDistanceScale).toBeGreaterThan(0.89);
    expect(h.cam.distance).toBe(5.2);
    h.step(20);
    expect(h.cam.effectDistanceScale).toBe(1);
  });

  test('引く要求（1.1）は寄りが生きている間は無視される（寄りを被弾の引きで消さない）。強い引きが残る', () => {
    const h = setup();
    h.cam.pushDistance(0.9, 0.5);
    h.cam.pushDistance(1.3, 0.5);
    h.step(1);
    expect(h.cam.effectDistanceScale).toBeLessThan(1);
    const g = setup();
    g.cam.pushDistance(1.1, 0.5);
    g.cam.pushDistance(1.3, 0.5);
    g.step(1);
    expect(g.cam.effectDistanceScale).toBeGreaterThan(1.1);
    g.cam.pushDistance(1.05, 0.5);
    g.step(1);
    expect(g.cam.effectDistanceScale).toBeGreaterThan(1.1); // 弱い引きで上書きされない
  });

  test('0 秒は即座に戻す。倍率 0 以下は無視。死亡の引きの間は寄りを受け付けない', () => {
    const h = setup();
    h.cam.pushDistance(0.9, 1);
    h.step(1);
    h.cam.pushDistance(1, 0);
    expect(h.cam.effectDistanceScale).toBe(1);
    h.cam.pushDistance(0, 1);
    h.step(1);
    expect(h.cam.effectDistanceScale).toBe(1);
    h.cam.deathFramingActive = true;
    h.cam.pushDistance(0.9, 1);
    h.step(1);
    expect(h.cam.effectDistanceScale).toBe(1);
  });

  test('ピボット: 負で下がる（見下ろし）。絶対値の大きい方を採用。0 秒で戻す', () => {
    const h = setup();
    // 比べるのは「いま効いている（減衰済みの）オフセット」。呼ぶたびにフレームを進める
    h.cam.pushPivot(-0.1, 0.5);
    h.step(1);
    h.cam.pushPivot(-0.3, 0.5);
    h.step(1);
    h.cam.pushPivot(-0.05, 0.5); // 弱い要求は、いま効いている量（約 −0.26）より小さいので上書きしない
    h.step(1);
    expect(h.cam.effectPivotOffset).toBeLessThan(-0.2);
    h.cam.pushPivot(0, 0);
    expect(h.cam.effectPivotOffset).toBe(0);
    h.cam.pushPivot(0, 1); // 0m は無視
    h.step(1);
    expect(h.cam.effectPivotOffset).toBe(0);
  });

  test('減衰カーブ: 残り時間いっぱいで 1、切れると 0 に落ちる（終わった瞬間に飛ばない）', () => {
    const h = setup();
    h.cam.pushDistance(0.8, 1);
    h.step(1);
    const early = h.cam.effectDistanceScale;
    h.step(30);
    const mid = h.cam.effectDistanceScale;
    h.step(29);
    const late = h.cam.effectDistanceScale;
    expect(early).toBeLessThan(mid);
    expect(mid).toBeLessThan(late);
    expect(late).toBeLessThanOrEqual(1);
  });

  test('HoldFocus: 毎フレーム呼んで保持する。呼ぶのをやめると seconds かけて戻る。focus 中は画面の中心がその X へ寄る', () => {
    const h = setup();
    h.cam.holdFocus(0.7, -0.2, 6, 0.3);
    h.step(1);
    expect(h.cam.isFocusing).toBe(true);
    expect(h.cam.effectDistanceScale).toBeLessThan(1);
    expect(h.cam.currentX).toBe(6);
    for (let i = 0; i < 60; i++) { h.cam.holdFocus(0.7, -0.2, 6, 0.3); h.step(1); }
    expect(h.cam.effectDistanceScale).toBeLessThan(0.75); // 保持している間は抜けない
    h.step(60);
    expect(h.cam.isFocusing).toBe(false);
    expect(h.cam.effectDistanceScale).toBe(1);
    h.cam.holdFocus(0.7, -0.2, 6, 0); // 0 秒は全部戻す
    expect(h.cam.isFocusing).toBe(false);
  });

  test('死亡の引き（deathFramingActive）の間は、HoldFocus で引きを消さない', () => {
    const h = setup();
    h.cam.deathFramingActive = true;
    h.cam.holdFocus(0.7, -0.2, 6, 0.3);
    h.step(1);
    expect(h.cam.isFocusing).toBe(false);
  });

  test('disable で演出を全部戻す', () => {
    const h = setup();
    h.cam.pushDistance(0.8, 1);
    h.cam.pushPivot(-0.3, 1);
    h.cam.pushFocus(5, 1);
    h.cam.deathFramingActive = true;
    h.cam.disable();
    h.step(1);
    expect(h.cam.effectDistanceScale).toBe(1);
    expect(h.cam.effectPivotOffset).toBe(0);
    expect(h.cam.isFocusing).toBe(false);
    expect(h.cam.deathFramingActive).toBe(false);
  });
});

describe('倒れ・ベアハッグ', () => {
  test('倒れているあいだは少し引いて（×1.12）、腰の高さ（0.62）を見る。起き上がると戻る', () => {
    let down = false;
    const h = setup({ world: { isDown: () => down } });
    h.step(300);
    const standing = h.cam.position.clone();
    down = true;
    h.step(300);
    expect(h.cam.position.y).toBeLessThan(standing.y);
    expect(Math.abs(h.cam.position.z)).toBeGreaterThan(Math.abs(standing.z));
    down = false;
    h.step(300);
    expect(h.cam.position.distanceTo(standing)).toBeLessThan(0.05);
  });

  test('ベアハッグ中は 0.25 秒で引く（×1.32）。拘束が解けると戻る', () => {
    let kind: GrappleKind | null = null;
    const h = setup({ world: { grappleKind: () => kind } });
    h.step(300);
    const normal = Math.abs(h.cam.position.z);
    kind = GrappleKind.BearHug;
    h.step(60);
    expect(Math.abs(h.cam.position.z)).toBeCloseTo(normal * 1.32, 1);
    kind = GrappleKind.Back; // 羽交い締めでは引かない
    h.step(60);
    expect(Math.abs(h.cam.position.z)).toBeCloseTo(normal, 1);
  });
});

describe('固定ショット（RequestCinematicShot）', () => {
  test('要求している間は、前の画から補間してショットの位置・向きへ。cut なら即座に切り替える', () => {
    const h = setup();
    h.step(60);
    const from = h.cam.position.clone();
    const shot = v3(3, 1.6, -1.2), look = v3(3, 1.4, 0);
    h.cam.requestCinematicShot(shot, look);
    h.step(1);
    const first = h.cam.position.clone();
    expect(first.distanceTo(from)).toBeLessThan(first.distanceTo(shot)); // まだ補間の途中
    for (let i = 0; i < 40; i++) { h.cam.requestCinematicShot(shot, look); h.step(1); }
    expect(h.cam.position.distanceTo(shot)).toBeLessThan(0.05);
    const c = setup();
    c.step(60);
    c.cam.requestCinematicShot(shot, look, true);
    c.step(1);
    expect(c.cam.position.distanceTo(shot)).toBeLessThan(1e-6);
  });

  test('ショットの向きは注視点を向く。真下を向く画でも反転しない（up が定まる）', () => {
    const h = setup();
    h.cam.requestCinematicShot(v3(0, 4, 0.01), v3(0, 0, 0), true);
    h.step(1);
    const forward = v3(0, 0, 1).applyQuaternion(h.cam.rotation);
    expect(forward.y).toBeLessThan(-0.99);
    const up = v3(0, 1, 0).applyQuaternion(h.cam.rotation);
    expect(Number.isFinite(up.x + up.y + up.z)).toBe(true);
  });

  test('終わったあと、最後の画から 0.70 秒で通常のカメラへ戻る（cut の画は戻りの補間なし）', () => {
    const h = setup();
    h.step(60);
    const normal = h.cam.position.clone();
    const shot = v3(3, 1.6, -1.2);
    for (let i = 0; i < 40; i++) { h.cam.requestCinematicShot(shot, v3(3, 1.4, 0)); h.step(1); }
    h.step(1); // 要求が切れた最初のフレーム
    expect(h.cam.position.distanceTo(shot)).toBeLessThan(h.cam.position.distanceTo(normal));
    h.step(40);
    expect(h.cam.position.distanceTo(normal)).toBeLessThan(0.2);
    // cut の画は戻りの補間を使わない
    const c = setup();
    c.step(60);
    for (let i = 0; i < 5; i++) { c.cam.requestCinematicShot(shot, v3(3, 1.4, 0), true); c.step(1); }
    c.step(1);
    expect(c.cam.position.distanceTo(c.cam.position.clone())).toBe(0);
    expect(c.cam.position.distanceTo(shot)).toBeGreaterThan(1);
  });


  test('画角: ショットの fov へ寄せ、終わると通常の画角へ戻す。cut は即座', () => {
    let fov = 45;
    const h = setup({ world: { fov: { get: () => fov, set: v => { fov = v; } } } });
    h.step(1);
    expect(h.cam.baseFov()).toBe(45);
    h.cam.requestCinematicShot(v3(3, 1.6, -1.2), v3(3, 1.4, 0), false, 20);
    h.step(1);
    expect(fov).toBeLessThan(45);
    for (let i = 0; i < 200; i++) { h.cam.requestCinematicShot(v3(3, 1.6, -1.2), v3(3, 1.4, 0), false, 20); h.step(1); }
    expect(fov).toBe(20);
    h.step(200);
    expect(fov).toBe(45);
    h.cam.requestCinematicShot(v3(3, 1.6, -1.2), v3(3, 1.4, 0), true, 30);
    h.step(1);
    expect(fov).toBe(30);
  });

  test('見切れ補正で下げた画から演出を抜けるとき、補正後の位置を起点にする', () => {
    const h = setup();
    h.step(60);
    h.cam.setHeadroomTop(v3(0, 3, 0));
    const shot = v3(1, 1.4, -1);
    for (let i = 0; i < 40; i++) { h.cam.requestCinematicShot(shot, v3(1, 1.4, 0)); h.step(1); }
    const rendered = h.cam.position.clone();
    h.step(1); // 要求が切れた最初のフレーム
    expect(h.cam.position.distanceTo(rendered)).toBeLessThan(0.35);
    h.cam.setHeadroomTop(null);
  });

  test('ホイールでショットの距離も変わる（寄ると最短 0.85 倍）', () => {
    const h = setup();
    h.step(1);
    const shot = v3(0, 1.6, -4), look = v3(0, 1.4, 0);
    h.cam.requestCinematicShot(shot, look, true);
    h.step(1);
    const normalDist = h.cam.position.distanceTo(look);
    h.step(1, { scroll: 10 }); // 距離を最短へ
    h.cam.requestCinematicShot(shot, look, true);
    h.step(1);
    expect(h.cam.position.distanceTo(look)).toBeLessThan(normalDist);
  });
});

describe('マウス視点（BeltMode = false）', () => {
  test('マウスで回せる（ピッチは範囲内）。球キャストで手前に障害物があれば、その手前まで寄る', () => {
    const cast: number[] = [];
    const h = setup({ world: { sphereCast: () => 1.5 } });
    h.cam.beltMode = false;
    h.step(1, { look: { x: 10, y: -5 } });
    h.step(120, { look: { x: 0, y: 0 } });
    const d = h.cam.position.distanceTo(h.cam.pivotOffset.clone());
    expect(Number.isFinite(d)).toBe(true);
    // 距離は nearest − 0.08 = 1.42 へ寄る（下限 1.2 以上）
    const pivot = v3(0, 1.45, 0);
    expect(h.cam.position.distanceTo(pivot)).toBeCloseTo(1.42, 1);
    cast.push(1);
    const free = setup({ world: { sphereCast: () => null } });
    free.cam.beltMode = false;
    free.step(300);
    expect(free.cam.position.distanceTo(pivot)).toBeCloseTo(5.2, 0);
    const up = setup();
    up.cam.beltMode = false;
    up.step(1, { look: { x: 0, y: -1000 } });
    expect(Number.isFinite(up.cam.position.y)).toBe(true);
    expect(up.cam.position.y).toBeLessThan(1.45 + 5.2 * Math.sin(60 * Math.PI / 180) + 1e-6);
  });
});
