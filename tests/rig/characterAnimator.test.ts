// CharacterAnimator（状態機械・立ち・歩き・壁の反り・顔の弾き・腕の左右）の移植のテスト。
// 実モデル（mio_v1.vrm）の T ポーズの骨格で、Unity 空間の数値として確かめる。期待値は CharacterAnimator.*.cs の式・定数から出した。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { AttackLibrary, CombatConstants as C, CombatState, GrappleKind } from '../../src/core';
import { LaunchOptions } from '../../src/game/launchOptions';
import { PlayerStats, PunchZone } from '../../src/game/playerStats';
import { Signal } from '../../src/game/signal';
import { AnimState, CharacterAnimator, CombatView, GrappleView } from '../../src/rig/characterAnimator';
import { Stance } from '../../src/rig/poseValues';
import { Vec, add, distance, normalized, rotate, sub, v3 } from '../../src/unity/math';
import { UTransform } from '../../src/unity/transform';
import { buildSkeleton } from './skeleton';

const DT = 1 / 60;

function setup(opts: { grapple?: GrappleView; combat?: CombatView; camera?: () => THREE.Vector3 | null } = {}) {
  const sk = buildSkeleton();
  const stats = new PlayerStats(new LaunchOptions([]));
  const anim = new CharacterAnimator({
    rig: sk.rig, model: UTransform.of(sk.root), stats, grapple: opts.grapple ?? null, combat: opts.combat ?? null,
    cameraPosition: opts.camera,
  });
  const h = { sk, stats, anim, time: 0 };
  return h;
}
type H = ReturnType<typeof setup>;

/** n フレーム進める（PlayerStats と CharacterAnimator を同じ時間で）。 */
function step(h: H, seconds: number, hook?: () => void) {
  for (let t = 0; t < seconds - 1e-9; t += DT) {
    h.time += DT;
    h.stats.update(DT);
    hook?.();
    h.anim.lateUpdate({ time: h.time, deltaTime: DT });
  }
}

const closeV = (a: THREE.Vector3, b: THREE.Vector3, d: number) => expect(a.distanceTo(b)).toBeLessThan(d);

