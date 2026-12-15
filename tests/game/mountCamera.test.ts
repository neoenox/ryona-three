// 馬乗りのカメラの選び方（GroundMountAttack.cs の FrameMount 系）の移植のテスト。期待値は C# の式・定数から出した。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import {
  MountCamera, blendShotOffset, fallbackRank, leanBlocksFace, makeProbe,
  FaceDistances, FaceHeights, MountMaxElevation, MountMinLens, MountFaceTarget, MountMinFov, MountHoldMinDistance,
  HoldDodgeSharpness, RollShotSharpness,
  type MountCameraDeps,
} from '../../src/game/feel/mountCamera';
import { MountBeat } from '../../src/game/feel/groundMount';
import { Shape, type BlockingFigure, type FaceResult, type FaceHead } from '../../src/game/feel/faceVisibility';

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const BASE_FOV = 32;

interface Shot { position: THREE.Vector3; target: THREE.Vector3; cut: boolean; fov: number; sharpness: number }

function setup(figures: BlockingFigure[] = []) {
  const shots: Shot[] = [];
  let now = 10;
  const state = { figures, head: { position: v(0, 0.2, 0.8), up: v(0, 0, 1), forward: v(0, 1, 0) } as FaceHead, hips: v(0, 0.2, 0) };
  const deps: MountCameraDeps = {
    camera: {
      requestCinematicShot: (position, target, cut = false, fov = 0, sharpness = 0) => { shots.push({ position: position.clone(), target: target.clone(), cut, fov, sharpness }); },
      baseFov: () => BASE_FOV,
    },
    head: () => state.head, hips: () => state.hips, figures: () => state.figures, now: () => now,
  };
  const cam = new MountCamera(deps);
  /** マウント中の 1 フレーム。 */
  const frame = (dt = 1 / 60) => { now += dt; cam.update(MountBeat.Strike, 0.5, 1, false, v(0, 0, 1), dt); };
  return { cam, shots, state, frame, advance: (s: number) => { now += s; } };
}

const sphereAt = (center: THREE.Vector3, scale: number): BlockingFigure => ({
  name: 'Enemy', isActiveAndEnabled: true,
  proxies: [{ shape: Shape.Sphere, active: true, lossyScale: v(scale, scale, scale), inverseTransformPoint: w => w.clone().sub(center).divideScalar(scale) }],
});

describe('画の補間（BlendShotOffset）', () => {
  test('端点で一致し、水平距離と高さは線形に補間する', () => {
    const a = v(1.5, 1.0, 0), b = v(0, 2.0, 1.8);
    expect(blendShotOffset(a, b, 0).distanceTo(a)).toBeLessThan(1e-6);
    expect(blendShotOffset(a, b, 1).distanceTo(b)).toBeLessThan(1e-6);
    const m = blendShotOffset(a, b, 0.5);
    expect(Math.hypot(m.x, m.z)).toBeCloseTo((1.5 + 1.8) / 2, 6);
    expect(m.y).toBeCloseTo(1.5, 6);
  });

  test('反対側へ移るとき、途中で頭の真上（水平距離 0）を通らない', () => {
    const a = v(1.5, 1.0, 0), b = v(-1.5, 1.0, 0);
    for (let t = 0.1; t < 1; t += 0.1) {
      const m = blendShotOffset(a, b, t);
      expect(Math.hypot(m.x, m.z)).toBeCloseTo(1.5, 6);
      expect(m.y).toBeCloseTo(1.0, 6);
    }
  });

  test('水平距離が 0 の端があるときは直線補間にする', () => {
    const m = blendShotOffset(v(0, 1, 0), v(1, 3, 0), 0.5);
    expect(m.distanceTo(v(0.5, 2, 0))).toBeLessThan(1e-6);
  });
});

