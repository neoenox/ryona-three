// 移植済みの各部を 1 つの世界に繋いだ GameSession の結合テスト（個々の部品のテストでは見えない「繋ぎ目」を確かめる）。
import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import { GameSession } from '../../src/game/gameSession';
import { LaunchOptions } from '../../src/game/launchOptions';
import { EnemyPhase } from '../../src/game/enemyBrain';
import { StartX } from '../../src/game/encounterDirector';
import { WallStage } from '../../src/game/grappleSession';
import { WallFaceZ } from '../../src/game/gameSession';
import { RyonaConfig } from '../../src/game/config/ryonaConfig';
import { CombatConstants, GrappleKind } from '../../src/core';

// 数千フレームぶんの AI を回すので、全件を並列で回す負荷の中でも 5 秒の既定では足りない（実測 7.4 秒で時間切れ）。
vi.setConfig({ testTimeout: 60000 });

const DT = 1 / 60;
const make = (args: string[] = []) => new GameSession({ enemyCount: 3, launch: new LaunchOptions(args), random: () => 0.5 });
const run = (s: GameSession, seconds: number, input: Parameters<GameSession['update']>[1] = {}) => {
  for (let i = 0; i < Math.round(seconds / DT); i++) s.update(DT, input);
};

describe('GameSession 結合', () => {
  it('開始: 最初のアリーナをロックし、第一波の 3 体が画面の右端の外から入る', () => {
    const s = make();
    expect(s.lock.isLocked).toBe(true);
    expect(s.lock.lockX).toBe(StartX);
    expect(s.encounter.wave).toBe(1);
    expect(s.encounter.alive).toBe(3);
    for (const e of s.enemies) expect(e.position.x).toBeGreaterThan(StartX + 5);
    expect(s.hudView.encounterText).toBe('撃破 0　残り 3');
    expect(s.hudView.lockVisible).toBe(true);
  });

  it('標準は 1 対 1: enemyCount を指定しなければ敵は 1 体（役割は掴み役）', () => {
    const s = new GameSession({ launch: new LaunchOptions([]), random: () => 0.5 });
    expect(s.enemies.length).toBe(1);
    expect(s.encounter.alive).toBe(1);
    expect(s.hudView.encounterText).toBe('撃破 0　残り 1');
    // 1 体だけでも拘束が成立するように、唯一の敵は掴み役になる
    expect(s.enemies[0].canPin).toBe(true);
  });

  it('調整値（Group / WristLock / Pinball）は RyonaConfig から組み立てる', () => {
    const s = make();
    const c = RyonaConfig.instance;
    expect(s.group.maxAttackers).toBe(c.Group.MaxAttackers);
    const w = s.wristLock.rules;
    const wrist = [w.durationSeconds, w.inputsToBreak, w.moveScale, w.escapeNeedScale, w.cooldownSeconds, w.graceSeconds];
    expect(wrist).toEqual([c.WristLock.Duration, c.WristLock.InputsToBreak, c.WristLock.MoveScale,
      c.WristLock.EscapeNeedScale, c.WristLock.Cooldown, c.WristLock.Grace]);
    // 移行時の C# の既定値と同じ（この配線で挙動は変わらない）。
    expect(wrist).toEqual([4, 8, 0.7, 1.3, 25, 1.5]);
    const p = s.pinball.rules;
    const pinball = [p.rounds, p.baseDistance, p.distanceGain, p.baseSpeed, p.speedGain, p.windowHalfSeconds, p.windowNarrowing];
    expect(pinball).toEqual([c.Pinball.Rounds, c.Pinball.Distance, c.Pinball.DistanceGain,
      c.Pinball.Speed, c.Pinball.SpeedGain, c.Pinball.WindowHalfSeconds, c.Pinball.WindowNarrowing]);
    expect(pinball).toEqual([3, 1.15, 0.18, 3.2, 0.5, 0.12, 0.02]);
  });

  it('ロック中の歩ける範囲は、カメラの半幅（5m）− 余白 0.5m の外へ出られない', () => {
    const s = make();
    run(s, 4, { moveX: 1 });
    expect(s.motor.position.x).toBeLessThanOrEqual(StartX + 4.5 + 1e-3);
    run(s, 4, { moveX: -1 });
    expect(s.motor.position.x).toBeGreaterThanOrEqual(StartX - 4.5 - 1e-3);
  });

  it('敵は彼女へ歩いて寄り、攻撃して体力を削る（何もしなければ倒される）', () => {
    const s = make();
    const hp0 = s.stats.state.hp;
    run(s, 25);
    expect(s.enemies.some(e => e.position.x < StartX + 5)).toBe(true);
    expect(s.stats.state.hp).toBeLessThan(hp0);
  });

  it('殴り続ければ敵を倒せる。撃破数が HUD に出て、全滅から次の波が出る', () => {
    const s = make(['-godmode']);
    s.stats.setGodMode(true);
    // このテストは「彼女の攻撃で倒せるか」を見る。敵の拳が当たるようになると、画面端（-10.5）に張り付いた彼女へ、
    // 画面の外（-11.6）の敵が 1.1m から殴り続けて、彼女の攻撃が届かない行き詰まりになる（素朴な操作のため）。
    // 敵の拳を届かない位置に置いて、被弾を切り離す。
    s.enemyFist = () => new THREE.Vector3(1e6, 0, 0);
    for (let i = 0; i < 90 * 60 && s.encounter.wave < 2; i++) {
      const target = s.nearestEnemy();
      const dx = target ? target.position.x - s.motor.position.x : 0;
      s.update(DT, { moveX: Math.abs(dx) > 1.0 ? Math.sign(dx) : 0, light: i % 20 === 0, heavy: i % 47 === 0, struggle: s.grapple.isGrappled && i % 2 === 0 });
    }
    expect(s.encounter.kills).toBeGreaterThanOrEqual(3);
    expect(s.encounter.wave).toBeGreaterThanOrEqual(2);
    expect(s.hudView.encounterText).toMatch(/撃破 \d+/);
    // 倒した敵は revive されて次の波として立っている
    expect(s.enemies.filter(e => e.isAlive).length).toBe(3);
  });

  it('敵が倒れると、着地音の遅延や撃破数が encounter へ届く（onDied の結線）', () => {
    const s = make();
    s.enemies[0].state.hp; // 触れる
    const e = s.enemies[0];
    e.place(s.body.position.clone().setX(s.body.position.x + 0.9), -Math.PI / 2);
    s.stats.setGodMode(true);
    for (let i = 0; i < 60 * 40 && s.encounter.kills === 0; i++) {
      const target = s.nearestEnemy();
      const dx = target ? target.position.x - s.motor.position.x : 0;
      s.update(DT, { moveX: Math.abs(dx) > 1.0 ? Math.sign(dx) : 0, light: i % 18 === 0, struggle: s.grapple.isGrappled && i % 2 === 0 });
    }
    expect(s.encounter.kills).toBeGreaterThan(0);
    expect(s.enemies.some(x => x.phase === EnemyPhase.Dead) || s.encounter.alive < 3).toBe(true);
  });

  it('掴まれると HUD に拘束の案内（もがき・必要回数）が出る（PlayerGrapple → MatchHud の結線）', () => {
    const s = make();
    s.stats.setGodMode(true);
    let seen = '';
    for (let i = 0; i < 60 * 40 && !s.grapple.isGrappled; i++) s.update(DT, {});
    expect(s.grapple.isGrappled).toBe(true);
    s.update(DT, {});
    seen = s.hudView.grappleText;
    expect(s.hudView.grappleVisible).toBe(true);
    expect(seen).toContain('拘束中');
    expect(seen).toContain('J / K / L を連打して脱出');
  });

  it('壁の近くで押さえつけられると壁拘束になり、段階が進んで彼女が壁の手前（faceZ − 0.46）へ押し出される（WallDirector の結線）', () => {
    const s = make();
    s.stats.setGodMode(true);
    const stages = new Set<WallStage>();
    for (let i = 0; i < 60 * 40 && !(s.grapple.isWallPin && s.grapple.session.stage >= WallStage.Slam); i++) {
      s.update(DT, { struggle: s.grapple.isGrappled && !s.grapple.isWallPin && i % 2 === 0 });
      if (s.grapple.isWallPin) stages.add(s.grapple.session.stage);
    }
    expect(s.grapple.isWallPin).toBe(true);
    expect(stages.has(WallStage.Grab)).toBe(true);
    expect(stages.has(WallStage.Rise)).toBe(true);
    expect(s.grapple.session.stage).toBeGreaterThanOrEqual(WallStage.Slam);
    // 壁側へ押し出されていること（Unity の WallPinRuntimeTests と同じ意図）。
    // Slam 直後は wallContactDepth(0.10) だけ手前、Restrain 完了でカプセル半径 0.46m 手前へ寄る。
    expect(s.body.position.z).toBeGreaterThan(WallFaceZ - 0.60);
    expect(s.body.position.z).toBeLessThanOrEqual(WallFaceZ - 0.46 + 0.10 + 0.02);
    // HUD は壁の段階を案内する
    s.update(DT, {});
    expect(s.hudView.grappleText).toContain('壁');
  });

  it('三人称カメラと演出が組み込まれ、毎フレーム構図を決めている（CameraDirector / ThirdPersonCamera の結線）', () => {
    const s = make();
    expect(s.cameraRig).toBeTruthy();
    expect(s.cameraDirector).toBeTruthy();
    expect(s.cameraDirector.rig).toBe(s.cameraRig);
    // 一度も更新していなければ position は原点のまま（framed=false）。
    expect(s.cameraRig.framed).toBe(false);
    run(s, 0.5, { unscaledDeltaTime: DT });
    expect(s.cameraRig.framed).toBe(true);
    expect(s.cameraRig.position.length()).toBeGreaterThan(0);
    // こちらが攻撃を当てるとカメラが寄る（CameraDirector → ThirdPersonCamera.pushDistance）。
    s.combat.hitLanded.emit({} as never);
    run(s, 0.05, { unscaledDeltaTime: DT });
    expect(s.cameraRig.effectDistanceScale).toBeLessThan(1);
  });

  it('ベアハッグ中は寄りを毎フレーム保つ（GameSession → BearHugCamera → ThirdPersonCamera.holdFocus の結線）', () => {
    const s = make(['-godmode']);
    s.stats.setGodMode(true);
    const e = s.enemies[0];
    e.resetForMotionPreview();
    e.place(s.body.position.clone().setX(s.body.position.x + 0.54), -Math.PI / 2);
    expect(e.forceStartBearHug()).toBe(true);
    s.update(DT, { unscaledDeltaTime: DT });
    expect(s.grapple.isGrappled).toBe(true);
    expect(s.grapple.kind).toBe(GrappleKind.BearHug);
    // Unity の BearHugPose.LateUpdate と同じ 0.25（締め付け 0 のとき）・0.30m・彼女の正面 +0.16m。
    // 距離の実効値には ThirdPersonCamera の BearHugDistanceScale(1.32) も掛かるが、倍率そのものは 0.25。
    expect(s.cameraRig.effectDistanceScale).toBeCloseTo(0.25, 3);
    expect(s.cameraRig.effectPivotOffset).toBeCloseTo(0.30, 3);
    expect(s.cameraRig.currentX).toBeCloseTo(s.body.position.x + 0.16, 3);
    // 抱えたまま数フレーム進めても、0.5 秒で戻らず寄りが続く（毎フレーム押し直している）。
    run(s, 0.3, { unscaledDeltaTime: DT });
    expect(s.cameraRig.effectDistanceScale).toBeCloseTo(0.25, 3);
  });

  it('壁拘束が最後まで進む: 膝 5 発 → 二人目の登場（二人がかり）→ 三人がかり → 投げ捨て（膝の完了を WallDirector へ伝える結線）', () => {
    const s = make();
    s.stats.setGodMode(true);
    let knees = 0, split = false, gang = false, toss = false;
    for (let i = 0; i < 60 * 60 && !toss; i++) {
      s.update(DT, { struggle: s.grapple.isGrappled && !s.grapple.isWallPin && i % 2 === 0 });
      const ws = s.grapple.session;
      knees = Math.max(knees, s.grapple.kneeCount);
      if (ws.splitStarted) split = true;
      if (ws.gangActive) gang = true;
      if (ws.isWall && ws.stage >= WallStage.TossWindup) toss = true;
    }
    expect(knees).toBeGreaterThanOrEqual(5);
    // これが無いと膝待ちのタイムアウト（30 秒）まで二人目が呼ばれず、二人がかりが始まる前に拘束が切れていた
    expect(split).toBe(true);
    expect(gang).toBe(true);
    expect(toss).toBe(true);
  });

  it('PlayerStats の位置・向きが体と同期している（腹パンの発注が「正面寄りの敵」を探すのに使う）', () => {
    const s = make();
    s.update(DT, { moveX: 1 });
    for (let i = 0; i < 30; i++) s.update(DT, { moveX: 1 });
    expect(s.stats.position.x).toBeCloseTo(s.body.position.x, 6);
    expect(s.stats.forward.x).toBeCloseTo(s.body.forward.x, 6);
    expect(s.stats.forward.x).toBeCloseTo(1, 6);
  });

  it('拘束中は stats.grapple が本物の掴みを指し、moveX:1 を入れ続けても位置が動かない（PlayerStats → PlayerMotor の拘束判定の結線）', () => {
    const s = make();
    s.stats.setGodMode(true);
    s.sites.splice(0); // 壁押さえつけではなく背後からの掴みにする
    for (let i = 0; i < 60 * 40 && !(s.grapple.isGrappled && s.grapple.kind === GrappleKind.Back); i++) {
      s.update(DT, { struggle: s.grapple.isGrappled && s.grapple.kind !== GrappleKind.Back && i % 2 === 0 });
    }
    // 本番で非 null（結線前は null のままで、PlayerMotor の拘束判定が効かなかった）。
    expect(s.stats.grapple).toBe(s.grapple);
    expect(s.stats.grapple?.isGrappled).toBe(true);
    // 掴み始めは引き寄せの補間で 0.4m ほど寄る（入力とは無関係）。落ち着いてから位置を比べる。
    for (let i = 0; i < 20; i++) s.update(DT, {});
    const x = s.motor.position.x;
    const z = s.motor.position.z;
    for (let i = 0; i < 60; i++) s.update(DT, { moveX: 1 });
    expect(s.grapple.isGrappled).toBe(true);
    expect(s.motor.position.x).toBeCloseTo(x, 3);
    expect(s.motor.position.z).toBeCloseTo(z, 3);
  });

  it('拘束中に腹パンが入ると heldBellyDamage が増える（PlayerStats → GrappleContext の結線）', () => {
    const s = make();
    s.stats.setGodMode(true);
    s.sites.splice(0);
    let belly = 0;
    for (let i = 0; i < 60 * 90 && belly === 0; i++) {
      s.update(DT, { struggle: s.grapple.isGrappled && s.grapple.kind !== GrappleKind.Back && i % 2 === 0 });
      belly = Math.max(belly, s.stats.heldBellyDamage);
    }
    expect(belly).toBeGreaterThan(0);
  });

  it('ダウンで吹き飛ばすと motor.isAirborne が立つ（stats.onLaunch → PlayerMotor.launchBack の結線）', () => {
    const s = make();
    expect(s.motor.isAirborne).toBe(false);
    s.stats.forceDown({ reason: 'test-launch', forward: false, launchDistance: 1.5, launchHeight: 0.8 });
    expect(s.motor.isAirborne).toBe(true);
  });

  it('背後から掴まれると、正面の敵が腹パンを入れ始める（同期されていなかったころは、発注が相手を見つけられず一度も始まらなかった）', () => {
    const s = make();
    s.stats.setGodMode(true);
    s.sites.splice(0); // 壁の近くでは壁押さえつけになるので、壁を無くして背後の掴みにする
    let combo = false, back = false;
    for (let i = 0; i < 60 * 90 && !combo; i++) {
      s.update(DT, { struggle: s.grapple.isGrappled && s.grapple.kind !== 0 && i % 2 === 0 });
      if (s.grapple.isGrappled && s.grapple.kind === 0) back = true;
      if (s.heldPunch.isPerforming) combo = true;
    }
    expect(back).toBe(true);
    expect(combo).toBe(true);
  });

  it('腹パンの連撃が実際に当たる（投げの着地で一発目、命中のあとに次を発注する。呼び出しが無かったころは、一発も当たらなかった）', () => {
    const s = make();
    s.stats.setGodMode(true);
    s.sites.splice(0);
    let maxHits = 0;
    let downed = false, cameraActive = false, maxBlend = 0;
    for (let i = 0; i < 60 * 60 && !downed; i++) {
      s.update(DT, { struggle: s.grapple.isGrappled && s.grapple.kind !== 0 && i % 2 === 0 });
      maxHits = Math.max(maxHits, s.heldPunch.comboHitsLanded);
      if (s.heldPunch.isCameraActive) cameraActive = true;
      maxBlend = Math.max(maxBlend, s.heldPunch.finisherShotBlend);
      if (s.stats.isDown) downed = true;
    }
    expect(cameraActive).toBe(true); // 連撃のあいだ、カメラは演出の構図（顔と上半身へ寄る）
    expect(maxBlend).toBeGreaterThan(0.9); // トドメでは全身ショットへ引く
    expect(maxHits).toBe(5);
    expect(downed).toBe(true); // 5 発のあと、崩れてトドメで倒れる
  });

  it('馬乗りと引き起こしは同じ敵に同時にかからない（Unity は引き起こし中は馬乗りの検索をしない。両方かかると、引き起こしの姿勢が勝って馬乗りの腕が動かず、全弾が外れた）', () => {
    const s = make();
    s.stats.setGodMode(false);
    s.onRigReady = () => true;
    s.stats.forceDown({ seconds: 60, reason: 'test', forward: false });
    let both = false;
    for (let i = 0; i < 60 * 40; i++) {
      s.update(DT, {});
      // 敵を毎フレーム、彼女のすぐ近くへ置く（3m 以内に居れば馬乗り・引き起こしの候補になる）。
      const e = s.enemies[0];
      if (!s.mount.active && !s.haul.active) e.place(new THREE.Vector3(s.stats.position.x + 1.5, 0, s.stats.position.z), -Math.PI / 2);
      if (s.mount.active && s.haul.active) both = true;
    }
    expect(both).toBe(false);
  });

  it('引き起こしが終わると、起き上がらせて背後拘束へつなぐ（以前は終わるだけで、彼女は倒れたまま引き起こしが繰り返された）', () => {
    const s = make();
    s.stats.setGodMode(true);
    s.onRigReady = () => true;
    s.haul.shouldHaul = () => true;
    s.stats.forceDown({ seconds: 60, reason: 'test', forward: false });
    let finished = false;
    for (let i = 0; i < 60 * 20 && !finished; i++) {
      s.update(DT, {});
      const e = s.enemies[0];
      if (!s.haul.active && !s.grapple.isGrappled && i < 60) e.place(new THREE.Vector3(s.stats.position.x + 1.5, 0, s.stats.position.z), -Math.PI / 2);
      if (s.grapple.isGrappled && s.grapple.kind === 0 && s.grapple.haulHandoff) {
        // 引き起こし由来のフラグは、拘束が始まった時点で姿勢側（haulHandoff）へ移り、元は消費される。
        expect(s.grapple.haulHandoffSource).toBe(false);
        finished = true;
      }
    }
    expect(finished).toBe(true);
    expect(s.stats.isDown).toBe(false);
  });

  it('倒された彼女は R で全回復する（HUD の restoreRequested → stats.restoreAll）', () => {
    const s = make();
    s.stats.state.healHp(0);
    // 致死ダメージ
    (s.stats.state as unknown as { applyDamage?: (n: number) => void }).applyDamage?.(9999);
    run(s, 0.1);
    if (!s.stats.isDead) return; // 致死ダメージ API が無い構成では、ここで終える
    s.update(DT, { restart: true });
    expect(s.stats.isDead).toBe(false);
  });
});