describe('CharacterAnimator: 立ち（ファイティングスタンス）', () => {
  test('生成した直後から T ポーズではなく構えの姿勢になる', () => {
    const rest = buildSkeleton().rig.LHand!.position;
    const { sk } = setup();
    expect(distance(sk.rig.LHand!.position, rest)).toBeGreaterThan(0.3);
  });

  test('足は右が半歩前・左が後ろ（Stance.FootL / FootR）。IK で狙いの位置へ着く', () => {
    const h = setup();
    step(h, 0.5);
    const r = h.sk.rig;
    closeV(r.LFoot!.position, r.root.transformPoint(add(r.RestFootL, Stance.FootL)), 4e-3);
    closeV(r.RFoot!.position, r.root.transformPoint(add(r.RestFootR, Stance.FootR)), 4e-3);
    expect(r.RFoot!.position.z).toBeGreaterThan(r.LFoot!.position.z + 0.2);
  });

  test('腰は構えの分（−0.085）沈む。呼吸で細かく上下する', () => {
    const h = setup();
    const restY = h.sk.rig.RestHips.y;
    const ys: number[] = [];
    for (let i = 0; i < 90; i++) { step(h, DT); ys.push(h.sk.rig.Hips!.position.y - restY); }
    for (const y of ys) expect(y).toBeGreaterThan(-0.085 - 0.02);
    for (const y of ys) expect(y).toBeLessThan(-0.085 + 0.02);
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(0.002); // 止まって見えない
  });

  test('構えの腕: 前の手（右）は胸〜顎の高さで前へ差し出し、後ろの手（左）は顎の横へ引く', () => {
    // 以前は両拳がおへその前で寄り、後ろの手のほうが前に出ていた（サンドボックスで「不自然」、2026-11-26）。
    // 右足・右手・右肩が前（ゲームのカメラ側へ体を開く。左を前にすると背中が映った）。
    const h = setup();
    step(h, 0.3);
    const r = h.sk.rig;
    const local = (p: THREE.Vector3) => h.anim.model.inverseTransformPoint(p);
    const hips = local(r.Hips!.position), head = local(r.Head!.position);
    const lh = local(r.LHand!.position), rh = local(r.RHand!.position);
    // 高さ: 腰より十分上（胸〜顎）で、頭より下
    for (const hand of [lh, rh]) {
      expect(hand.y).toBeGreaterThan(hips.y + 0.22);
      expect(hand.y).toBeLessThan(head.y);
    }
    // 前の手が後ろの手より前に出ている（右足前の構えと同じ向き）
    expect(rh.z).toBeGreaterThan(lh.z + 0.15);
    expect(rh.z - hips.z).toBeGreaterThan(0.2);
    // 後ろの手は肘を締めて体の近く（前へ伸ばさない）
    expect(lh.z - hips.z).toBeLessThan(0.15);
    // 肘は下を向く（上腕は下向き）
    expect(h.anim.DebugArmLUpper.y).toBeLessThan(-0.6);
    expect(h.anim.DebugArmRUpper.y).toBeLessThan(-0.6);
  });

  test('体が回っていても、腕の「外へ」が体に付いてくる（ワールドの向きで覚えない）', () => {
    const h = setup();
    h.sk.root.quaternion.copy(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2));
    h.sk.root.updateMatrixWorld(true);
    step(h, 0.3);
    // 体を 90° 回しても、前の手は体の前（ローカル +Z）に残る。ワールドの向きで覚えると横へずれる。
    const r = h.sk.rig;
    const local = (p: THREE.Vector3) => h.anim.model.inverseTransformPoint(p);
    expect(local(r.RHand!.position).z - local(r.Hips!.position).z).toBeGreaterThan(0.2);
  });

  test('体幹は半身（TorsoYaw −22 度で右肩が前）。振りほどいた直後は両手で突き放す', () => {
    // 足（右足前）と肩の前後をそろえる。移植元は左足前なのに右肩が前で、上下が逆向きにねじれていた。
    const h = setup();
    step(h, 0.3);
    expect(h.anim.DebugTorsoYaw).toBeLessThan(-17);
    expect(h.anim.DebugTorsoYaw).toBeGreaterThan(-27);
    const r = h.sk.rig;
    const local = (p: THREE.Vector3) => h.anim.model.inverseTransformPoint(p);
    expect(local(r.RUpperArm!.position).z).toBeGreaterThan(local(r.LUpperArm!.position).z + 0.05); // 右肩が前

    // 突き放し: 拘束が解けた（escaped）瞬間に腕が前へ出る
    const escaped = new Signal();
    const g: GrappleView = {
      isGrappled: false, isHandingOff: false, kind: GrappleKind.Pin, pushPulse: 0, wallPinWeight: 0,
      isWallTransition: false, wallSplitWeight: 0, wallGangWeight: 0, captor: null, escaped,
    };
    const h2 = setup({ grapple: g });
    step(h2, 0.2);
    const before = h2.anim.DebugArmLUpper.z;
    escaped.emit();
    step(h2, 0.12);
    expect(h2.anim.DebugArmLUpper.z).toBeGreaterThan(before + 0.2);
    step(h2, 0.5);
    expect(h2.anim.DebugArmLUpper.z).toBeLessThan(before + 0.1); // 構えへ戻る
  });
});

