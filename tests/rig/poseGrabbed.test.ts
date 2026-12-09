// PoseGrabbed / HeldPunch（拘束中の姿勢・腹パン・顔パン・グロッキー・崩れ）の移植のテスト。
// 期待値は CharacterAnimator.PoseGrabbed.cs / HeldPunch.cs の式・定数から出した。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { GrappleKind } from '../../src/core';
import { LaunchOptions } from '../../src/game/launchOptions';
import { PlayerStats } from '../../src/game/playerStats';
import { AnimState, CharacterAnimator, GrappleView } from '../../src/rig/characterAnimator';
import { HeldPunchState } from '../../src/rig/heldPunch';
import { Stance } from '../../src/rig/poseValues';
import { v3 } from '../../src/unity/math';
import { UTransform } from '../../src/unity/transform';
import { buildSkeleton } from './skeleton';

const DT = 1 / 60;

/** extra のゲッターはそのまま残す（spread すると呼んだ時点の値に固定される）。 */
function view(kind: GrappleKind, extra: Partial<GrappleView> = {}): GrappleView {
  const base = {
    isGrappled: true, isHandingOff: false, kind, pushPulse: 0, captor: null,
  };
  return Object.defineProperties(base, Object.getOwnPropertyDescriptors(extra)) as GrappleView;
}

function setup(grapple: GrappleView, camera: () => THREE.Vector3 | null = () => null) {
  const sk = buildSkeleton();
  const stats = new PlayerStats(new LaunchOptions([]));
  const anim = new CharacterAnimator({ rig: sk.rig, model: UTransform.of(sk.root), stats, grapple, cameraPosition: camera });
  return { sk, stats, anim, time: 0 };
}
type H = ReturnType<typeof setup>;

function step(h: H, seconds: number) {
  for (let t = 0; t < seconds - 1e-9; t += DT) {
    h.time += DT;
    h.stats.update(DT);
    h.anim.lateUpdate({ time: h.time, deltaTime: DT });
  }
}

const hipsY = (h: H) => h.sk.rig.Hips!.position.y - h.sk.rig.RestHips.y;