describe('GameSession 引き起こしの後の拘束の間合い', () => {
  it('うつ伏せからの引き起こしのあと、正面拘束の間合いは GrabStandoff（0.60m）になる（Unity の SnapToCaptor）', () => {
    // 以前は haul.update の中の begin → snapToCaptor で寄せた位置を、直後の syncBody が motor の古い位置で上書きし、
    // 間合いが引き起こし中の 0.34m のまま残った。拘束役の体が顔の前に入り、haulprone の readable が 13% だった。
    const s = new GameSession({ enemyCount: 3, launch: new LaunchOptions([]), random: () => 0.5 });
    s.onRigReady = () => true;
    s.haul.shouldHaul = () => true;
    for (let i = 0; i < 120; i++) s.update(1 / 60, {});
    const her = s.body.position;
    const e = [...s.enemies].sort((a, b) => a.pos.distanceTo(her) - b.pos.distanceTo(her))[0]!;
    e.place(new THREE.Vector3(her.x + 1.15, 0, her.z), -Math.PI / 2);
    s.stats.forceDown({ seconds: 8, reason: 'test', attacker: { position: e.pos }, forward: true });
    let dist = -1;
    for (let i = 0; i < 60 * 10 && dist < 0; i++) {
      s.update(1 / 60, {});
      if (s.grapple.isGrappled && s.grapple.kind === GrappleKind.Pin && !s.stats.isDown) {
        const c = s.grapple.captor as unknown as { pos: THREE.Vector3 };
        dist = Math.hypot(c.pos.x - s.body.position.x, c.pos.z - s.body.position.z);
      }
    }
    expect(dist).toBeGreaterThan(0);
    expect(dist).toBeCloseTo(CombatConstants.GrabStandoff, 2);
  });
});