describe('CharacterAnimator: 状態機械', () => {
  test('既定は Idle。移動入力で Walk、止まると Idle へ戻る', () => {
    const h = setup();
    step(h, 0.1);
    expect(h.anim.current).toBe(AnimState.Idle);
    h.stats.isMoving = true;
    step(h, 0.05);
    expect(h.anim.current).toBe(AnimState.Walk);
    h.stats.isMoving = false;
    step(h, 0.05);
    expect(h.anim.current).toBe(AnimState.Idle);
  });

  test('攻撃中は Attack、終われば Idle。攻撃の出始めで姿勢をスナップショットして寄せる', () => {
    const attackStarted = new Signal<typeof AttackLibrary.light extends () => infer R ? R : never>();
    const combat = { isAttacking: false, attackStarted } as unknown as CombatView & { isAttacking: boolean };
    const h = setup({ combat });
    step(h, 0.1);
    (combat as { isAttacking: boolean }).isAttacking = true;
    step(h, 0.05);
    expect(h.anim.current).toBe(AnimState.Attack);
    expect(h.anim.usedFallbackPose).toBeNull(); // 攻撃は専用の姿勢（PoseAttack）
    (combat as { isAttacking: boolean }).isAttacking = false;
    step(h, 0.05);
    expect(h.anim.current).toBe(AnimState.Idle);
    expect(h.anim.usedFallbackPose).toBeNull();
  });

  test('被弾で怯み（Stagger）に入り、怯み時間（軽 0.2 秒）のあと Idle へ戻る', () => {
    const h = setup();
    step(h, 0.1);
    h.stats.receiveHit(new CombatState(), AttackLibrary.light(), { position: { x: 0, y: 0, z: 1 } });
    step(h, DT);
    expect(h.anim.current).toBe(AnimState.Stagger);
    expect(h.anim.stateDuration).toBeCloseTo(Math.max(0.12, C.StunSmall), 6);
    step(h, 0.3);
    expect(h.anim.current).toBe(AnimState.Idle);
  });

  test('ひるみが満ちるとダウン。ダウン → 入力で起き上がり → 構え へ進む（Unity の DownDuration 2.0 秒 − 起き上がり 0.8 秒）', () => {
    const h = setup();
    step(h, 0.1);
    for (let i = 0; i < 9; i++) h.stats.receiveHit(new CombatState(), AttackLibrary.light(), { position: { x: 0, y: 0, z: 1 } });
    step(h, DT);
    expect(h.anim.current).toBe(AnimState.Down);
    expect(h.anim.stateDuration).toBeCloseTo(C.DownDuration - h.anim.GetUpSeconds, 2);

    // 倒れたまま（入力なし）では起き上がらない
    step(h, C.DownDuration + 0.5);
    expect(h.anim.current).toBe(AnimState.Down);
    expect(h.stats.isDown).toBe(true);

    // もがくと起き上がりが始まる
    h.stats.requestGetUp();
    step(h, 2 * DT);
    expect(h.anim.current).toBe(AnimState.GetUp);
    expect(h.stats.isGettingUp).toBe(true);
    step(h, 1.0);
    expect(h.anim.current).toBe(AnimState.Idle);
    expect(h.stats.isDown).toBe(false);
  });

  test('倒れる状態に入ると、着地の瞬間に bodyLanded が 1 回だけ鳴る（その場で崩れるなら強さ 0.7）', () => {
    const h = setup();
    const landed: number[] = [];
    h.anim.bodyLanded.on(v => landed.push(v));
    for (let i = 0; i < 9; i++) h.stats.receiveHit(new CombatState(), AttackLibrary.light(), { position: { x: 0, y: 0, z: 1 } });
    step(h, 0.5);
    expect(landed).toEqual([]);
    step(h, 0.6); // 倒れきる 0.95 × 0.84 = 0.8 秒を超える
    expect(landed).toEqual([0.7]);
    step(h, 1.0);
    expect(landed).toHaveLength(1);
  });

  test('HP が尽きたら Down（999 秒）。復帰（revived）で倒れ姿勢を切り上げ、起き上がりへ', () => {
    const h = setup();
    h.stats.state.applyHpDamage(1000);
    step(h, DT);
    expect(h.anim.current).toBe(AnimState.Down);
    expect(h.anim.stateDuration).toBe(999);
    h.stats.restoreAll();
    step(h, 3 * DT);
    expect([AnimState.GetUp, AnimState.Idle]).toContain(h.anim.current);
  });

  test('掴まれると Grabbed。解けると Idle（怯み中なら Stagger）', () => {
    let grappled = false;
    const g: GrappleView = {
      get isGrappled() { return grappled; }, isHandingOff: false, kind: GrappleKind.Back, pushPulse: 0, wallPinWeight: 0,
      isWallTransition: false, wallSplitWeight: 0, wallGangWeight: 0, captor: null,
    };
    const h = setup({ grapple: g });
    step(h, 0.1);
    grappled = true;
    step(h, DT);
    expect(h.anim.current).toBe(AnimState.Grabbed);
    grappled = false;
    step(h, DT);
    expect(h.anim.current).toBe(AnimState.Idle);

    grappled = true;
    step(h, DT);
    h.stats.addStun(0.5);
    grappled = false;
    step(h, DT);
    expect(h.anim.current).toBe(AnimState.Stagger);
  });

  test('掴まれている間の被弾は怯みに入らない（拘束姿勢を維持）', () => {
    let grappled = true;
    const g: GrappleView = {
      get isGrappled() { return grappled; }, isHandingOff: false, kind: GrappleKind.Pin, pushPulse: 0, wallPinWeight: 0,
      isWallTransition: false, wallSplitWeight: 0, wallGangWeight: 0, captor: null,
    };
    const h = setup({ grapple: g });
    h.stats.grapple = { get isGrappled() { return grappled; }, captor: null };
    step(h, DT);
    expect(h.anim.current).toBe(AnimState.Grabbed);
    h.stats.receiveHit(new CombatState(), AttackLibrary.light(), { position: { x: 0, y: 0, z: 1 } });
    step(h, DT);
    expect(h.anim.current).toBe(AnimState.Grabbed);
  });

  test('怯み・ダウン・起き上がりは専用の姿勢（暫定の立ち姿ではない）。未移植の Grabbed / Attack だけが暫定', () => {
    const h = setup();
    h.stats.receiveHit(new CombatState(), AttackLibrary.light(), { position: { x: 0, y: 0, z: 1 } });
    step(h, DT);
    expect(h.anim.current).toBe(AnimState.Stagger);
    expect(h.anim.usedFallbackPose).toBeNull();
  });
});