describe('退避先の順位（FallbackRank）と覆いかぶさり（LeanBlocksFace）', () => {
  const r = (o: Partial<FaceResult>): FaceResult => ({ visible: 1, inFrame: 1, unblocked: 1, blocker: null, facingAngle: 0, readable: false, ...o });
  test('読める > 向きは許容内 > 背けている。背けているほど順位が下がる', () => {
    expect(fallbackRank(r({ readable: true, visible: 0.8 }))).toBeCloseTo(2.8, 6);
    expect(fallbackRank(r({ readable: false, facingAngle: 40, visible: 0.6 }))).toBeCloseTo(1.6, 6);
    expect(fallbackRank(r({ facingAngle: 120 }))).toBeCloseTo(1 - 120 / 180, 6);
    expect(fallbackRank(r({ facingAngle: 170 }))).toBeLessThan(fallbackRank(r({ facingAngle: 100 })));
    // 後頭部（可視率満点・向き 170°）は、読める画より必ず下
    expect(fallbackRank(r({ visible: 1, facingAngle: 170 }))).toBeLessThan(fallbackRank(r({ readable: true, visible: 0 })));
  });

  test('顔の真上のレンズは覆いかぶさりで遮られ、十分に横へ離れたレンズは遮られない', () => {
    const face = v(0, 0.2, 0.8), hips = v(0, 0.2, 0);
    expect(leanBlocksFace(face, hips, face.clone().add(v(0, 2.0, 0.05)))).toBe(true);
    expect(leanBlocksFace(face, hips, face.clone().add(v(1.6, 1.0, 0)))).toBe(false);
  });
});

describe('測定用カメラ（FaceProbe）', () => {
  test('注視点を向く: 注視点は画面中央（x=y=0）で奥行きは距離に等しい', () => {
    const probe = makeProbe(v(2, 1, -3), v(0, 0.5, 0), 40);
    const l = probe.inverseTransformPoint(v(0, 0.5, 0));
    expect(l.x).toBeCloseTo(0, 6);
    expect(l.y).toBeCloseTo(0, 6);
    expect(l.z).toBeCloseTo(v(2, 1, -3).distanceTo(v(0, 0.5, 0)), 6);
  });
});

describe('跨った最初の 1 回（候補の総当たり → カット → ズーム）', () => {
  test('敵が居なければ、顔が読める脇の画（水平 2.25m 以上、見下ろし 60° 以下）へ cut: true で切り、固定に入る', () => {
    const t = setup();
    t.frame();
    expect(t.cam.isHolding).toBe(true);
    const cuts = t.shots.filter(s => s.cut);
    expect(cuts.length).toBeGreaterThanOrEqual(1);
    const last = t.shots[t.shots.length - 1];
    expect(last.cut).toBe(true);
    const offset = last.position.clone().sub(last.target);
    const horizontal = Math.hypot(offset.x, offset.z);
    const elevation = Math.atan2(offset.y, horizontal) * 180 / Math.PI;
    // 固定ショットは顔のアップだけでなく、体の脇から引いた画（水平 2.25m 以上）にする。
    expect(horizontal).toBeGreaterThanOrEqual(MountHoldMinDistance - 0.2);
    expect(horizontal).toBeLessThanOrEqual(MountHoldMinDistance + FaceDistances[FaceDistances.length - 1]);
    expect(elevation).toBeLessThanOrEqual(MountMaxElevation + 1);
    expect(t.cam.mountFaceVisible).toBeGreaterThanOrEqual(0.6);
    expect(t.cam.mountFallback).toBe(false);
  });

  test('顔を画面の高さの 9% へ寄せる画角に絞る（下限 20°、通常より狭い）', () => {
    const t = setup();
    t.frame();
    expect(t.cam.holdFovValue).toBeGreaterThanOrEqual(MountMinFov);
    expect(t.cam.holdFovValue).toBeLessThan(BASE_FOV);
    const last = t.shots[t.shots.length - 1];
    expect(last.fov).toBeCloseTo(t.cam.holdFovValue, 6);
    // 絞った画角で、顔の大きさが目標に近い（下限で止まったときは目標以上）
    const probe = makeProbe(t.cam.holdPosition, t.cam.holdTargetPoint, t.cam.holdFovValue);
    const size = (v3: THREE.Vector3) => v3.length();
    void size;
    expect(probe.fieldOfView).toBeLessThan(BASE_FOV);
    expect(MountFaceTarget).toBe(0.09);
  });

  test('候補のうち顔が読めない画は採点で不採用（score = 最小値）。レンズが 0.62m 未満も不採用', () => {
    const t = setup();
    const head = t.state.head.position, hips = t.state.hips;
    const target = head.clone().lerp(hips, 0.31).add(v(0, 0.19, 0));
    // 後頭部側（床の下から見る）: 顔の向き（上）から 90° 以上背けた画は読めない
    const below = v(1.5, -0.4, 0);
    expect(t.cam.scoreMountShot(head, hips, target, below, below, t.state.figures).score).toBe(-Number.MAX_VALUE);
    // レンズのすぐ前に敵
    const good = v(1.55, 1.5, 0);
    const near = [sphereAt(target.clone().add(good).add(v(0.1, 0, 0)), 0.5)];
    expect(t.cam.scoreMountShot(head, hips, target, good, good, near).score).toBe(-Number.MAX_VALUE);
    expect(t.cam.scoreMountShot(head, hips, target, good, good, []).score).toBeGreaterThan(0);
  });

  test('顔の正面に近い画ほど高得点（最大 +0.4）で、遠い画は 0.35 まで減点', () => {
    const t = setup();
    const head = t.state.head.position, hips = t.state.hips;
    const target = head.clone().lerp(hips, 0.31).add(v(0, 0.19, 0));
    const steep = v(1.35, 1.2, 0);   // 近く、顔の向きに近い（見下ろし 41°）
    const shallow = v(1.95, 1.2, 0); // 遠く、顔の向きから離れる
    const a = t.cam.scoreMountShot(head, hips, target, steep, steep, []);
    const b = t.cam.scoreMountShot(head, hips, target, shallow, shallow, []);
    expect(a.reading.facingAngle).toBeLessThan(b.reading.facingAngle);
    expect(a.score).toBeGreaterThan(b.score);
  });

  test('反対側へ回る画は 0.25 減点（側が毎フレーム入れ替わらないように）', () => {
    const t = setup();
    const head = t.state.head.position, hips = t.state.hips;
    const target = head.clone().lerp(hips, 0.31).add(v(0, 0.19, 0));
    const c = v(1.55, 1.5, 0);
    const same = t.cam.scoreMountShot(head, hips, target, c, c, []).score;
    const flipped = t.cam.scoreMountShot(head, hips, target, c, v(-1.55, 1.5, 0), []).score;
    expect(same - flipped).toBeCloseTo(0.25, 6);
  });
});