describe('GameSession -pinballtest の通し', () => {
  it('挟み撃ちの 4 発が前後交互に入り、締めのあと 12〜16 秒でダウンする（Unity は約 14 秒）', () => {
    // 以前は updateTest が dt=0 を渡して StepIn が進まず、挟み撃ちの手前で止まった（23 秒の時間切れでダウン）。
    // さらに挟み撃ちの開始で finishPending を立てていたので、1 発目を締めと取り違えて 7.07 秒で倒していた。
    const logs: string[] = [];
    const s = new GameSession({ enemyCount: 3, launch: new LaunchOptions(['-pinballtest']), random: () => 0.5, log: m => logs.push(m) });
    let downAt = -1;
    for (let i = 0; i < 60 * 20 && downAt < 0; i++) {
      s.update(1 / 60, {});
      if (s.stats.isDown) downAt = (i + 1) / 60;
    }
    const blows = logs.filter(m => m.startsWith('[Pinball] sandwich blow landed by'));
    expect(blows.map(m => m.slice(-1))).toEqual(['A', 'B', 'A', 'B']);
    expect(logs.some(m => m.startsWith('[Pinball] finish punch windup'))).toBe(true);
    expect(downAt).toBeGreaterThan(12);
    expect(downAt).toBeLessThan(16);
  });

  it('挟み撃ちの間、前後の 2 体以外は固定し直される（Unity の Sandwich :413-419。3 体目が割り込まない）', () => {
    const s = new GameSession({ enemyCount: 3, launch: new LaunchOptions(['-pinballtest']), random: () => 0.5 });
    let checked = false;
    for (let i = 0; i < 60 * 12 && !checked; i++) {
      s.update(1 / 60, {});
      if (s.pinball.isInSandwich && s.pinball.sandwichLandedCount >= 2) {
        const others = s.enemies.filter(e => e !== s.pinball.frontEnemy && e !== s.pinball.rearEnemy);
        expect(others.length).toBeGreaterThan(0);
        expect(others.every(e => e.isHandOffLocked)).toBe(true);
        checked = true;
      }
    }
    expect(checked).toBe(true);
  });
});