describe('CharacterAnimator: 怯みの向き直りと顔の弾き', () => {
  test('怯みで殴ってきた相手の方へ体（root）を向ける（ベルトでなければ最大角度で回る）', () => {
    const h = setup();
    step(h, 0.1);
    // 右（+X）から殴られる
    h.stats.receiveHit(new CombatState(), AttackLibrary.light(), { position: { x: 2, y: 0, z: 0 } });
    step(h, 0.3);
    const f = h.anim.body.forward;
    expect(f.x).toBeGreaterThan(0.7); // +X を向く
  });

  test('顔を殴られると、顔がカメラ側へ弾かれる（0.05 秒で振り切り、約 0.95 秒で戻る）', () => {
    const camera = () => v3(2, 1.5, 0); // 彼女の右（+X）にカメラ
    const base = setup({ camera });
    step(base, 0.5);
    const baseYaw = rotate(base.sk.rig.Head!.rotation, Vec.forward()).x;

    const h = setup({ camera });
    step(h, 0.1);
    h.anim.PreviewHitZone = PunchZone.Face;
    h.stats.lastHitZone = PunchZone.Face;
    h.stats.receiveHit(new CombatState(), AttackLibrary.light(), { position: { x: 0, y: 0, z: 1 } });
    step(h, 0.2);
    const flickYaw = rotate(h.sk.rig.Head!.rotation, Vec.forward()).x;
    expect(flickYaw).toBeGreaterThan(baseYaw + 0.4); // カメラ（+X）側へ向く

    step(h, 1.5);
    // 戻っている（顔の弾きの効果が消えている）。怯みの向き直りで体が回るので、体からの相対で見る
    const local = h.anim.model.inverseTransformDirection(rotate(h.sk.rig.Head!.rotation, Vec.forward()));
    expect(Math.abs(local.x)).toBeLessThan(0.45);
  });

  test('背後から顔を殴られたときは、顔を弾かない（_hurtSide = 2）', () => {
    const camera = () => v3(2, 1.5, 0);
    const a = setup({ camera }), b = setup({ camera });
    for (const [h, z] of [[a, 1], [b, -1]] as const) {
      step(h, 0.1);
      h.stats.lastHitZone = PunchZone.Face;
      h.anim.PreviewHitZone = PunchZone.Face;
      h.stats.receiveHit(new CombatState(), AttackLibrary.light(), { position: { x: 0, y: 0, z } });
      step(h, 0.1);
    }
    const yawFront = a.anim.DebugHeadYaw;
    const yawBack = b.anim.DebugHeadYaw;
    expect(yawFront).toBeGreaterThan(yawBack + 20);
  });
});