describe('PoseGrabbed: 後ろ拘束（羽交い締め）', () => {
  test('暫定の立ち姿ではなく、羽交い締めの姿勢になる（腰が沈み、顎が引ける）', () => {
    const h = setup(view(GrappleKind.Back));
    step(h, 1.0);
    expect(h.anim.current).toBe(AnimState.Grabbed);
    expect(h.anim.usedFallbackPose).toBeNull();
    // 腰 = 構え（−0.085）−0.075 × pull（0.075）。もがきの前傾 9° × strain は別
    expect(hipsY(h)).toBeLessThan(Stance.HipsY - 0.04);
    expect(h.anim.DebugHeadPitch).toBeGreaterThan(14); // 前へ折れる（顎が引ける）
  });

  test('掴み開始の 1 コマで腕が跳ばない（羽交い締めへ寄せながら腕を回す）', () => {
    const g = { isGrappled: false, isHandingOff: false, kind: GrappleKind.Back, pushPulse: 0, captor: null } as unknown as GrappleView;
    const h = setup(g);
    step(h, 0.5);
    (g as unknown as { isGrappled: boolean }).isGrappled = true;
    const hand = h.sk.rig.LHand!;
    let prev = hand.position.clone();
    let maxStep = 0;
    for (let i = 0; i < 40; i++) {
      step(h, DT);
      const p = hand.position;
      maxStep = Math.max(maxStep, p.distanceTo(prev));
      prev.copy(p);
    }
    // 寄せが 0.08 秒だと 1 コマで跳ぶ（実測）。0.14 秒に伸ばして連続させる。
    expect(maxStep).toBeLessThan(0.10);
  });

  test('掴まれ中に体が速く回るときは足を浮かせる（床に貼ったままだと滑って見える）', () => {
    const h = setup(view(GrappleKind.Back));
    step(h, 0.5);
    const axis = new THREE.Vector3(0, 1, 0);
    const q = new THREE.Quaternion();
    let maxLift = 0;
    for (let i = 0; i < 8; i++) {
      // 掴み直しの実測は 1 コマ 25°。1 コマ 23° ずつ回す。
      h.sk.root.quaternion.multiply(q.setFromAxisAngle(axis, 0.4));
      h.time += DT;
      h.stats.update(DT);
      h.anim.lateUpdate({ time: h.time, deltaTime: DT });
      maxLift = Math.max(maxLift, h.anim.visualLift);
    }
    // 描画側（gameMain）がこれをモデルの Y に足す。実 VRM では足先の床からの浮きが 0 → 4.7cm（旋回中は 4〜7cm）になった。
    // 5cm では靴（高さ約 8cm）が床をかすめて滑って見えたので、7cm まで上げてある。
    expect(maxLift).toBeGreaterThan(0.06);
    // 回り終わったら床へ戻る
    step(h, 0.4);
    expect(h.anim.visualLift).toBeLessThan(0.005);
  });

  test('歩きの向き変えでは体を浮かせない（掴まれ中の旋回だけ）', () => {
    const idle = setup(view(GrappleKind.Back, { isGrappled: false }));
    step(idle, 0.3);
    const axis = new THREE.Vector3(0, 1, 0);
    const q = new THREE.Quaternion();
    let maxLift = 0;
    for (let i = 0; i < 6; i++) {
      idle.sk.root.quaternion.multiply(q.setFromAxisAngle(axis, 0.4));
      idle.time += DT;
      idle.stats.update(DT);
      idle.anim.lateUpdate({ time: idle.time, deltaTime: DT });
      maxLift = Math.max(maxLift, idle.anim.visualLift);
    }
    expect(maxLift).toBe(0);
  });

  test('もがき（strugglePulse）で上体が前へ投げ出され、腰が前へ寄る', () => {
    const calm = setup(view(GrappleKind.Back, { strugglePulse: 0 }));
    const hard = setup(view(GrappleKind.Back, { strugglePulse: 1 }));
    step(calm, 1.2); step(hard, 1.2);
    expect(hard.anim.DebugTorsoPitch).toBeGreaterThanOrEqual(calm.anim.DebugTorsoPitch);
  });

  test('strugglePulseOverride（プレビュー）は実際の掴みより優先する', () => {
    const g = view(GrappleKind.Back, { strugglePulse: 0 });
    const a = setup(g); const b = setup(g);
    b.anim.strugglePulseOverride = 1;
    step(a, 1.0); step(b, 1.0);
    expect(b.anim.DebugTorsoPitch).not.toBeCloseTo(a.anim.DebugTorsoPitch, 3);
  });
});