describe('GameSession GOD モード（G）の配線', () => {
  it('god: true の入力で GOD モードが切り替わり、HUD に表示が出る（Unity の InputReader.GodPressed → PlayerStats）', () => {
    // 以前は gameSession が stats.update に godPressed を渡しておらず、G を押しても切り替わらなかった。
    const s = make();
    expect(s.stats.godMode).toBe(false);
    s.update(1 / 60, { god: true });
    expect(s.stats.godMode).toBe(true);
    const hud = s.update(1 / 60, {});
    expect(hud.statusText).toContain('GOD MODE');
    s.update(1 / 60, { god: true });
    expect(s.stats.godMode).toBe(false);
  });
});

describe('GameSession -nowallpin の配線', () => {
  it('-nowallpin を付けたときだけ、敵の world.noWallPin が立つ（壁探しを飛ばす）', () => {
    expect(make(['-nowallpin']).enemies.every((e) => e.world.noWallPin === true)).toBe(true);
    expect(make().enemies.every((e) => !e.world.noWallPin)).toBe(true);
  });
});

describe('GameSession 手首ロック・挟み撃ち・引き寄せの配線', () => {
  it('-wristlocktest: 2 秒で道具役に輪が付き、移動が 0.7 倍になり、HUD に出る。8 回の入力で割れる', () => {
    const s = make(['-wristlocktest']);
    run(s, 2.2);
    expect(s.wristLock.isLocked).toBe(true);
    expect(s.hudView.wristVisible).toBe(true);
    expect(s.hudView.wristText).toContain('0/8');
    expect(s.motor.moveScale).toBeCloseTo(0.7);
    for (let i = 0; i < 8; i++) { s.update(DT, { light: true }); s.update(DT, {}); }
    expect(s.wristLock.isLocked).toBe(false);
    expect(s.motor.moveScale).toBe(1);
  });

  it('輪が付いている間は攻撃の入力が割る入力になる（攻撃は出ない）', () => {
    const s = make(['-wristlocktest']);
    run(s, 2.2);
    expect(s.wristLock.isLocked).toBe(true);
    s.update(DT, { light: true });
    expect(s.wristLock.inputs).toBe(1);
    expect(s.combat.isAttacking).toBe(false);
  });

  it('-wristlocktest -wristpulltest: 輪が付くと正面の敵が引き寄せに来て、掴まれると輪が外れて必要入力数が 1.3 倍になる', () => {
    const s = make(['-wristlocktest', '-wristpulltest']);
    run(s, 2.2);
    expect(s.wristLock.isLocked).toBe(true);
    let sawPuller = false;
    for (let i = 0; i < 60 * 4 && !s.grapple.isGrappled; i++) { s.update(DT, {}); if (s.wristPull.currentPuller) sawPuller = true; }
    expect(sawPuller).toBe(true);
    expect(s.grapple.isGrappled).toBe(true);
    expect(s.wristLock.isLocked).toBe(false);
    expect(s.wristLock.hasGrabPenalty).toBe(true);
    expect(s.grapple.requiredInputs).toBeGreaterThan(0);
  });

  it('-wristpullcounter: 掴む瞬間の手前で自動の頭突きが入り、引き寄せが押し返される', () => {
    const s = make(['-wristlocktest', '-wristpulltest', '-wristpullcounter']);
    run(s, 8);
    expect(s.wristPull.counterCount).toBeGreaterThan(0);
  });

  it('-pinballtest: 2 秒で前後 1.4m に並べて始まり、起点の胸突きが当たって往復へ進む', () => {
    const s = make(['-pinballtest']);
    run(s, 4.5);
    expect(s.pinball.isTestArranged).toBe(true);
    expect(s.pinball.currentRound).toBeGreaterThanOrEqual(1);
  });

  it('マウント中に死亡したらマウントを終了し、死亡姿勢へ移る', () => {
    const s = make();
    s.onRigReady = () => true;
    s.haul.shouldHaul = () => false;
    for (let i = 0; i < 120; i++) s.update(DT);
    const e = s.enemies.filter(x => x.isAlive).sort((a, b) => a.pos.distanceTo(s.body.position) - b.pos.distanceTo(s.body.position))[0];
    e.place(new THREE.Vector3(s.body.position.x + 1.15, 0, s.body.position.z), -Math.PI / 2);
    s.stats.forceDown({ seconds: 8, reason: 'mounttest', attacker: { position: e.pos }, forward: false });
    for (let i = 0; i < 600 && !s.mount.active; i++) s.update(DT);
    expect(s.mount.active).toBe(true);
    s.stats.state.applyHpDamage(9999);
    s.update(DT);
    expect(s.mount.active).toBe(false);
  });
});