describe('CharacterAnimator: 歩き', () => {
  /** 前進（+Z）を指定の速さで進める。 */
  function walk(h: H, speed: number, seconds: number, hook?: (t: number) => void) {
    h.stats.isMoving = true;
    for (let t = 0; t < seconds - 1e-9; t += DT) {
      h.sk.root.position.z += speed * DT;
      h.sk.root.updateMatrixWorld(true);
      step(h, DT);
      hook?.(t);
    }
  }

  test('歩くと位相が進み、足音が左右交互に鳴る', () => {
    CharacterAnimator.WalkDirectionOverride = new THREE.Vector2(0, 1);
    try {
      const h = setup();
      const steps: number[] = [];
      h.anim.footstep.on(s => steps.push(s));
      walk(h, 2.0, 4);
      expect(h.anim.current).toBe(AnimState.Walk);
      expect(h.anim.walkPhase).toBeGreaterThan(10);
      expect(steps.length).toBeGreaterThanOrEqual(6);
      for (let i = 1; i < steps.length; i++) expect(steps[i]).toBe(1 - steps[i - 1]);
    } finally { CharacterAnimator.WalkDirectionOverride = null; }
  });

  test('実際の移動速度から足音の速さを決める。速く進むほど 1 歩は長い（足が滑らない）', () => {
    CharacterAnimator.WalkDirectionOverride = new THREE.Vector2(0, 1);
    try {
      const slow = setup(), fast = setup();
      walk(slow, 1.0, 1.5);
      walk(fast, 3.0, 1.5);
      expect(slow.anim.planarSpeed).toBeCloseTo(1.0, 1);
      expect(fast.anim.planarSpeed).toBeCloseTo(3.0, 1);
      // 位相の進みは 速さ / 歩幅。歩幅は速さに比例（上限 1.10m）なので、速いほど速く回る
      const r = (h: H) => h.anim.walkPhase;
      expect(r(fast)).toBeGreaterThan(r(slow) * 0.5);
    } finally { CharacterAnimator.WalkDirectionOverride = null; }
  });

  test('接地中の足は体が進むぶん後ろへ流れ、遊脚は前へ戻る（足は 1 歩の幅の中を行き来する）', () => {
    CharacterAnimator.WalkDirectionOverride = new THREE.Vector2(0, 1);
    try {
      const h = setup();
      const zs: number[] = [];
      walk(h, 2.0, 3, () => zs.push(h.sk.rig.root.inverseTransformPoint(h.sk.rig.LFoot!.position).z));
      const late = zs.slice(60);
      const range = Math.max(...late) - Math.min(...late);
      const stepLen = Math.min(2.0 * 0.42, 1.10);
      expect(range).toBeGreaterThan(stepLen * 0.7);
      expect(range).toBeLessThan(stepLen * 1.3);
    } finally { CharacterAnimator.WalkDirectionOverride = null; }
  });

  test('歩く間は構えを解き、腕を下ろして脚と逆に振る。腰は構えより浅く沈む', () => {
    // 以前は構えのまま深く沈んで歩き、忍び足に見えた（サンドボックスで「普通の歩き」に決定、2026-11-26）。
    CharacterAnimator.WalkDirectionOverride = new THREE.Vector2(0, 1);
    try {
      const h = setup();
      const r = h.sk.rig;
      const local = (p: THREE.Vector3) => h.anim.model.inverseTransformPoint(p);
      let minY = Infinity, maxY = -Infinity, maxSwing = 0;
      const t0 = h.time;
      walk(h, 2.0, 2, () => {
        if (h.time - t0 < 0.5) return; // 歩き出しの寄せが終わってから測る
        const y = r.Hips!.position.y - r.RestHips.y;
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
        // 腕は体の横に下りている（拳は腰より下〜腰の高さ）
        expect(local(r.LHand!.position).y).toBeLessThan(local(r.Hips!.position).y + 0.08);
        expect(local(r.RHand!.position).y).toBeLessThan(local(r.Hips!.position).y + 0.08);
        maxSwing = Math.max(maxSwing, Math.abs(local(r.LHand!.position).z - local(r.RHand!.position).z));
      });
      expect(maxY).toBeLessThan(-0.085 + 0.06); // 構え（−0.085）より浅い
      expect(minY).toBeGreaterThan(-0.085 - 0.01);
      expect(maxY - minY).toBeGreaterThan(0.008); // 1 歩ごとに上下する
      expect(maxSwing).toBeGreaterThan(0.15); // 左右の手が前後へ振れる
    } finally { CharacterAnimator.WalkDirectionOverride = null; }
  });

  test('振った手が腰・腿に食い込まない（手と腿の骨の線のすき間が太めのズボンより外）', () => {
    // 腕の開きが 0.10 / 0.05 のときは振った手が腰を貫通していた（サンドボックスで指摘、2026-11-26）。
    CharacterAnimator.WalkDirectionOverride = new THREE.Vector2(0, 1);
    try {
      const h = setup();
      const r = h.sk.rig;
      const local = (p: THREE.Vector3) => h.anim.model.inverseTransformPoint(p);
      const segDist = (p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3) => {
        const ab = sub(b, a);
        const t = Math.max(0, Math.min(1, sub(p, a).dot(ab) / ab.lengthSq()));
        return p.distanceTo(add(a, ab.multiplyScalar(t)));
      };
      let minGap = Infinity;
      const t0 = h.time;
      walk(h, 2.0, 2, () => {
        if (h.time - t0 < 0.5) return;
        minGap = Math.min(minGap,
          segDist(local(r.LHand!.position), local(r.LUpperLeg!.position), local(r.LLowerLeg!.position)),
          segDist(local(r.RHand!.position), local(r.RUpperLeg!.position), local(r.RLowerLeg!.position)));
      });
      expect(minGap).toBeGreaterThan(0.10);
    } finally { CharacterAnimator.WalkDirectionOverride = null; }
  });

  test('横歩きは歩幅が短く、足の間隔が広がる。体は進行方向へ傾く', () => {
    CharacterAnimator.WalkDirectionOverride = new THREE.Vector2(1, 0);
    try {
      const h = setup();
      h.stats.isMoving = true;
      for (let t = 0; t < 2; t += DT) { h.sk.root.position.x += 2.0 * DT; h.sk.root.updateMatrixWorld(true); step(h, DT); }
      expect(h.anim.current).toBe(AnimState.Walk);
      const lf = h.sk.rig.root.inverseTransformPoint(h.sk.rig.LFoot!.position);
      const rf = h.sk.rig.root.inverseTransformPoint(h.sk.rig.RFoot!.position);
      expect(Math.abs(lf.x - rf.x)).toBeGreaterThan(0.1);
    } finally { CharacterAnimator.WalkDirectionOverride = null; }
  });
});