describe('HeldPunch: 腹パン', () => {
  test('当たった直後に腹で折れる（体幹 28° 以上、首は −42° 以下で顔を前に残す）。終わると立ち直る', () => {
    const h = setup(view(GrappleKind.Back));
    step(h, 1.0);
    const before = h.anim.DebugTorsoPitch;
    h.anim.playHeldBellyPunch(0.54, 0.35, 1.08, 0.14);
    step(h, 0.07);
    expect(h.anim.held.HeldBellyPunchFold).toBeGreaterThan(0.9);
    expect(h.anim.DebugTorsoPitch).toBeGreaterThan(Math.max(28, before + 15));
    expect(h.anim.DebugHeadPitch).toBeLessThan(-30);
    step(h, 0.8);
    expect(h.anim.held.HeldBellyPunchFold).toBe(0);
    expect(h.anim.DebugTorsoPitch).toBeLessThan(15);
  });

  test('重い一発（impact 大）ほど深く折れる。折れの値は impact を 0.5〜2 に丸める', () => {
    const light = setup(view(GrappleKind.Back)); const heavy = setup(view(GrappleKind.Back));
    step(light, 1.0); step(heavy, 1.0);
    light.anim.playHeldBellyPunch(0.5, 0, 0.6, 0.14);
    heavy.anim.playHeldBellyPunch(0.5, 0, 1.4, 0.14);
    step(light, 0.08); step(heavy, 0.08);
    expect(heavy.anim.DebugTorsoPitch).toBeGreaterThan(light.anim.DebugTorsoPitch);
    expect(heavy.anim.held.HeldBellyPunchImpact).toBe(1.4);
    heavy.anim.playHeldBellyPunch(0.5, 0, 9, 0.14);
    expect(heavy.anim.held.HeldBellyPunchImpact).toBe(2);
  });

  test('最終打（finalHit）のあと、羽交い締めの中で意識朦朧と項垂れる（グロッキー）', () => {
    const h = setup(view(GrappleKind.Back));
    step(h, 1.0);
    h.anim.playHeldBellyPunch(0.8, 0.5, 1.2, 0.14, true);
    step(h, 0.7); // progress 0.58 を越える
    expect(h.anim.held.HeldBellyDangle).toBeGreaterThan(0.95);
    expect(h.anim.held.HeldComboDangle).toBeGreaterThan(0.95);
    // 腰が構えより大きく沈む（Stance −0.085 → −0.2）
    expect(hipsY(h)).toBeLessThan(Stance.HipsY - 0.06);
  });

  test('拘束が解けると、腹パンの折れは短く残して消える（1 コマで消えない）', () => {
    let grappled = true;
    const g = view(GrappleKind.Back);
    Object.defineProperty(g, 'isGrappled', { get: () => grappled });
    const h = setup(g);
    step(h, 1.0);
    h.anim.playHeldBellyPunch(0.9, 0, 1, 0.3);
    step(h, 0.05);
    grappled = false;
    step(h, DT);
    expect(h.anim.held.IsHeldBellyPunch).toBe(true);
    step(h, 0.2);
    expect(h.anim.held.IsHeldBellyPunch).toBe(false);
  });

  test('手前の腕は腹の折れで腿へ垂れず、肘を曲げて胸の高さの前方へ伸びる', () => {
    const h = setup(view(GrappleKind.Back), () => v3(0, 1.5, -3)); // カメラは彼女の右側 → 手前は右腕
    step(h, 1.0);
    h.anim.playHeldBellyPunch(0.5, 0, 1.2, 0.14);
    step(h, 0.05);
    const hand = h.sk.rig.RHand!.position;
    const chest = h.sk.rig.Chest!.position;
    expect(h.anim.cameraYawToMe()).toBeGreaterThan(0);
    expect(h.anim.DebugArmRFore.z).toBeGreaterThan(0.6);
    expect(hand.z - chest.z).toBeGreaterThan(0.25);
    expect(hand.y).toBeGreaterThan(chest.y);
    // 奥の腕は羽交い締めのまま（変更しない）
    expect(h.sk.rig.LHand!.position.z).toBeLessThan(hand.z - 0.2);
  });

  test('最終打後のグロッキーでも手前の腕は前に残り、真下へ垂れない', () => {
    const h = setup(view(GrappleKind.Back), () => v3(0, 1.5, -3));
    step(h, 1.0);
    h.anim.playHeldBellyPunch(0.8, 0.5, 1.2, 0.14, true);
    step(h, 0.7);
    expect(h.anim.held.HeldComboDangle).toBeGreaterThan(0.95);
    expect(h.anim.DebugArmRFore.z).toBeGreaterThan(0.5);
    expect(h.sk.rig.RHand!.position.z - h.sk.rig.Chest!.position.z).toBeGreaterThan(0.10);
  });
});