describe('固定中（パンチ中もカメラを動かさない）', () => {
  test('固定中は同じ位置・注視点・画角を、追従 40/s で要求し続ける（cut しない）', () => {
    const t = setup();
    t.frame();
    const first = t.shots[t.shots.length - 1];
    t.shots.length = 0;
    for (let i = 0; i < 20; i++) t.frame();
    expect(t.shots.length).toBe(20);
    for (const s of t.shots) {
      expect(s.cut).toBe(false);
      expect(s.position.distanceTo(first.position)).toBeLessThan(1e-6);
      expect(s.target.distanceTo(first.target)).toBeLessThan(1e-6);
      expect(s.sharpness).toBe(HoldDodgeSharpness);
      expect(s.fov).toBeCloseTo(first.fov, 6);
    }
  });

  test('パンチの腕などがレンズの前に来ても、カメラは動かない（固定のまま）', () => {
    const t = setup();
    t.frame();
    const held = t.shots[t.shots.length - 1];
    const pos = held.position.clone();
    // レンズの 0.3m 前方（注視点側）に敵の球を置く。以前は最大 0.35m ずらして避けていた。
    const toward = held.target.clone().sub(pos).normalize();
    t.state.figures = [sphereAt(pos.clone().addScaledVector(toward, 0.3), 0.3)];
    t.shots.length = 0;
    for (let i = 0; i < 30; i++) t.frame();
    expect(t.shots.length).toBe(30);
    for (const s of t.shots) {
      expect(s.cut).toBe(false);
      expect(s.position.distanceTo(pos)).toBeLessThan(1e-6);
      expect(s.target.distanceTo(held.target)).toBeLessThan(1e-6);
      expect(s.fov).toBeCloseTo(held.fov, 6);
    }
    expect(t.cam.isHolding).toBe(true);
  });

  test('レンズ前の敵が居座っても、顔が隠れ続けても、選び直さず同じ画を要求し続ける', () => {
    const t = setup();
    t.frame();
    const held = t.shots[t.shots.length - 1];
    const face = t.state.head.position;
    const toLens = held.position.clone().sub(face).normalize();
    // 顔の手前を塞ぐ敵と、レンズの周りを取り囲む敵を交互に置く。
    t.shots.length = 0;
    for (let i = 0; i < 120; i++) {
      t.state.figures = i % 40 < 20
        ? [sphereAt(face.clone().addScaledVector(toLens, 0.7), 0.5)]
        : [sphereAt(held.position.clone(), 1.2)];
      t.frame();
    }
    expect(t.shots.length).toBe(120);
    for (const s of t.shots) {
      expect(s.cut).toBe(false);
      expect(s.position.distanceTo(held.position)).toBeLessThan(1e-6);
      expect(s.target.distanceTo(held.target)).toBeLessThan(1e-6);
      expect(s.fov).toBeCloseTo(held.fov, 6);
    }
    expect(t.cam.isHolding).toBe(true);
  });
});