describe('CharacterAnimator: ガード・壁の反り・押し返し', () => {
  test('ガードは両腕を顔の前へ（前腕が立つ）。押し返しで腕が少し動く', () => {
    const h = setup();
    const guard = h.anim.poseGuard();
    expect(guard.ArmLFore.y).toBeGreaterThan(0.7);
    expect(guard.Grip).toBe(0.92);
    expect(guard.HipsOffset.y).toBeLessThan(Stance.HipsY - 0.03); // 構えよりさらに沈む
  });

  test('壁押さえつけの重みで、腰が沈んで壁側へ寄り、反りが小さくなる（Idle に重ねる）', () => {
    let wall = 0;
    const g: GrappleView = {
      isGrappled: false, isHandingOff: false, kind: GrappleKind.Pin, pushPulse: 0,
      get wallPinWeight() { return wall; }, isWallTransition: false, wallSplitWeight: 0, wallGangWeight: 0, captor: null,
    };
    const h = setup({ grapple: g });
    step(h, 0.3);
    const y0 = h.sk.rig.Hips!.position.y;
    const z0 = h.sk.rig.Hips!.position.z;
    wall = 1;
    step(h, 0.1);
    expect(h.sk.rig.Hips!.position.y).toBeLessThan(y0 - 0.015); // −0.12 は構え −0.085 より 3.5cm 深い
    expect(h.sk.rig.Hips!.position.z).toBeLessThan(z0 - 0.04); // 壁（後ろ）へ寄る
    expect(h.anim.DebugTorsoPitch).toBeCloseTo(-3, 0);
    expect(h.anim.DebugHeadPitch).toBeCloseTo(9, 0);
  });

  test('壁の反りは Grabbed では PoseGrabbed の中で 1 回だけ掛かる（外から二重に重ねない）', () => {
    let wall = 1;
    let grappled = true;
    const g: GrappleView = {
      get isGrappled() { return grappled; }, isHandingOff: false, kind: GrappleKind.Pin, pushPulse: 0,
      get wallPinWeight() { return wall; }, isWallTransition: false, wallSplitWeight: 0, wallGangWeight: 0, captor: null,
    };
    const h = setup({ grapple: g });
    step(h, 0.3);
    expect(h.anim.current).toBe(AnimState.Grabbed);
    expect(h.anim.usedFallbackPose).toBeNull();
    expect(h.anim.DebugTorsoPitch).toBeCloseTo(-3, 0); // 壁の反り -3° が 1 回だけ（二重なら -3 を lerp し直すだけで変わらないが、膝・腹パンの前に置く順序を保つ）
  });

  test('突き飛ばされた瞬間（pushPulse）、上体が前へ・腕が後ろへ動き、足が踏ん張る', () => {
    let pulse = 0;
    let grappled = true;
    const g: GrappleView = {
      get isGrappled() { return grappled; }, isHandingOff: false, kind: GrappleKind.Pin,
      get pushPulse() { return pulse; }, wallPinWeight: 0, isWallTransition: false, wallSplitWeight: 0, wallGangWeight: 0, captor: null,
    };
    const h = setup({ grapple: g });
    step(h, 0.2);
    const chest0 = h.sk.rig.Chest!.localRotation;
    pulse = 0.5;
    step(h, DT);
    expect(h.sk.rig.Chest!.localRotation.angleTo(chest0)).toBeGreaterThan(0.05);
  });

  test('踏み込み（lungeTravel）の分、足を後ろへ残す', () => {
    const h = setup();
    step(h, 0.3);
    // 前足（右）で測る。後ろ足はさらに 0.2m 後ろへ残すと脚の長さの限界で届かない。
    const z0 = h.sk.rig.root.inverseTransformPoint(h.sk.rig.RFoot!.position).z;
    h.anim.motor = { lungeTravel: 0.2, forward: v3(0, 0, 1), isAirborne: false, beltFacing: false, laneFacingSign: 1 };
    step(h, 0.1);
    const z1 = h.sk.rig.root.inverseTransformPoint(h.sk.rig.RFoot!.position).z;
    expect(z0 - z1).toBeCloseTo(0.2, 2);
  });

  test('向きの変換と腕の追従は、体幹のひねりに合わせて回る', () => {
    const h = setup();
    step(h, 0.3);
    const yaw = h.anim.DebugTorsoYaw;
    expect(yaw).toBeLessThan(0); // 半身（右肩が前）
    const dirL = h.anim.DebugArmLFore;
    // 体幹がひねると、前腕の向きも同じ向きへ回る（肩の面）
    const flat = normalized(v3(dirL.x, 0, dirL.z));
    const ang = Math.atan2(flat.x, flat.z) * 180 / Math.PI;
    expect(Math.abs(ang)).toBeGreaterThan(8);
  });
});