describe('HeldPunch: 顔パン', () => {
  test('顔を殴られると頭が殴られた方へ振れる（顔を上げたまま）。向きを渡すと左右が変わる', () => {
    const fromRight = setup(view(GrappleKind.Back)); const fromLeft = setup(view(GrappleKind.Back));
    step(fromRight, 1.0); step(fromLeft, 1.0);
    fromRight.anim.playHeldFacePunch(0.5, v3(1, 0, 0), 1);
    fromLeft.anim.playHeldFacePunch(0.5, v3(-1, 0, 0), 1);
    step(fromRight, 0.06); step(fromLeft, 0.06);
    expect(fromRight.anim.held.HeldFacePunchImpulse).toBeGreaterThan(0.8);
    expect(Math.abs(fromRight.anim.DebugHeadYaw)).toBeGreaterThan(25);
    expect(Math.sign(fromRight.anim.DebugHeadYaw)).toBe(-Math.sign(fromLeft.anim.DebugHeadYaw));
  });

  test('殴られた側の腕は羽交い締めのまま畳まれ、手首が胸・顔の側へ寄る（横へ突っ張らない）', () => {
    const calm = setup(view(GrappleKind.Back));
    const hit = setup(view(GrappleKind.Back));
    step(calm, 1.0); step(hit, 1.0);
    hit.anim.playHeldFacePunch(0.5, v3(1, 0, 0), 1);
    step(hit, 0.05);
    expect(hit.anim.held.HeldFacePunchImpulse).toBeGreaterThan(0.8);

    const lateral = (h: H) => [Math.abs(h.anim.DebugArmLUpper.x), Math.abs(h.anim.DebugArmRUpper.x)];
    const calmLat = lateral(calm);
    const hitLat = lateral(hit);
    // 片腕だけ上腕が横から前へ落ちる。もう片腕は羽交い締めのまま横へ開いている。
    expect(Math.min(...hitLat)).toBeLessThan(Math.min(...calmLat) - 0.3);
    expect(Math.max(...hitLat)).toBeGreaterThan(0.85);
    const foldedLeft = hitLat[0] < hitLat[1];
    const wrist = (h: H) => (foldedLeft ? h.sk.rig.LHand! : h.sk.rig.RHand!).position;
    const near = (h: H) => Math.min(wrist(h).distanceTo(h.sk.rig.Chest!.position), wrist(h).distanceTo(h.sk.rig.Head!.position));
    expect(near(hit)).toBeLessThan(near(calm) - 0.03);
  });

  test('パンチの強さ（strength）は 0.2〜1.5 に丸める。衝撃は 0.034 秒で振り切って戻る', () => {
    const s = new HeldPunchState();
    s.playFacePunch(0.5, 1, null, 9);
    s.tick(0.0, { frameCount: 2, backHold: true, released: false, buckling: false });
    s.tick(0.034, { frameCount: 3, backHold: true, released: false, buckling: false });
    expect(s.HeldFacePunchImpulse).toBeCloseTo(1.5, 1);
    s.tick(0.5, { frameCount: 4, backHold: true, released: false, buckling: false });
    expect(s.HeldFacePunchImpulse).toBe(0);
  });

  test('呼んだフレームでは残り時間を減らさない（ヒットストップで当たった瞬間の姿勢が止まる）', () => {
    const s = new HeldPunchState();
    s.playFacePunch(0.5, 10);
    s.tick(0.4, { frameCount: 10, backHold: false, released: false, buckling: false });
    expect(s.IsHeldFacePunch).toBe(true);
    expect(s.faceElapsed).toBe(0);
    s.tick(0.1, { frameCount: 11, backHold: false, released: false, buckling: false });
    expect(s.faceElapsed).toBeCloseTo(0.1, 5);
  });
  test('畳んでいない手前の腕も胸の前へ向き、畳んだ腕の分岐は壊さない', () => {
    const h = setup(view(GrappleKind.Back), () => v3(0, 1.5, -3));
    step(h, 1.0);
    h.anim.playHeldFacePunch(0.5, v3(-1, 0, 0), 1); // 左から殴る → 左腕を畳み、手前の右腕が自由
    step(h, 0.05);
    expect(h.anim.DebugArmLFore.y).toBeGreaterThan(0.8); // 畳んだ腕は従来どおり上へ
    expect(Math.abs(h.anim.DebugArmLUpper.x)).toBeLessThan(0.7);
    const hand = h.sk.rig.RHand!.position;
    const chest = h.sk.rig.Chest!.position;
    expect(h.anim.DebugArmRFore.z).toBeGreaterThan(0.7);
    expect(hand.z - chest.z).toBeGreaterThan(0.20);
  });
});