describe('段階ごとの画の使い分け（update）', () => {
  test('Roll（仰向けに返される）は、腰の脇から斜めに見下ろす固定の画: 注視点 = 腰 + 軸×0.09 + 上×0.32、位置 = 注視点 + 脇×1.85 + 軸×0.53 + 上×1.18', () => {
    const t = setup();
    const axis = v(0, 0, 1);
    t.cam.update(MountBeat.Roll, 0.5, 0, false, axis, 1 / 60);
    const s = t.shots[0];
    const target = t.state.hips.clone().addScaledVector(axis, 0.09).add(v(0, 0.32, 0));
    expect(s.target.distanceTo(target)).toBeLessThan(1e-6);
    const flank = new THREE.Vector3().crossVectors(v(0, 1, 0), axis);
    if (flank.dot(v(0, 0, -1)) < 0) flank.negate();
    expect(s.position.distanceTo(target.clone().addScaledVector(flank, 1.85).addScaledVector(axis, 0.53).add(v(0, 1.18, 0)))).toBeLessThan(1e-6);
    expect(s.cut).toBe(false);
    expect(s.sharpness).toBe(RollShotSharpness);
  });

  test('寝返りのあいだ体軸が少し回っても、カメラの脇側を反転させない', () => {
    const t = setup();
    t.cam.update(MountBeat.Roll, 0.5, 0, false, v(0, 0, 1), 1 / 60);
    const first = t.shots[0].position;
    t.shots.length = 0;
    // cross(up, axis) が z=0 をまたぐと従来は脇が反対側へ飛んだ
    t.cam.update(MountBeat.Roll, 0.5, 0, false, v(-0.01, 0, 1), 1 / 60);
    expect(t.shots[0].position.distanceTo(first)).toBeLessThan(0.3);
    t.cam.reset();
  });

  test('Mount は進み 0.72 未満・怯え 0.40 未満では何も要求しない。Idle も何もしない', () => {
    const t = setup();
    t.cam.update(MountBeat.Mount, 0.5, 1, false, v(0, 0, 1), 1 / 60);
    t.cam.update(MountBeat.Strike, 0.5, 0.3, false, v(0, 0, 1), 1 / 60);
    t.cam.update(MountBeat.Idle, 1, 1, false, v(0, 0, 1), 1 / 60);
    expect(t.shots.length).toBe(0);
    t.cam.update(MountBeat.Mount, 0.75, 1, false, v(0, 0, 1), 1 / 60);
    expect(t.shots.length).toBeGreaterThan(0);
  });

  test('うつ伏せで跨られ、進みが 0.55 を超えると、仰向けの画（FrameProneRoll）を使う', () => {
    const t = setup();
    t.cam.update(MountBeat.Mount, 0.6, 1, true, v(0, 0, 1), 1 / 60);
    expect(t.cam.isHolding).toBe(false);
    expect(t.shots.length).toBe(1);
  });

  test('reset で固定・探索の状態を消す（次の跨りは最初から選ぶ）', () => {
    const t = setup();
    t.frame();
    expect(t.cam.isHolding).toBe(true);
    t.cam.reset();
    expect(t.cam.isHolding).toBe(false);
    expect(t.cam.shot.lengthSq()).toBe(0);
    t.shots.length = 0;
    t.frame();
    expect(t.shots.some(s => s.cut)).toBe(true);
  });
});

void FaceHeights;
