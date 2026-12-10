// 怯み（PoseStagger）・倒れ（PoseDown）・起き上がり（PoseGetUp）の移植のテスト。
// 実モデルの骨格で、Unity 空間の数値として確かめる。期待値は CharacterAnimator.PoseStagger.cs / PoseDown.cs の式から出した。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { AttackLibrary, CombatConstants as C, CombatState } from '../../src/core';
import { LaunchOptions } from '../../src/game/launchOptions';
import { PlayerStats, PunchZone } from '../../src/game/playerStats';
import { AnimState, CharacterAnimator } from '../../src/rig/characterAnimator';
import { Stance } from '../../src/rig/poseValues';
import { distance, v3 } from '../../src/unity/math';
import { UTransform } from '../../src/unity/transform';
import { buildSkeleton } from './skeleton';

const DT = 1 / 60;

function setup(camera?: () => THREE.Vector3 | null) {
  const sk = buildSkeleton();
  const stats = new PlayerStats(new LaunchOptions([]));
  const anim = new CharacterAnimator({ rig: sk.rig, model: UTransform.of(sk.root), stats, cameraPosition: camera });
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

const front = { position: { x: 0, y: 0, z: 1 } };
const hit = (h: H, zone: PunchZone | null, attack = AttackLibrary.light(), from = front) => {
  h.stats.lastHitZone = zone;
  h.anim.PreviewHitZone = zone;
  h.stats.receiveHit(new CombatState(), attack, from);
};
const knockDown = (h: H, from = front) => {
  for (let i = 0; i < 9; i++) h.stats.receiveHit(new CombatState(), AttackLibrary.light(), from);
};
const hipsDrop = (h: H) => h.sk.rig.RestHips.y - h.sk.rig.Hips!.position.y;

describe('PoseStagger: 怯み', () => {
  test('当たった瞬間に構えから崩れ、時間とともに構えへ戻る（減衰）', () => {
    const h = setup();
    step(h, 0.3);
    const idleHips = h.sk.rig.Hips!.position.clone();
    hit(h, PunchZone.Body);
    step(h, 0.07);
    expect(h.anim.current).toBe(AnimState.Stagger);
    expect(h.anim.DebugTorsoPitch).toBeGreaterThan(Stance.TorsoPitch + 10); // 腹を殴られて上体が前へ折れる
    expect(distance(h.sk.rig.Hips!.position, idleHips)).toBeGreaterThan(0.02);
    step(h, 0.6);
    expect(h.anim.current).toBe(AnimState.Idle);
  });

  test('腹を殴られたら上体が前へ折れ、顔を殴られたら頭が弾かれて上体は反り気味（殴られた場所で崩れ方が変わる）', () => {
    const body = setup(), face = setup();
    for (const [h, zone] of [[body, PunchZone.Body], [face, PunchZone.Face]] as const) {
      step(h, 0.2);
      hit(h, zone);
      step(h, 0.06);
    }
    expect(body.anim.DebugTorsoPitch).toBeGreaterThan(Stance.TorsoPitch + 8);
    expect(face.anim.DebugTorsoPitch).toBeLessThan(body.anim.DebugTorsoPitch);
    expect(body.anim.DebugHeadPitch).toBeLessThan(face.anim.DebugHeadPitch + 40); // どちらも有限の値
  });

  test('顔を殴られると、頭がカメラ側（Unity の +X）へ振れ、腰は腹ヒットほど引かない', () => {
    const camera = () => v3(2, 1.5, 0);
    const h = setup(camera);
    step(h, 0.2);
    hit(h, PunchZone.Face);
    step(h, 0.08);
    expect(h.anim.DebugHeadYaw).toBeGreaterThan(Stance.HeadYaw + 25);
    const bodyH = setup();
    step(bodyH, 0.2);
    hit(bodyH, PunchZone.Body);
    step(bodyH, 0.08);
    expect(hipsDrop(h)).toBeLessThan(hipsDrop(bodyH));
  });

  test('怯みで接地した足が 1 コマで滑らない（上体は速く崩れても足は引きずる）', () => {
    const h = setup();
    step(h, 0.3);
    const foot = h.sk.rig.LFoot!;
    let prev = foot.position.clone();
    hit(h, PunchZone.Body);
    let maxSlip = 0;
    for (let i = 0; i < 30; i++) {
      step(h, DT);
      const p = foot.position;
      maxSlip = Math.max(maxSlip, Math.hypot(p.x - prev.x, p.z - prev.z));
      prev = p.clone();
    }
    // 上体と同じ速さで足を動かすと、接地した足が 1 コマ 9.9cm 滑ってワープしたように見えた（実 VRM 実測）。
    expect(maxSlip).toBeLessThan(0.05);
  });

  test('重い一撃ほど長く、ゆっくり揺れる（減衰が小さい）。軽い一撃は早く戻る', () => {
    const light = setup(), heavy = setup();
    step(light, 0.2); step(heavy, 0.2);
    hit(light, PunchZone.Body, AttackLibrary.light());
    hit(heavy, PunchZone.Body, AttackLibrary.heavy());
    step(light, 0.25); step(heavy, 0.25);
    expect(light.anim.current).toBe(AnimState.Idle); // 軽: 0.2 秒
    expect(heavy.anim.current).toBe(AnimState.Stagger); // 重: 0.4 秒
    expect(heavy.anim.stateDuration).toBeCloseTo(C.StunMedium, 6);
  });

  test('背後から殴られると前へ折れる（押された方向へ崩れる）', () => {
    const h = setup();
    step(h, 0.2);
    hit(h, PunchZone.Face, AttackLibrary.light(), { position: { x: 0, y: 0, z: -1 } });
    step(h, 0.06);
    // 背後: bend 22 × 0.80 × kv（0.06 秒で約 0.5）= 約 +8 度。正面の顔ヒットは後ろへ反る（負）
    expect(h.anim.DebugTorsoPitch).toBeGreaterThan(Stance.TorsoPitch + 5);
  });

  test('横から殴られると、その側へ体がねじれる（左右で逆向き）', () => {
    const l = setup(), r = setup();
    step(l, 0.2); step(r, 0.2);
    hit(l, PunchZone.Body, AttackLibrary.light(), { position: { x: -1, y: 0, z: 0 } });
    hit(r, PunchZone.Body, AttackLibrary.light(), { position: { x: 1, y: 0, z: 0 } });
    step(l, 0.06); step(r, 0.06);
    // 体（root）は殴ってきた相手のほうを向き直るので、ねじれの符号が左右で変わる
    expect(Math.sign(l.anim.DebugTorsoYaw - Stance.TorsoYaw)).not.toBe(Math.sign(r.anim.DebugTorsoYaw - Stance.TorsoYaw));
  });
});

describe('PoseDown: 倒れる', () => {
  test('仰向けに倒れる: 0.95 秒で倒れきり、頭が後ろ（−Z）へ・腰が床近くまで落ちる', () => {
    const h = setup();
    step(h, 0.2);
    knockDown(h);
    step(h, 0.02);
    expect(h.anim.current).toBe(AnimState.Down);
    step(h, 1.2);
    const r = h.sk.rig;
    expect(r.Head!.position.z).toBeLessThan(r.Hips!.position.z - 0.3); // 頭が後ろ
    expect(Math.abs(r.Head!.position.y - r.Hips!.position.y)).toBeLessThan(0.25); // 体が水平
    expect(r.Hips!.position.y).toBeLessThan(0.3); // 腰が床近く
  });

  test('前へ崩れる（背後から）: うつ伏せで、頭が前（+Z）へ・顔は横へ逃がす', () => {
    const h = setup();
    step(h, 0.2);
    for (let i = 0; i < 9; i++) h.stats.receiveHit(new CombatState(), AttackLibrary.light(), { position: { x: 0, y: 0, z: -1 } });
    step(h, 0.02);
    expect(h.stats.downIsForward).toBe(true);
    step(h, 1.2);
    const r = h.sk.rig;
    expect(r.Head!.position.z).toBeGreaterThan(r.Hips!.position.z + 0.2); // 頭が前
    expect(r.Hips!.position.y).toBeLessThan(0.3);
    expect(h.anim.DebugHeadYaw).toBeGreaterThan(40); // 顔を横へ（HeadYaw 52 度）
  });

  test('倒れる途中に足で踏ん張らない（足首が浮いて蹴り返す形を作らない）', () => {
    const h = setup();
    step(h, 0.2);
    const restFootY = h.sk.rig.RFoot!.position.y;
    knockDown(h);
    let maxLift = 0;
    for (let i = 0; i < 40; i++) { step(h, DT); maxLift = Math.max(maxLift, h.sk.rig.RFoot!.position.y - restFootY); }
    // 足首を浮かせて床を蹴ると「踏ん張り」に見える。支えを失った体は足から力が抜ける。
    expect(maxLift).toBeLessThan(0.02);
  });

  test('倒れきったあとも浅い息をしている（止め絵にならない）', () => {
    const h = setup();
    knockDown(h);
    step(h, 1.3);
    const ys: number[] = [];
    for (let i = 0; i < 90; i++) { step(h, DT); ys.push(h.sk.rig.Hips!.position.y); }
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(0.004);
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(0.05);
  });

  test('死んだら息をしない（倒れたままの体が上下し続けない）', () => {
    const h = setup();
    knockDown(h);
    step(h, 1.3);
    // 生きているあいだは浅い息で腰が動いている
    const alive: number[] = [];
    for (let i = 0; i < 90; i++) { step(h, DT); alive.push(h.sk.rig.Hips!.position.y); }
    expect(Math.max(...alive) - Math.min(...alive)).toBeGreaterThan(0.004);

    h.stats.state.applyHpDamage(10000);
    expect(h.stats.isDead).toBe(true);
    step(h, 0.6); // 脱力して呼吸が止まるまで
    const dead: number[] = [];
    for (let i = 0; i < 90; i++) { step(h, DT); dead.push(h.sk.rig.Hips!.position.y); }
    expect(Math.max(...dead) - Math.min(...dead)).toBeLessThan(0.0005);
  });

  test('死んで数秒たつと、立てた膝が外へ滑り落ちて脚が伸びる（二次モーション）', () => {
    const h = setup();
    knockDown(h);
    step(h, 1.6);
    const r = h.sk.rig;
    const kneeAlive = r.LLowerLeg!.position.y;
    const reachAlive = distance(r.Hips!.position, r.LFoot!.position);

    h.stats.state.applyHpDamage(10000);
    step(h, 0.9); // 呼吸が止まるまで。この時点では膝を立てたまま
    const kneeEarly = r.LLowerLeg!.position.y;
    expect(kneeEarly).toBeGreaterThan(kneeAlive - 0.02);

    let last = kneeEarly;
    let maxFrameStep = 0;
    for (let i = 0; i < 180; i++) {
      step(h, DT);
      maxFrameStep = Math.max(maxFrameStep, Math.abs(r.LLowerLeg!.position.y - last));
      last = r.LLowerLeg!.position.y;
    }
    const kneeLate = r.LLowerLeg!.position.y;

    // 膝が落ちて、腰から足首までの距離が伸びる（脚が伸びる）
    expect(kneeLate).toBeLessThan(kneeEarly - 0.05);
    expect(distance(r.Hips!.position, r.LFoot!.position)).toBeGreaterThan(reachAlive + 0.04);
    // 右脚（もともと伸びている）と同じ高さまで寝る
    expect(Math.abs(kneeLate - r.RLowerLeg!.position.y)).toBeLessThan(0.03);
    // 足首は床に残る（膝だけが滑り落ちる）
    expect(r.LFoot!.position.y).toBeGreaterThan(0);
    expect(r.LFoot!.position.y).toBeLessThan(0.2);
    // 1 コマで飛ばない（滑らかに落ちる）
    expect(maxFrameStep).toBeLessThan(0.012);
  });

  test('腰は床の下へ潜らない（クランプ 0.11m）', () => {
    const h = setup();
    knockDown(h);
    let minY = 99;
    for (let i = 0; i < 150; i++) { step(h, DT); minY = Math.min(minY, h.sk.rig.Hips!.position.y); }
    expect(minY).toBeGreaterThan(0.08);
  });

  test('うつ伏せで倒れきると、左右の足首が同じ高さで床に着く（左脚だけ浮かない）', () => {
    const h = setup();
    step(h, 0.2);
    for (let i = 0; i < 9; i++) h.stats.receiveHit(new CombatState(), AttackLibrary.light(), { position: { x: 0, y: 0, z: -1 } });
    step(h, 1.4);
    const r = h.sk.rig;
    // 左脚だけ下向きポールのままだと、膝が床を割るのを避ける膝保護が足首を 4.6cm 吊り上げていた。
    expect(Math.abs(r.LFoot!.position.y - r.RFoot!.position.y)).toBeLessThan(0.02);
  });

  test('仰向けで倒れきったあと、指先が床の下へ潜らない（手首だけでなく指先まで見る）', () => {
    const h = setup();
    knockDown(h);
    step(h, 1.4);
    const r = h.sk.rig;
    let minTip = 99;
    for (let i = 0; i < 120; i++) {
      step(h, DT);
      for (const left of [true, false]) {
        const tip = r.lowestFingerBone(left);
        if (tip) minTip = Math.min(minTip, tip.position.y);
      }
    }
    // 手首だけを 2.5cm 上に保つと、仰向けで小指の先が床下 5.7cm まで潜っていた。
    expect(minTip).toBeGreaterThan(-0.01);
  });

  test('うつ伏せで倒れきると、左右の膝が同じ高さで床に近い（脚を伸ばす長さは実測の脚長から出す）', () => {
    const h = setup();
    step(h, 0.2);
    for (let i = 0; i < 9; i++) h.stats.receiveHit(new CombatState(), AttackLibrary.light(), { position: { x: 0, y: 0, z: -1 } });
    step(h, 1.4);
    const r = h.sk.rig;
    const kl = r.LLowerLeg!.position.y;
    const kr = r.RLowerLeg!.position.y;
    // 実モデルでは脚長を 0.84 決め打ちにすると右脚だけ届かず、膝が 1.2cm 浮いていた（このテスト骨格はたまたま 0.84 に近い）。
    expect(Math.abs(kl - kr)).toBeLessThan(0.02);
    expect(kl).toBeLessThan(0.12);
  });

  test('指が真下を向いていても、手首を返して指先を床の上へ戻す（回す軸が決まらないときの逃げ道）', () => {
    const h = setup();
    knockDown(h);
    step(h, 1.4);
    const hand = h.sk.rig.LHand!;
    const tip = h.sk.rig.lowestFingerBone(true)!;
    // いちばん低い指が手首の真下を向くまで手首を回す（吹き飛ばされて着地した瞬間と同じ向き）。
    // 1 回だけだと別の指がもっと低くなり、その指は斜めを向いていて補正できてしまう。
    for (let i = 0; i < 4; i++) {
      const low = h.sk.rig.lowestFingerBone(true)!;
      const lever = low.position.clone().sub(hand.position).normalize();
      const q = new THREE.Quaternion().setFromUnitVectors(lever, new THREE.Vector3(0, -1, 0));
      hand.rotation = q.multiply(hand.rotation);
    }
    expect(h.sk.rig.lowestFingerBone(true)!.position.y).toBeLessThan(0.01);

    // 回す軸 cross(lever, up) が 0 になるので、そのままでは補正できず −5.3mm 潜っていた。
    (h.anim as unknown as { keepHandAboveFloor(left: boolean): void }).keepHandAboveFloor(true);
    expect(h.sk.rig.lowestFingerBone(true)!.position.y).toBeGreaterThan(0);
  });

  test('その場で崩れる倒れは、着地の瞬間も手が 1 コマで跳ばない（投げ出しの持ち越しは吹き飛ばしだけ）', () => {
    const h = setup();
    step(h, 0.3);
    knockDown(h);
    let prev = h.sk.rig.LHand!.position.clone();
    let maxJump = 0;
    let maxAt = -1;
    for (let i = 0; i < 150; i++) {
      step(h, DT);
      const d = h.sk.rig.LHand!.position.distanceTo(prev);
      // 着地（f47 前後）以降だけを見る。落ちていく途中の手は速いのが正しい。
      if (i >= 46 && d > maxJump) { maxJump = d; maxAt = i; }
      prev = h.sk.rig.LHand!.position.clone();
    }
    // 以前は着地（stateTime 0.80s）の 1 コマで腕が投げ出し位置へ飛び、手が 11.3cm 動いていた。
    expect(maxJump).toBeLessThan(0.05);
    expect(maxAt).toBeGreaterThan(0);
  });

  test('倒れきった瞬間に呼吸が唐突に入らず、腰が 1 コマで跳ねない', () => {
    const h = setup();
    knockDown(h);
    let prev = h.sk.rig.Hips!.position.clone();
    let maxJump = 0;
    for (let i = 0; i < 150; i++) {
      step(h, DT);
      // 着地（f48 前後）とその跳ね返りが終わってからを見る
      if (i >= 52) maxJump = Math.max(maxJump, h.sk.rig.Hips!.position.distanceTo(prev));
      prev = h.sk.rig.Hips!.position.clone();
    }
    // 呼吸は rise 0.97（stateTime 0.92s）から始まる。以前はその 1 コマで腰が 1.1cm 跳ねていた。
    expect(maxJump).toBeLessThan(0.006);
  });

  test('倒れきる直前も足首は床へ潜らない（体がまだ数度傾いているあいだ、脚を伸ばしても床に残る）', () => {
    const h = setup();
    knockDown(h);
    const floor = h.sk.rig.RestFootL.y;
    let minL = 99, minR = 99;
    for (let i = 0; i < 150; i++) {
      step(h, DT);
      minL = Math.min(minL, h.sk.rig.LFoot!.position.y);
      minR = Math.min(minR, h.sk.rig.RFoot!.position.y);
    }
    // 以前は着地の 4 コマで 0.026（床の 10cm 下）まで沈み、そのあと 10cm 跳ね戻っていた。
    // 棒のように倒れる形にして、実測の沈みは 20.2mm（靴底の厚みぶん）。
    expect(minL).toBeGreaterThan(floor - 0.025);
    expect(minR).toBeGreaterThan(floor - 0.025);
    // 生きているあいだは片膝を立てたまま（床クランプで膝の上げ下げまで消していない）
    expect(h.sk.rig.LLowerLeg!.position.y).toBeGreaterThan(h.sk.rig.RLowerLeg!.position.y + 0.05);
  });

  test('吹き飛ばされて倒れるときは、空中のあいだ体を倒しきらず、着地してから水平になる', () => {
    const h = setup();
    h.anim.motor = { lungeTravel: 0, forward: v3(0, 0, 1), isAirborne: true, beltFacing: false, laneFacingSign: 1 };
    step(h, 0.2);
    knockDown(h);
    step(h, 0.3);
    const airHeadZ = h.sk.rig.Head!.position.z - h.sk.rig.Hips!.position.z;
    h.anim.motor = { lungeTravel: 0, forward: v3(0, 0, 1), isAirborne: false, beltFacing: false, laneFacingSign: 1 };
    step(h, 0.6);
    const landedHeadZ = h.sk.rig.Head!.position.z - h.sk.rig.Hips!.position.z;
    // 空中は傾きを抑える（頭が腰の真上寄り）。着地後は水平（頭が後ろへ）
    expect(landedHeadZ).toBeLessThan(airHeadZ - 0.08);
  });

  test('着地の衝撃: 腰が跳ね、頭が遅れて揺れる（着地から 0.3 秒で収まる）', () => {
    const h = setup();
    knockDown(h);
    step(h, 0.5); // 0.50 × 0.95 = 0.475 秒で着地
    const ys: number[] = [];
    for (let i = 0; i < 30; i++) { step(h, DT); ys.push(h.sk.rig.Hips!.position.y); }
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(0.01);
  });

  test('倒れる途中に腕を前へ突っ張らない（自分で下ろす画にしない）', () => {
    const h = setup();
    step(h, 0.2);
    knockDown(h);
    step(h, 0.18);
    const r = h.sk.rig;
    const hips = r.Hips!.position;
    // 手を前へ出して支えると「よっこらせ」と腰を下ろす動きに見えた（実機 2026-12-09）。
    expect(r.LHand!.position.z).toBeLessThan(hips.z + 0.20);
    expect(r.RHand!.position.z).toBeLessThan(hips.z + 0.20);

    // 着地すると腕は床の横へ落ち、掌を下に向ける。
    step(h, 1.2);
    expect(r.LHand!.position.y).toBeLessThan(0.09);
    expect(r.RHand!.position.y).toBeLessThan(0.09);
    expect(distance(r.LHand!.position, r.RHand!.position)).toBeGreaterThan(0.60);
  });

  test('倒れ始めから体が傾く（腰だけ沈めて座り込まない）', () => {
    const h = setup();
    step(h, 0.2);
    knockDown(h);
    step(h, 0.15);
    // 0.15 秒で上体がもう後ろへ傾いている。腰だけ先に落ちると、しゃがんでから倒れる「よっこらせ」になる。
    expect(h.sk.rig.Head!.position.z).toBeLessThan(h.sk.rig.Hips!.position.z - 0.05);
    step(h, 0.2);
    // 0.35 秒: 傾きがさらに進み、腰も床へ近づいている。
    expect(h.sk.rig.Head!.position.z).toBeLessThan(h.sk.rig.Hips!.position.z - 0.20);
    // 腰は倒れの回転にのって低い位置まで来ている（0.35 秒で約 -24cm）。
    expect(h.sk.rig.Hips!.position.y).toBeLessThan(0.68);
  });

  test('仰向けで倒れきると、腕は肘を曲げて脇腹の横に落ち、掌が床を向く', () => {
    // 真横へ伸ばすと T ポーズに見えるため、肘を曲げて手を脇腹の横へ落とす（2026-11-30）。
    const h = setup();
    step(h, 0.2);
    knockDown(h);
    step(h, 1.6);
    expect(h.anim.current).toBe(AnimState.Down);
    const r = h.sk.rig;
    const lh = r.LHand!.position, rh = r.RHand!.position;
    // 脇に密着させず、かつ T ポーズのように横一直線にしない。
    expect(distance(lh, rh)).toBeGreaterThan(0.60);
    expect(distance(lh, rh)).toBeLessThan(0.95);
    // 手は床に着いている（潜らず、浮かない）。床は y = 0。
    for (const hand of [lh, rh]) {
      expect(hand.y).toBeGreaterThan(-0.01);
      expect(hand.y).toBeLessThan(0.09);
    }
    // 掌が床を向く（palmNormalWorld は掌の側を指す。ひねり 0 のときは +0.73 で空を向いていた）
    expect(r.palmNormalWorld(true).y).toBeLessThan(-0.3);
    expect(r.palmNormalWorld(false).y).toBeLessThan(-0.3);
  });

  test('被弾直後は上体より先に首が跳ね、倒れきる前に収まる', () => {
    const h = setup();
    knockDown(h);
    step(h, 0.083);
    expect(h.anim.current).toBe(AnimState.Down);
    expect(h.anim.DebugHeadPitch).toBeGreaterThan(15);
    expect(h.anim.DebugTorsoPitch).toBeLessThan(8);
    step(h, 0.317);
    expect(h.anim.DebugHeadPitch).toBeLessThan(15);
  });
});

describe('PoseGetUp: 起き上がり', () => {
  test('仰向けから: 上体を起こして立つ。終わりは構えの値へ着地する（切り替わりで跳ねない）', () => {
    const h = setup();
    knockDown(h);
    step(h, C.DownDuration + 0.2);
    h.stats.requestGetUp();
    step(h, 2 * DT);
    expect(h.anim.current).toBe(AnimState.GetUp);

    // 起き上がり中の最後の姿勢と、その直後の Idle の姿勢がほぼ同じ
    let last = h.sk.rig.Head!.position.clone();
    let guard = 0;
    while (h.anim.current === AnimState.GetUp && guard++ < 200) { step(h, DT); last = h.sk.rig.Head!.position.clone(); }
    expect(h.anim.current).toBe(AnimState.Idle);
    step(h, DT);
    expect(distance(h.sk.rig.Head!.position, last)).toBeLessThan(0.06);
  });

  test('起き上がりの途中で、頭の高さが単調に近く上がる（寝た姿勢 → 立ち）', () => {
    const h = setup();
    knockDown(h);
    step(h, C.DownDuration + 0.2);
    h.stats.requestGetUp();
    step(h, 3 * DT);
    const y0 = h.sk.rig.Head!.position.y;
    step(h, 0.5);
    const yMid = h.sk.rig.Head!.position.y;
    step(h, 0.5);
    const y1 = h.sk.rig.Head!.position.y;
    expect(yMid).toBeGreaterThan(y0 + 0.2);
    expect(y1).toBeGreaterThan(yMid);
    expect(y1).toBeGreaterThan(1.0); // 立っている高さ
  });

  test('うつ伏せから: 両手をついて押し上げ → 片膝 → 立つ', () => {
    const h = setup();
    for (let i = 0; i < 9; i++) h.stats.receiveHit(new CombatState(), AttackLibrary.light(), { position: { x: 0, y: 0, z: -1 } });
    step(h, C.DownDuration + 0.2);
    h.stats.requestGetUp();
    step(h, 3 * DT);
    expect(h.anim.current).toBe(AnimState.GetUp);
    step(h, 0.3);
    const yPress = h.sk.rig.Head!.position.y;
    step(h, 0.6);
    expect(h.sk.rig.Head!.position.y).toBeGreaterThan(yPress);
    expect(h.sk.rig.Head!.position.y).toBeGreaterThan(1.0);
  });

  test('うつ伏せから起き上がる間、膝・脛・足首・つま先が床下へ潜らない（急な腰の上昇にも追従する）', () => {
    const h = setup();
    step(h, 0.2);
    for (let i = 0; i < 9; i++) h.stats.receiveHit(new CombatState(), AttackLibrary.light(), { position: { x: 0, y: 0, z: -1 } });
    step(h, C.DownDuration + 0.2);
    h.stats.requestGetUp();
    const r = h.sk.rig;
    const parts = (): [string, UTransform | null][] => [
      ['kneeL', r.LLowerLeg], ['kneeR', r.RLowerLeg],
      ['footL', r.LFoot], ['footR', r.RFoot],
      ['toeL', r.LToe], ['toeR', r.RToe],
    ];
    let minY = 99, minName = '';
    let guard = 0;
    while (h.anim.current !== AnimState.Idle && guard++ < 240) {
      step(h, DT);
      for (const [name, t] of parts()) {
        if (t && t.position.y < minY) { minY = t.position.y; minName = name; }
      }
    }
    // 押し上げで腰が急に上がる 2 フレームだけ、右膝が −2.3cm まで潜っていた（実測）。
    expect(h.anim.current).toBe(AnimState.Idle);
    expect(minY, `${minName} が床下 ${minY.toFixed(4)}m`).toBeGreaterThan(0);
  });

  test('poseGetUp の u を直接与えて曲線を確かめる: u = 1 は構えと一致', () => {
    const h = setup();
    step(h, 0.2);
    const p = h.anim.poseGetUp(1);
    expect(p.HipsOffset.y).toBeCloseTo(Stance.HipsY, 2);
    expect(p.TorsoPitch).toBeCloseTo(Stance.TorsoPitch, 1);
    expect(p.HeadYaw).toBeCloseTo(Stance.HeadYaw, 1);
    expect(p.Grip).toBeCloseTo(0.95, 2);
    expect(Math.abs(p.LayAngle)).toBeLessThan(1);
    const start = h.anim.poseGetUp(0);
    expect(start.LayAngle).toBeCloseTo(-92, 0); // 仰向けから始まる
  });

  test('倒れた腕・向きの定数（DownArm*）は仰向けの腕の向き', () => {
    const h = setup();
    expect(h.anim.DownArmLUpper.y).toBeLessThan(-0.5);
    expect(h.anim.DownArmRUpper.y).toBeLessThan(-0.5);
  });
});