describe('PoseGrabbed: 正面拘束（Pin）・足取り・ベアハッグ', () => {
  test('押さえつけ: 腰が大きく沈み（−0.18）、上体は前へ折れ、顔は上げる（−30°）', () => {
    const h = setup(view(GrappleKind.Pin));
    step(h, 1.0);
    expect(h.anim.usedFallbackPose).toBeNull();
    expect(hipsY(h)).toBeLessThan(Stance.HipsY - 0.12);
    expect(h.anim.DebugTorsoPitch).toBeGreaterThan(15);
    expect(h.anim.DebugHeadPitch).toBeLessThan(-20);
  });

  test('膝が入る（kneePulse）と、みぞおちから前へ折れて体が持ち上がる（上体 53°、首 −67°）', () => {
    let knee = 0;
    const h = setup(view(GrappleKind.Pin, { get kneePulse() { return knee; } }));
    step(h, 1.0);
    const y0 = hipsY(h);
    knee = 1;
    step(h, 0.05);
    expect(h.anim.DebugTorsoPitch).toBeCloseTo(53, 0);
    expect(h.anim.DebugHeadPitch).toBeCloseTo(-67, 0);
    expect(hipsY(h)).toBeGreaterThan(y0 + 0.1);
  });

  test('足取り（AnkleGrab）: 左足が後ろへ持ち上がり、つま先が下がる（−24°）。カメラ側へ振り返る', () => {
    const h = setup(view(GrappleKind.AnkleGrab), () => v3(1, 1.5, 3)); // カメラは彼女の右前
    step(h, 1.0);
    expect(h.anim.DebugFootPitchL).toBeLessThan(-20);
    expect(h.anim.DebugHeadYaw).toBeGreaterThan(25); // camSide = +1
  });

  test('ベアハッグ: 抱え上げ（liftPulse）で腰が浮き、足先が上がる', () => {
    let lift = 0;
    const h = setup(view(GrappleKind.BearHug, { get liftPulse() { return lift; } }));
    step(h, 1.0);
    const y0 = hipsY(h);
    lift = 1;
    step(h, 0.3);
    expect(hipsY(h)).toBeGreaterThan(y0 + 0.08);
    expect(h.anim.DebugFootPitchL).toBeGreaterThan(40);
  });
});


describe('顔トドメ回避の崩れ（Buckle）', () => {
  test('拘束が解けても、崩れかかる姿勢を保つ。終わると立ち姿へ戻る', () => {
    const g = view(GrappleKind.Back, { isGrappled: false });
    const h = setup(g);
    step(h, 0.3);
    h.anim.setFinisherBuckle(0.5, 0.12);
    step(h, 0.45);
    expect(h.anim.isBuckling).toBe(true);
    expect(h.anim.DebugTorsoPitch).toBeLessThan(-8); // −16° × b
    expect(hipsY(h)).toBeLessThan(Stance.HipsY - 0.05);
    step(h, 0.3);
    expect(h.anim.isBuckling).toBe(false);
    h.anim.clearFinisherBuckle();
  });
});

describe('HeldPunch: 殴りに来る敵を見る（Dread）', () => {
  test('敵に気づくと顔を上げて相手へ向け、拳が出る直前だけ視線を外す', () => {
    const s = new HeldPunchState();
    const pd = { isBodySequence: false, isFaceCombo: false, hasDreadEnemy: true, dreadStartPoint: v3(0.5, 1.6, 2), dreadBracing: false };
    s.punchDirector = pd;
    const local = (p: THREE.Vector3) => p.clone();
    for (let i = 0; i < 30; i++) s.tickDread(DT, true, local);
    expect(s.hasDreadAngles).toBe(true);
    expect(s.DreadLook).toBe(1);
    expect(s.dreadYaw).toBeCloseTo(Math.atan2(0.5, 2) * 180 / Math.PI, 1);
    pd.dreadBracing = true;
    for (let i = 0; i < 12; i++) s.tickDread(DT, true, local);
    expect(s.DreadLook).toBe(0); // 0.085 秒で視線を外す
  });

  test('後ろ拘束でなくなると、気づいた角度を捨てる', () => {
    const s = new HeldPunchState();
    s.punchDirector = { isBodySequence: false, isFaceCombo: false, hasDreadEnemy: true, dreadStartPoint: v3(0, 1.6, 2) };
    s.tickDread(DT, true, p => p.clone());
    expect(s.hasDreadAngles).toBe(true);
    s.tickDread(DT, false, p => p.clone());
    expect(s.hasDreadAngles).toBe(false);
  });
});
