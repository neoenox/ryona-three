// ?game: 移植したゲームの本体を動かす入口。GameSession（移植済みの各部を繋いだ世界）を毎フレーム進め、結果を three.js の見た目へ写す。
//   A / D または ← / →: 移動　J: パンチ　K: キック　（掴まれたら J / K を連打）　R: 倒れたら復帰　Esc: 一時停止
// 描画: 彼女 = VRM（CharacterAnimator が姿勢を作る）、敵 = プリミティブの骨格（EnemyFigureRunner が姿勢を作る）。
import * as THREE from 'three';
import { type VRM, type VRMHumanBoneName } from '@pixiv/three-vrm';
import { ProceduralRig } from './rig/proceduralRig';
import { sourceFromVrmNodes } from './rig/humanBones';
import { UTransform } from './unity/transform';
import { CharacterAnimator, AnimState } from './rig/characterAnimator';
import { animatorMotorView } from './game/animatorMotorView';
import { buildEnemyFigure } from './rig/enemyFigure';
import { EnemyFigureRunner } from './game/enemyFigureRunner';
import { JointWarningMonitor } from './rig/jointProbe';
import { AttackId, EnemyPhase } from './game/enemyBrain';
import { HaulBeat } from './game/feel/groundHaul';
import { HeldPunchPhase } from './game/heldBellyPunchDirector';
import { GameSession, defaultStorage } from './game/gameSession';
import { PunchZone } from './game/playerStats';
import { braceBearHugArms } from './rig/bearHugBrace';
import { bestTimeKeyFor } from './game/encounterDirector';
import { LaunchOptions } from './game/launchOptions';
import { PlayerFace, FaceAnimState, type FaceGrapple, type FaceMount, type PlayerFaceEnv } from './game/playerFace';
import { VrmFaceSink } from './game/vrmFaceSink';
import { RyonaConfig } from './game/config/ryonaConfig';
import { PauseMenu } from './game/pauseMenu';
import { TitleGate, shouldShowTitle, bestTimeLabel } from './game/titleGate';
import { EnemyRole, GrappleKind } from './core';
import type { HudView, Rgba } from './game/matchHud';
import { OcclusionFade, type FadeRenderer } from './game/feel/occlusionFade';
import { WristLockVisual } from './game/feel/wristLockVisual';
import { Shape, measure as measureFace, screenFaceSize, lensClearance, type BodyProxy, type BlockingFigure } from './game/feel/faceVisibility';
import { makeProbe } from './game/feel/mountCamera';
import { applyBreathing } from './rig/idlePose';
import {
  MountBeat as GMBeat, armRecoil, fear as mountFear, cock as mountCock, drive as mountDrive, headRecoil, isLeftPunch, leftHookCentering,
  mountFatigue, progress as mountProgress, rollPhase, rollProgress, shoulderRoll, torsoRecoil, legRecoil, isMountKnockedOut,
} from './game/feel/groundMount';
import type { MountView } from './rig/mountRoll';
import { CombatFeel } from './game/feel/combatFeel';
import { HitStop } from './game/feel/hitStop';
import { CameraShake } from './game/feel/cameraShake';
import { HitFlash } from './game/feel/hitFlash';
import { createBrowserSfx, type WebAudioSfx } from './game/feel/webAudioSfx';
import { SfxId } from './game/feel/proceduralSfx';
import { ContactShadow, createContactShadowMesh } from './game/feel/contactShadow';
import { VrmCharacterSlot, setHairProneDrape } from './game/vrmCharacterSlot';

const opts = LaunchOptions.current;
/** ゲームのログは ?gamelog のときだけ出す（既定のプレイ・撮影のコンソールを汚さない）。 */
const gameLog = (message: string): void => { if (opts.has('gamelog')) console.log(message); };
const FOV = 40; // Unity の Prototype.unity のメインカメラの field of view。
const CAM_DISTANCE = 6.4;

// ---------------------------------------------------------------- シーン
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
document.body.appendChild(renderer.domElement);
// カメラは Unity と同じく −Z 側から +Z を見る。three.js は右手系なので、そのままだと +X が画面の左になる。画像を左右反転して +X を右へ戻す。
renderer.domElement.style.transform = 'scaleX(-1)';

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x2a2d33);
const camera = new THREE.PerspectiveCamera(FOV, innerWidth / innerHeight, 0.05, 80);
addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
});
scene.add(new THREE.HemisphereLight(0xdfe6ff, 0x404048, 1.2));
const sun = new THREE.DirectionalLight(0xffffff, 1.8);
sun.position.set(2, 4, -3);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -8, right: 8, top: 4, bottom: -1 });
scene.add(sun, sun.target);
const floor = new THREE.Mesh(new THREE.PlaneGeometry(120, 20), new THREE.MeshStandardMaterial({ color: 0x3b3e45, roughness: 1 }));
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
scene.add(floor);
// 床の目印（歩いているのが分かるように）
for (let x = -60; x <= 60; x += 2) {
  const tick = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.01, 0.5), new THREE.MeshBasicMaterial({ color: x % 10 === 0 ? 0xffd479 : 0x555a64 }));
  tick.position.set(x, 0.005, 0.9);
  scene.add(tick);
}

// ---------------------------------------------------------------- 接地影（彼女の足元）
const contactShadow = new ContactShadow();
const shadowMesh = createContactShadowMesh();
shadowMesh.visible = false;
scene.add(shadowMesh);
// 手首ロックの輪（両手首をつなぐ光る輪）。
const wristVisual = new WristLockVisual();
scene.add(wristVisual.group);

// ---------------------------------------------------------------- カメラ（ベルト: X だけ追う）
const halfWidthAt = (_z: number) => CAM_DISTANCE * Math.tan((FOV * Math.PI) / 360) * camera.aspect;
const beltCamera = {
  currentX: 0, gateMaxX: Infinity, gateMinX: -Infinity,
  snapTo(x: number) { this.currentX = x; },
  screenHalfWidth: halfWidthAt,
};
// Unity 空間の点を画面（0..1）へ投影する。カメラ自体を動かさずに行列を計算する。
const projectUnity = (p: THREE.Vector3) => {
  const v = p.clone().project(camera);
  // 描画は CSS で左右反転しているので、見た目の x は 1 − NDC。
  return { x: 1 - (v.x + 1) / 2, y: (v.y + 1) / 2, z: v.z };
};
const fovHandle = { get: () => camera.fov, set: (v: number) => { camera.fov = v; camera.updateProjectionMatrix(); } };
// 敵の背丈（Unity のシーンの敵は 3 体で背丈が違う: Grappler 1.85 / Tools 1.79 / Striker 1.72）。
const EnemyHeights = [1.85, 1.79, 1.72];

/** 音は最初のキー入力のあとに作る（ブラウザの自動再生ポリシー）。GameSession の構築時に sfx の出口が呼ばれるので宣言は前へ置く。 */
let sfx: WebAudioSfx | null = null;
let voicesLoaded = false;

const session = new GameSession({
  launch: opts, camera: beltCamera, heightOf: b => EnemyHeights[(b.name.charCodeAt(0) - 65) % EnemyHeights.length],
  project: projectUnity, fov: fovHandle,
  sfx: {
    play: (id, volume) => sfx?.play(id, volume),
    // ゲーム座標（x 反転）を Unity 空間へ戻してから 3D 再生する。
    playAt: (id, volume, position) => sfx?.playAt({ x: -position.x, y: position.y, z: position.z }, id, volume),
  },
  log: gameLog,
});
beltCamera.currentX = session.body.position.x;

// ---------------------------------------------------------------- 敵（プリミティブ）
const roles = [EnemyRole.Grappler, EnemyRole.Tools, EnemyRole.Striker];
const figures = session.enemies.map((brain, i) => {
  const height = EnemyHeights[i % EnemyHeights.length];
  const built = buildEnemyFigure(roles[i % roles.length], height);
  const runner = new EnemyFigureRunner(built.joints, height);
  scene.add(runner.holder);
  runner.holder.traverse(o => { o.castShadow = true; });
  return { brain, runner };
});

// ---------------------------------------------------------------- 馬乗りのカメラ（顔が読める画を選ぶ）に渡す、敵の体と彼女の頭
/** 敵の骨格のプリミティブを、FaceVisibility の遮蔽判定が使う形（球・カプセル・箱）に写す。Unity 空間の点を受け取る。 */
/**
 * 敵の体の部品の逆行列のキャッシュの世代。敵の Object3D が動くのは enemyFigureRunner の更新だけなので、
 * frame() の頭と、runner の更新の直後に進める（同じ世代の間は部品の行列が変わらない）。
 * 馬乗りのカメラは跨った瞬間に 200 候補 × 顔の 5 点 × 全部品を測り、毎回の updateWorldMatrix(true) と逆行列で
 * 1 フレーム 2.3 秒止まっていた（「マウントパンチで固まる」）。
 */
let proxyVersion = 0;
function bodyProxies(root: THREE.Object3D): BodyProxy[] {
  const list: BodyProxy[] = [];
  root.traverse(o => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const g = m.geometry;
    const shape = g instanceof THREE.SphereGeometry ? Shape.Sphere
      : g instanceof THREE.CapsuleGeometry ? Shape.Capsule
        : g instanceof THREE.BoxGeometry ? Shape.Cube : null;
    if (shape === null) return;
    const inverse = new THREE.Matrix4();
    const scale = new THREE.Vector3();
    let stamp = -1;
    const refresh = () => {
      if (stamp === proxyVersion) return;
      m.updateWorldMatrix(true, false);
      inverse.copy(m.matrixWorld).invert();
      m.getWorldScale(scale);
      stamp = proxyVersion;
    };
    list.push({
      shape,
      get active() { return m.visible; },
      get lossyScale() { refresh(); return scale.clone(); },
      inverseTransformPoint(w: THREE.Vector3) {
        refresh();
        return w.clone().applyMatrix4(inverse);
      },
    });
  });
  return list;
}
// 手前の敵を透かす（OcclusionFade）。敵の体のメッシュごとに、半透明のマテリアルへ差し替える描画を作る。
function fadeRenderersOf(root: THREE.Object3D): FadeRenderer[] {
  const list: FadeRenderer[] = [];
  root.traverse(o => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const original = m.material as THREE.Material | THREE.Material[];
    let faded: THREE.Material | THREE.Material[] | null = null;
    const makeFaded = () => {
      const clone = (mat: THREE.Material) => { const c = mat.clone(); c.transparent = true; c.depthWrite = false; return c; };
      return Array.isArray(original) ? original.map(clone) : clone(original);
    };
    list.push({
      fadeable: true,
      restore() { m.material = original; },
      setAlpha(alpha) {
        faded ??= makeFaded();
        for (const c of Array.isArray(faded) ? faded : [faded]) c.opacity = alpha;
        m.material = faded;
      },
      setForceOff(off) { m.visible = !off; },
      setEnabled(enabled) { m.visible = enabled; },
    });
  });
  return list;
}
const fades = figures.map(f => { const fade = new OcclusionFade(); fade.setRenderers(fadeRenderersOf(f.runner.holder)); return fade; });
const blockers: BlockingFigure[] = figures.map((f, i) => {
  const proxies = bodyProxies(f.runner.holder);
  return { name: f.brain.name, get isActiveAndEnabled() { return f.brain.isAlive; }, get currentAlpha() { return fades[i].currentAlpha; }, proxies };
});
const headPose = () => {
    // 骨はシーンのワールド（＝ゲームの座標）で読む。UTransform.position は Unity の鏡像（x 反転）なので使わない。
    const t = playerRig?.Head;
    if (!t) return { position: session.body.position.clone().add(new THREE.Vector3(0, 1.5, 0)), up: new THREE.Vector3(0, 1, 0), forward: session.body.forward.clone() };
    const q = t.node.getWorldQuaternion(new THREE.Quaternion());
    return { position: t.node.getWorldPosition(new THREE.Vector3()), up: new THREE.Vector3(0, 1, 0).applyQuaternion(q), forward: new THREE.Vector3(0, 0, 1).applyQuaternion(q) };
};
session.attachMountCamera({
  head: headPose,
  hips: () => (playerRig?.Hips ? playerRig.Hips.node.getWorldPosition(new THREE.Vector3()) : session.body.position.clone().add(new THREE.Vector3(0, 0.9, 0))),
  figures: () => blockers,
});
session.aspect = () => camera.aspect;
session.enemyChest = brain => {
  const f = figures.find(x => x.brain === brain);
  return f ? f.runner.joints.chest.getWorldPosition(new THREE.Vector3()) : null;
};
session.enemyHead = brain => {
  const f = figures.find(x => x.brain === brain);
  return f ? f.runner.joints.head.getWorldPosition(new THREE.Vector3()) : null;
};
// 頭の關節は頭頂より下（1.85m の敵で 1.47m）。身長から頭頂を出して、見切れ判定に使う。
session.enemyTop = brain => {
  const f = figures.find(x => x.brain === brain);
  if (!f) return null;
  const p = f.runner.joints.head.getWorldPosition(new THREE.Vector3());
  p.y = Math.max(p.y, f.runner.height);
  return p;
};
session.rigBones = {
  hips: () => (playerRig?.Ready && playerRig.Hips ? playerRig.Hips.node.getWorldPosition(new THREE.Vector3()) : null),
  head: () => (playerRig?.Ready && playerRig.Head ? playerRig.Head.node.getWorldPosition(new THREE.Vector3()) : null),
  chest: () => (playerRig?.Ready && playerRig.Chest ? playerRig.Chest.node.getWorldPosition(new THREE.Vector3()) : null),
};
session.heldPunchPose = () => {
  const h = animator?.held;
  return {
    bodyFold: h?.HeldBellyPunchFold ?? 0, bodyFatigue: h?.HeldBellyPunchFatigue ?? 0,
    bodyLift: h?.HeldBellyCaptorLift ?? 0, bodyDangle: h?.HeldBellyDangle ?? 0, finisherHoist: h?.FinisherHoistWeight ?? 0,
  };
};
session.enemyFist = (brain, left) => {
  const f = figures.find(x => x.brain === brain);
  if (!f) return null;
  const fist = left ? f.runner.joints.fistL : f.runner.joints.fistR;
  return fist.getWorldPosition(new THREE.Vector3());
};


// ---------------------------------------------------------------- 彼女の姿勢が読む拘束の状態（GrappleView）
// 姿勢側が読む受け止めの状態は PlayerGrapple ではなく拘束役（EnemyBrain）にあるので、ここで束ねる。
const grappleView = new Proxy(session.grapple, {
  get(target, key, receiver) {
    if (key === 'captorCatch') {
      // SAFETY: captor は EnemyBrain だが、ここで読むのは掴み判定の 2 つのフラグだけ。
      // 型を needs に絞るためで、実行時の型は変わらない（EnemyBrain にこの 2 つは必ずある）。
      const c = session.grapple.captor as { isCatching: boolean; catchImpact: number } | null;
      return c ? { isCatching: c.isCatching, catchImpact: c.catchImpact } : null;
    }
    // 膝は命中の瞬間に生のパルスが 1 へ飛ぶ。姿勢には平滑化した値を渡し、1 フレームの跳ねを防ぐ。
    if (key === 'kneePulse') return Reflect.get(target, 'visualKneePulse');
    return Reflect.get(target, key, receiver);
  },
});

// ---------------------------------------------------------------- 彼女の姿勢が読む馬乗りの状態（MountView）
/** ゲームの座標 → 姿勢コード（UTransform と同じ Unity 空間。x 反転）。 */
const toU = (v: THREE.Vector3) => new THREE.Vector3(-v.x, v.y, v.z);
function mountView(): MountView | null {
  const c = session.mount;
  if (!c.active || c.s.stage === GMBeat.Idle) return null;
  const st = c.s;
  // SAFETY: 攻撃者は EnemyBrain。位置と向きだけを読むための最小の型。
  const att = c.attacker as { position: THREE.Vector3; yaw: number } | null;
  const leftPunch = isLeftPunch(st);
  // 敵の右（ゲームの座標。前 = (sin, cos) なので右 = (cos, 0, −sin)）
  const right = att ? new THREE.Vector3(Math.cos(att.yaw), 0, -Math.sin(att.yaw)) : new THREE.Vector3(1, 0, 0);
  const fig = figures.find(f => f.brain === (c.attacker as unknown));
  const attackerHead = fig ? fig.runner.joints.head.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3();
  const lifting = (() => {
    const L = playerRig?.LUpperArm, R = playerRig?.RUpperArm, H = playerRig?.Head, P = playerRig?.Hips;
    if (!L || !R || !H || !P) return false;
    const axis = H.position.clone().sub(P.position); axis.y = 0; axis.normalize();
    const side = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), axis).multiplyScalar(st.side);
    return L.position.clone().sub(R.position).dot(side) > 0;
  })();
  return {
    // SAFETY: どちらも同じ数値の段（GroundMount の enum を MountView 側の型として渡す）。
    stage: st.stage as MountView['stage'],
    strugglePulse: c.strugglePulse,
    headRecoil: headRecoil(st, c.impactWasLeftPunch), torsoRecoil: torsoRecoil(st), legRecoil: legRecoil(st), armRecoil: armRecoil(st),
    fear: mountFear(st), cock: mountCock(st), drive: mountDrive(st),
    strikeSide: toU(right.clone().multiplyScalar(leftPunch ? -1 : 1)),
    impactSide: toU(right.clone().multiplyScalar(c.impactSide)),
    escaped: c.escaped, progress: mountProgress(st), impactWasLeftPunch: c.impactWasLeftPunch,
    leftHookCentering: leftHookCentering(st, leftPunch), hasTakenPunch: c.hasTakenPunch,
    attackerHead: toU(attackerHead), mountFatigue: mountFatigue(st),
    shotOffset: session.mountCamera ? toU(session.mountCamera.shot) : new THREE.Vector3(),
    side: st.side, shoulderRoll: shoulderRoll(st), rollProgress: rollProgress(st), rollLeftShoulder: lifting,
    rollPhase: (a: number, b: number) => rollPhase(st, a, b),
  };
}

// ---------------------------------------------------------------- 彼女の顔が読む拘束・馬乗りの状態（PlayerFaceEnv）
/** 拘束中の怯え・連撃の表情は PlayerFace 側で実装済み。ゲーム側の状態を FaceGrapple へ写す（無拘束のときは null）。 */
function faceGrappleView(): FaceGrapple | null {
  const g = session.grapple;
  if (!g.isGrappled) return null;
  return {
    isGrappled: g.isGrappled,
    isHandingOff: g.isHandingOff,
    kind: g.kind,
    isBearHugContact: g.isBearHugContact,
    frontEscapePoseWeight: g.frontEscapePoseWeight,
    frontEscapeEffort: g.frontEscapeEffort,
    kneeResetLift: g.kneeResetLift,
  };
}

/** 馬乗りの恐怖・失神の表情。姿勢の MountView と同じ状態・同じ反動を使う（Pose 側と表情がずれないように）。 */
function faceMountView(): FaceMount | null {
  const c = session.mount;
  if (!c.active || c.s.stage === GMBeat.Idle) return null;
  return {
    fear: mountFear(c.s),
    headRecoil: headRecoil(c.s, c.impactWasLeftPunch),
    mountFatigue: mountFatigue(c.s),
    isMountKnockedOut: isMountKnockedOut(c.s),
  };
}

// ---------------------------------------------------------------- 彼女（VRM）
let vrm: VRM | null = null;
let animator: CharacterAnimator | null = null;
let playerRig: ProceduralRig | null = null;
let hairProneBlend = 0;
let face: PlayerFace | null = null;
let faceSink: VrmFaceSink | null = null;
const loading = document.getElementById('loading');
const vrmSlot = new VrmCharacterSlot(scene, {
  fileName: 'mio_v1.vrm',
  // 向き補正と身長は RyonaConfig.VrmSlot が真実源（既定は 0 度・1 倍）。
  settings: () => ({
    yawOffset: RyonaConfig.instance.VrmSlot.YawOffset,
    scale: RyonaConfig.instance.VrmSlot.Scale,
  }),
});
vrmSlot.load(v => {
  vrm = v;
  const rig = new ProceduralRig(UTransform.of(v.scene), sourceFromVrmNodes(n => v.humanoid.getNormalizedBoneNode(n as VRMHumanBoneName)));
  playerRig = rig;
  session.onRigReady = () => !!playerRig?.Ready;
  animator = new CharacterAnimator({
    rig, model: UTransform.of(v.scene), stats: session.stats,
    motor: animatorMotorView(session, () => UTransform.of(v.scene).forward),
    combat: session.combat,
    grapple: grappleView as never,
    cameraPosition: () => new THREE.Vector3(-camera.position.x, camera.position.y, camera.position.z),
    // 引き起こされる・跨られて殴られる・仰向けに返される彼女の姿勢（PoseHauled / MountRoll / 被弾の反動）。
    haul: () => (session.haul.active && session.haul.view().posesHer ? session.haul.view() : null),
    mount: () => mountView(),
  });
  animator.teleported();
  // 戦闘（PlayerCombat）が攻撃の構え・コンボ段・拳の位置をアニメータから読む（Unity の PlayerCombat.animator）。
  session.combat.anim = animator;
  // 足音・着地音（Unity の FootstepSfx）。足の接地と体が床に着いた瞬間に合わせる。
  animator.footstep.on(side => {
    if (session.stats.isDead || session.stats.isDown || session.stats.isStunned) return;
    const speed = Math.min(1, Math.max(0, ((animator?.planarSpeed ?? 1.5) - 0.5) / 4));
    sfx?.play(SfxId.Step, 0.45 + 0.55 * speed, side === 0 ? 1.03 : 0.97);
  });
  animator.bodyLanded.on(strength => {
    sfx?.play(SfxId.BodyDrop, 0.7 + 0.3 * strength);
    shake.shake(0.05 * strength, 0.14);
  });
  // 被弾の姿勢（折れ・首の反動・グロッキー）を、拘束中の腹パン／顔パンの演出から起動する。
  const anim = animator;
  session.heldAnim = {
    playThrowLead: () => anim.playHeldThrowLead(), endThrowLead: () => anim.endHeldThrowLead(), clearGroggy: () => anim.clearHeldGroggy(),
    playBellyPunch: (seconds, fatigue, impact, hold, finalHit, keepGroggy) => anim.playHeldBellyPunch(seconds, fatigue, impact, hold, finalHit, keepGroggy),
    // 意図的に Unity と違う（2026-11-25 の判断）: push はゲームの座標のまま渡し、toU で Unity 空間へ揃えない。
    // 揃えると首の振れが Unity どおり（左右反転）になる。背後拘束・レーンの顔パンも同じ経路を通る。
    playFacePunch: (seconds, push, strength, fatigue, finalHit, keepGroggy) => anim.playHeldFacePunch(seconds, push, strength, fatigue, finalHit, keepGroggy),
    setFinisherHoist: on => anim.setFinisherHoist(on), setFinisherBuckle: (seconds, depth) => anim.setFinisherBuckle(seconds, depth),
    finishGroundRoll: () => anim.finishGroundRoll(),
  };
  faceSink = new VrmFaceSink(v);
  const env: PlayerFaceEnv = {
    now: () => session.now, random: Math.random,
    get isDead() { return session.stats.isDead; },
    grapple: faceGrappleView, anim: () => ({
      state: session.stats.isDown ? (session.stats.isGettingUp ? FaceAnimState.GetUp : FaceAnimState.Down) : FaceAnimState.Other,
      stateTime: 0, stateDuration: 1, heldFacePunchImpulse: animator?.held.HeldFacePunchImpulse ?? 0, heldFacePunchBrace: animator?.held.HeldFacePunchBrace ?? 0,
      heldComboDangle: animator?.held.HeldComboDangle ?? 0, isHeldBellyPunch: animator?.held.IsHeldBellyPunch ?? false,
      isHeldFacePunch: animator?.held.IsHeldFacePunch ?? false, heldBellyPunchFold: animator?.held.HeldBellyPunchFold ?? 0,
      heldBellyPunchAge: animator?.held.HeldBellyPunchAge ?? 0, heldBellyPunchFatigue: animator?.held.HeldBellyPunchFatigue ?? 0,
      heldBellyCaptorLift: animator?.held.HeldBellyCaptorLift ?? 0, heldFacePunchFatigue: animator?.held.HeldFacePunchFatigue ?? 0,
      dreadLook: animator?.held.DreadLook ?? 0, finisherHoistWeight: animator?.held.FinisherHoistWeight ?? 0,
    }), mount: faceMountView,
  };
  face = new PlayerFace(env, faceSink);
  session.stats.hitReceived.on(r => face?.onHitReceived(r, {
    belly: session.stats.lastHitZone === PunchZone.Body && session.stats.lastHitWasHeldBelly,
    attackerIsCaptor: session.stats.lastAttackerBrain === session.grapple.captor,
  }));
  loading?.remove();
}).then(v => { if (!v && loading) loading.textContent = 'VRM の読み込みに失敗'; });

// ---------------------------------------------------------------- 入力
const keys = new Set<string>();
const pressed = new Set<string>();
addEventListener('keydown', e => { if (!keys.has(e.code)) pressed.add(e.code); keys.add(e.code); if (e.code === 'Space' || e.code === 'Escape') e.preventDefault(); });
addEventListener('keyup', e => keys.delete(e.code));
const down = (...codes: string[]) => codes.some(c => keys.has(c));
const tapped = (...codes: string[]) => codes.some(c => pressed.has(c));
const timeHost = { timeScale: 1 };
let wheel = 0;
addEventListener('wheel', e => { wheel += Math.sign(e.deltaY) * -1; }, { passive: true });
const titleShot = opts.value('titleshot');
if (titleShot !== null) console.warn(`[Title] ?titleshot=${titleShot} は撮影機能がこのビルドに無いため無視します`);
const title = shouldShowTitle(opts) ? new TitleGate(timeHost, null, undefined, gameLog) : null;
/** PauseMenu の音量つまみを実音へ繋ぐ（音は最初のキー入力まで作らないので、その間は null を返す）。 */
const pauseSfx = {
  get masterVolume() { return sfx?.masterVolume ?? 0.4; },
  set masterVolume(v: number) { if (sfx) sfx.masterVolume = v; },
  playStep: () => { sfx?.play(SfxId.Step, 0.6); },
};
const pauseMenu = new PauseMenu({
  time: timeHost, titleAlive: () => !!title && !title.finished, hitStopActive: () => hitStop.isActive,
  get sfx() { return sfx ? pauseSfx : null; },
  // ゲーム本体のカメラは固定のベルトカメラで、感度のつまみが無い。
  camera: null,
  restart: () => location.reload(),
  // ブラウザはスクリプトで開いていないタブを閉じられないので、空のページへ移って終わる。
  quit: () => { location.replace('about:blank'); },
  log: gameLog,
});

// ---------------------------------------------------------------- 手触り（ヒットストップ・揺れ・縁の赤・音）
const hitStop = new HitStop({
  timeScale: () => timeHost.timeScale, setTimeScale: v => { timeHost.timeScale = v; },
  isPaused: () => pauseMenu.isPaused, hasTitleGate: () => !!title && !title.finished,
});
const shake = new CameraShake();
const flash = new HitFlash();
/** 可動域の警告は ?motiondebug / ?jointlog のときだけ出す。同じ関節につき 1 回（逸脱が続く間の毎フレーム警告でコンソールを埋めない。戻ればまた出る）。 */
const jointRomLog = opts.has('motiondebug') || opts.has('jointlog');
const jointWarnings = new JointWarningMonitor({
  warn: jointRomLog ? (message, event) => { if (event.times === 1) console.warn(message); } : undefined,
});
/** 被弾の声（Unity の Resources/Voice/*.wav）。最初のキー入力でdecodeして登録する。 */
const loadVoices = async () => {
  if (!sfx || voicesLoaded) return;
  voicesLoaded = true;
  const ctx = sfx.ctx;
  const decodeAudioData = ctx.decodeAudioData?.bind(ctx);
  if (!decodeAudioData) return;
  const files: [SfxId, string][] = [
    [SfxId.HurtSmall, `${import.meta.env.BASE_URL}voice/hurt_small.wav`],
    [SfxId.HurtLarge, `${import.meta.env.BASE_URL}voice/hurt_large.wav`],
    [SfxId.HurtBelly, `${import.meta.env.BASE_URL}voice/hurt_belly.wav`],
  ];
  for (const [id, url] of files) {
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const clip = await decodeAudioData(await res.arrayBuffer());
      sfx.loadVoice(id, clip as never);
    } catch { /* 素材が無い合成音だけで続ける */ }
  }
};
const startAudio = () => {
  if (!sfx) {
    sfx = createBrowserSfx();
    sfx?.hurtVoicePlayed.on(v => face?.onHurtVoice(v.id, v.clip, v.pitch));
    if (sfx && opts.has('sfxlog')) sfx.log = m => console.log(m);
    void loadVoices();
  }
  void sfx?.resume();
};
addEventListener('keydown', startAudio);
new CombatFeel({
  shake: (a, d) => shake.shake(a, d), hitStop: sec => hitStop.play(sec), flash: a => flash.flashNow(a),
  playSfx: (id, v) => sfx?.play(id, v ?? 1), time: () => session.now, random: Math.random,
}, session.combat, session.stats);
session.stats.hitReceived.on(() => flash.onHitReceived());
const flashEl = document.createElement('div');
Object.assign(flashEl.style, { position: 'fixed', inset: '0', pointerEvents: 'none', opacity: '0', zIndex: '5',
  background: 'radial-gradient(ellipse at center, rgba(180,0,0,0) 45%, rgba(200,0,0,0.85) 100%)' });
document.body.appendChild(flashEl);

// ---------------------------------------------------------------- HUD（DOM）
const hudEl = document.getElementById('hud')!;
document.getElementById('panel')?.remove();
hudEl.style.maxWidth = '420px';
const css = (c: Rgba) => `rgba(${Math.round(c.r * 255)},${Math.round(c.g * 255)},${Math.round(c.b * 255)},${c.a})`;
/** HUD の部品。起動時に 1 回だけ作り、あとは文字と幅を書き換える（innerHTML を毎フレーム組み立てない）。 */
interface HudParts {
  hp: HTMLDivElement;
  enemyRow: HTMLDivElement; enemy: HTMLSpanElement; enemyBar: HTMLDivElement;
  downText: HTMLSpanElement; downBar: HTMLDivElement;
  bellyText: HTMLSpanElement; bellyBar: HTMLDivElement;
  status: HTMLDivElement; encounter: HTMLDivElement; lock: HTMLDivElement;
  wrist: HTMLDivElement;
  grappleRow: HTMLDivElement; grappleText: HTMLDivElement; grappleBar: HTMLDivElement;
  banner: HTMLDivElement; bannerTitle: HTMLDivElement; bannerDetail: HTMLSpanElement;
  lastText: string;
}
const buildHud = (root: HTMLElement): HudParts => {
  const add = <K extends keyof HTMLElementTagNameMap>(tag: K, parent: HTMLElement, cssText = ''): HTMLElementTagNameMap[K] => {
    const el = document.createElement(tag);
    if (cssText) el.style.cssText = cssText;
    parent.appendChild(el);
    return el;
  };
  const bar = (parent: HTMLElement, color: string): HTMLDivElement => {
    const box = add('div', parent, 'width:300px;height:8px;background:rgba(255,255,255,.15);border-radius:4px;margin:2px 0');
    const fill = add('div', box, 'height:100%;border-radius:4px');
    fill.style.background = color;
    return fill;
  };
  const label = (text: string) => add('b', root).textContent = text;
  label('体力');
  const hp = bar(root, '#c74747');
  const enemyRow = add('div', root);
  add('b', enemyRow).textContent = '敵';
  const enemy = add('span', enemyRow, 'opacity:.7');
  enemy.textContent = ' ';
  const enemyBar = bar(enemyRow, '#e06666');
  const downRow = add('div', root);
  add('b', downRow).textContent = 'ダウン';
  const downText = add('span', downRow, 'opacity:.7');
  downText.textContent = ' ';
  const downBar = bar(downRow, '#c2a6ff');
  const bellyRow = add('div', root);
  add('b', bellyRow).textContent = '腹';
  const bellyText = add('span', bellyRow, 'opacity:.7');
  bellyText.textContent = ' ';
  const bellyBar = bar(bellyRow, '#ffa154');
  const status = add('div', root);
  const encounter = add('div', root);
  const lock = add('div', root);
  lock.textContent = '→ 画面ロック中（倒すと進める）';
  lock.style.display = 'none';
  const wrist = add('div', root, 'color:#ffdf99');
  wrist.style.display = 'none';
  const grappleRow = add('div', root, 'margin-top:6px;white-space:pre-line');
  grappleRow.style.display = 'none';
  const grappleText = add('div', grappleRow);
  const grappleBar = bar(grappleRow, '#c74747');
  const banner = add('div', root, 'font-size:26px;margin-top:10px');
  banner.style.display = 'none';
  const bannerTitle = add('div', banner);
  const bannerDetail = add('span', banner, 'font-size:15px');
  add('div', root, 'opacity:.55;margin-top:8px').textContent =
    'A/D 移動　J パンチ　K キック　R 復帰　G GOD モード　Esc 一時停止';
  return { hp, enemyRow, enemy, enemyBar, downText, downBar, bellyText, bellyBar,
    status, encounter, lock, wrist, grappleRow, grappleText, grappleBar, banner, bannerTitle, bannerDetail, lastText: '' };
};
const hud = buildHud(hudEl);
const show = (el: HTMLElement, on: boolean) => { el.style.display = on ? '' : 'none'; };
const fillBar = (el: HTMLElement, v: number) => { el.style.width = `${Math.round(v * 100)}%`; };
function renderHud(h: HudView) {
  fillBar(hud.hp, h.hpFill);
  show(hud.enemyRow, h.enemyHpFill > 0);
  hud.enemy.textContent = h.enemyText;
  hud.enemy.style.color = css(h.enemyColor);
  fillBar(hud.enemyBar, h.enemyHpFill);
  hud.downText.textContent = h.downHitsText;
  fillBar(hud.downBar, h.downFill);
  hud.bellyText.textContent = h.bellyHitsText;
  fillBar(hud.bellyBar, h.bellyFill);
  hud.status.textContent = h.statusText;
  hud.status.style.color = css(h.statusColor);
  hud.encounter.textContent = h.encounterText;
  hud.encounter.style.color = css(h.encounterColor);
  show(hud.lock, h.lockVisible);
  hud.lock.style.color = css(h.lockColor);
  show(hud.wrist, h.wristVisible);
  hud.wrist.textContent = h.wristText;
  show(hud.grappleRow, h.grappleVisible);
  hud.grappleText.textContent = h.grappleText;
  hud.grappleRow.style.color = css(h.grappleColor);
  hud.grappleBar.style.background = css(h.grappleFillColor);
  fillBar(hud.grappleBar, h.grappleFill);
  show(hud.banner, h.bannerVisible);
  hud.banner.style.color = css(h.bannerColor);
  hud.bannerTitle.textContent = h.bannerTitle;
  hud.bannerDetail.textContent = h.bannerDetail;
}

// デバッグ用: ?motiondebug で現在のモーションを右上に出す。通常の画面・撮影には出さない。
const motionDebug = opts.has('motiondebug');
const motionEl = document.createElement('div');
Object.assign(motionEl.style, {
  position: 'fixed', right: '8px', top: '8px', zIndex: '6', pointerEvents: 'none',
  font: '12px/1.5 monospace', color: '#b8f0d0', background: 'rgba(8,12,16,.72)',
  padding: '6px 8px', whiteSpace: 'pre', display: motionDebug ? 'block' : 'none',
});
document.body.appendChild(motionEl);
function renderMotionDebug(): void {
  if (!motionDebug) return;
  const g = session.grapple, s = g.session, m = session.mount.s, h = session.haul.s, hp = session.heldPunch;
  const a = animator;
  motionEl.textContent = [
    `彼女 ${a ? AnimState[a.current] : '-'} ${a?.stateTime.toFixed(2) ?? '0.00'}/${a?.stateDuration.toFixed(2) ?? '0.00'}s` +
      (session.stats.isDown ? ` 倒れ=${session.stats.downIsForward ? '前' : '後'}` : '') +
      (g.isGrappled ? ` 拘束=${GrappleKind[s.kind]}` : ''),
    `連撃=${HeldPunchPhase[hp.currentPhase]} ${hp.comboHitsLanded}/${hp.comboHitsTotal}`,
    `馬乗り ${GMBeat[m.stage]} p=${mountProgress(m).toFixed(2)} 拳=${m.punches}　引き起こし ${HaulBeat[h.stage]} p=${(h.duration > 0 ? Math.min(1, h.elapsed / h.duration) : 0).toFixed(2)}`,
    `敵 ${figures.map((f, i) => `#${i} ${f.brain.isAlive ? EnemyPhase[f.brain.phase] : 'Dead'}/${AttackId[f.brain.currentAttack]}`).join(' ')}`,
  ].join('\n');
}

const titleEl = document.createElement('div');
Object.assign(titleEl.style, { position: 'fixed', inset: '0', display: title ? 'grid' : 'none', placeItems: 'center', background: '#0e0f16', color: '#fff3dc', textAlign: 'center', zIndex: '10' });
{
  const inner = document.createElement('div');
  const add = <K extends keyof HTMLElementTagNameMap>(tag: K, cssText: string, text: string): HTMLElementTagNameMap[K] => {
    const el = document.createElement(tag);
    el.style.cssText = cssText;
    el.textContent = text;
    inner.appendChild(el);
    return el;
  };
  add('div', 'font-size:96px', 'MIO');
  add('div', 'font-size:24px;opacity:.85', '何かキーを押して開始');
  add('div', 'font-size:15px;opacity:.7;margin-top:10px', 'A / D または ← / →：移動　J パンチ　K キック');
  add('div', 'font-size:18px;color:#ffeb99;margin-top:8px',
    bestTimeLabel(Number(defaultStorage()?.getItem(bestTimeKeyFor(figures.length)) ?? 0)) ?? '');
  titleEl.appendChild(inner);
}
document.body.appendChild(titleEl);
const pauseEl = document.createElement('div');
Object.assign(pauseEl.style, { position: 'fixed', inset: '0', display: 'none', placeItems: 'center', background: 'rgba(8,9,13,.88)', color: '#fff3dc', fontSize: '56px', zIndex: '9' });
pauseEl.textContent = 'PAUSE（Esc で再開）　←→ 音量　R はじめから　Q 終了';
document.body.appendChild(pauseEl);

// ---------------------------------------------------------------- 毎フレーム
const clock = new THREE.Clock();
// 検証用: __manualFrames を立てると自動の rAF を止め、__game.step(dt) で描画込みの 1 フレームずつ進められる（ペインの rAF が遅いとき用）。
let manualDt: number | null = null;
// 非前面・遮蔽されたウィンドウではブラウザが rAF を 1fps 前後に絞る。そのまま dt を 1/20 で切ると
// ゲームが 20 分の 1 速になり、敵が止まったように見える（実測: 実時間 1 秒でゲーム内 0.05 秒）。
// 溜まった実時間を 1/60 の固定ステップで追いつかせる（上限を超えた分は捨てる）。
const catchUpStep = 1 / 60;
const catchUpMaxSeconds = 1.0;
let catchingUp = false;

/** 直前フレームの顔の可視率（Unity の -facelog 相当）。撮影・QA が読む。 */
const faceLog: Array<{
  held: number; visible: number; inFrame: number;
  facingAngle: number; readable: boolean; blocker: string | null;
}> = [];
function frame() {
  proxyVersion++;
  // SAFETY: 検証用にページ側から立てるフラグ（window に生やしている）。
  if (!(window as { __manualFrames?: boolean }).__manualFrames && !catchingUp) requestAnimationFrame(frame);
  const elapsed = manualDt === null ? clock.getDelta() : null;
  if (elapsed !== null && elapsed > 1 / 20) {
    const steps = Math.floor(Math.min(elapsed, catchUpMaxSeconds) / catchUpStep);
    catchingUp = true;
    try {
      for (let i = 0; i < steps; i++) {
        manualDt = catchUpStep;
        frame();
      }
    } finally {
      manualDt = null;
      catchingUp = false;
    }
    return;
  }
  const raw = manualDt ?? Math.min(elapsed ?? 0, 1 / 20);
  const now = performance.now() / 1000;
  // 3D 音の基準を彼女の位置（Unity 空間）へ。リスナーを原点のままにすると後半のアリーナで音が距離減衰して消える。
  sfx?.setListener({ x: -session.body.position.x, y: session.body.position.y + 1.2, z: session.body.position.z });
  const anyKey = pressed.size > 0;

  if (title && !title.finished) {
    title.update(raw, anyKey);
    titleEl.style.opacity = String(title.alpha);
    if (title.finished) titleEl.style.display = 'none';
  } else {
    pauseMenu.update(now, {
      toggle: tapped('Escape'),
      left: tapped('KeyA', 'ArrowLeft'), right: tapped('KeyD', 'ArrowRight'),
      up: tapped('KeyW', 'ArrowUp'), down: tapped('KeyS', 'ArrowDown'),
      restart: tapped('KeyR'), quit: tapped('KeyQ'),
    });
  }
  pauseEl.style.display = pauseMenu.isPaused ? 'grid' : 'none';

  hitStop.update(raw);
  flash.update(raw);
  flashEl.style.opacity = String(flash.alpha);
  const dt = raw * timeHost.timeScale;
  if (dt > 0) {
    // もがきは J / K と Space。Unity の InputReader.StrugglePressed と同じ組み合わせ。
    // Space を入れ忘れると、掴まれても inputCount が 0 のままで絶対に抜けられない。
    const strike = tapped('KeyJ', 'KeyK', 'Space');
    const hud = session.update(dt, {
      moveX: (down('KeyD', 'ArrowRight') ? 1 : 0) - (down('KeyA', 'ArrowLeft') ? 1 : 0),
      light: tapped('KeyJ'), heavy: tapped('KeyK'),
      struggle: strike, restart: tapped('KeyR'), god: tapped('KeyG'),
      scroll: wheel, unscaledDeltaTime: raw,
    });
    wheel = 0;
    renderHud(hud);
    renderMotionDebug();

    // 見た目へ写す
    // 彼女の姿勢は敵より先に当てる。敵の掴み IK は彼女の骨のワールド位置を狙うので、
    // 前フレームの姿勢のままだと旋回中に手首が前腕から最大 0.2m 遅れた（実測 2026-12-08）。
    // 馬乗りの拳は、従来どおり「前フレームの頭の位置」で測る（当たり判定のタイミングを変えない）。
    const mountHead = playerRig?.Head ? playerRig.Head.node.getWorldPosition(new THREE.Vector3()) : null;
    if (vrm && animator) {
      vrm.scene.position.set(session.body.position.x, session.body.position.y, session.body.position.z);
      vrm.scene.rotation.set(0, session.body.yaw, 0);
      vrm.humanoid.resetNormalizedPose();
      vrm.scene.updateMatrixWorld(true);
      animator.lateUpdate({ time: session.now, deltaTime: dt, unscaledDeltaTime: raw, hitStopActive: false });
      // 速い旋回（掴み直しの 180° など）では、足が床を滑らないよう体を少し浮かせる（見た目のみ）。
      // 姿勢を組む前（モデルの位置）に足すと、遷移ブレンド中の腰の補間に打ち消されるので、最後に足す。
      const lift = animator.visualLift;
      if (lift > 0) {
        vrm.scene.position.y += lift;
        vrm.scene.updateMatrixWorld(true);
      }
    }
    // 彼女の体（敵の掴み・拳が合わせる先）。シーンのワールド位置のまま渡す（敵の骨格も同じ空間に置いてある）。
    // 姿勢を当てたあとの値なので、旋回中でも敵の IK は同じコマの前腕を狙える。
    const wp = (t: { node: THREE.Object3D } | null | undefined) => (t ? t.node.getWorldPosition(new THREE.Vector3()) : null);
    const targetRig = playerRig && playerRig.Ready ? {
      head: wp(playerRig.Head), neck: wp(playerRig.Neck), hips: wp(playerRig.Hips), chest: wp(playerRig.Chest), spine: wp(playerRig.Spine),
      lHand: wp(playerRig.LHand), rHand: wp(playerRig.RHand), lLowerArm: wp(playerRig.LLowerArm), rLowerArm: wp(playerRig.RLowerArm),
      lUpperArm: wp(playerRig.LUpperArm), rUpperArm: wp(playerRig.RUpperArm), lFoot: wp(playerRig.LFoot),
    } : undefined;
    for (const f of figures) {
      f.runner.update(f.brain, { herPos: session.body.position, herForward: session.body.forward, time: session.now, random: 0.5, targetRig, groundMount: session.mount, groundHaul: session.haul, herThreat: session.stats.isDown ? 0.1 : 1 }, dt);
    }
    // 敵の体が動いたので、部品の逆行列のキャッシュを捨てる（bodyProxies）。
    proxyVersion++;
    // 馬乗りの拳の当たり判定: 打つ側の拳（偶数発は右、奇数発は左）から彼女の頭までの距離（Unity の `Vector3.Distance(Fist(LeftPunch), Head)`）。
    const mountFigure = figures.find(f => f.brain === (session.mount.attacker as unknown));
    if (mountFigure && mountHead) {
      const fist = (session.mount.s.punches & 1) !== 0 ? mountFigure.runner.joints.fistL : mountFigure.runner.joints.fistR;
      mountFigure.runner.holder.updateWorldMatrix(true, true);
      session.mountFistDistance = fist.getWorldPosition(new THREE.Vector3()).distanceTo(mountHead);
    } else {
      session.mountFistDistance = null;
    }
    // 姿勢を当てたあと（Unity の LateUpdate と同じ順）に、同じフレームの距離で判定する。
    session.mountStrikeExternal = true;
    session.resolveMountStrike();
    if (vrm && animator) {
      // 羽交い締め: 彼女の腕を拘束役の胸へ押し付ける（Unity の BearHugPose.BracePlayerArm）。
      if (playerRig?.Ready && session.grapple.isGrappled && session.grapple.kind === GrappleKind.BearHug) {
        const holder = figures.find(f => f.brain === session.grapple.session.captor);
        if (holder) {
          const g = session.grapple;
          const waiting = g.frontEscapePoseWeight;
          braceBearHugArms(playerRig, holder.runner.joints.chest, session.body.forward, {
            squeeze: g.squeezePulse,
            struggle: g.strugglePulse + (g.frontEscapeEffort - g.strugglePulse) * waiting,
            yank: g.pullPulse, waiting, height: holder.runner.height,
          });
        }
      }
      // 呼吸（IdlePose の胸の揺れ。姿勢が胸の回転を決めたあとに掛ける）。
      applyBreathing(playerRig?.Chest, session.now);
      face?.update(dt);
      // 伏せの間は髪の重力を強めて床へ散らばらせる（剛性のままだと顔に被さって横顔が見えない）。
      const hairTarget = session.stats.isDown && session.stats.downIsForward ? 1 : 0;
      hairProneBlend = hairProneBlend + Math.sign(hairTarget - hairProneBlend) * Math.min(Math.abs(hairTarget - hairProneBlend), dt * 2);
      setHairProneDrape(vrm, hairProneBlend);
      vrm.update(dt);
      faceSink?.flush();
      // 可動域外の曲がりを監視（プレイヤー＝VRM 正規化ボーン、敵＝プリミティブ骨格）。
      jointWarnings.observeAll([
        ['player', playerRig],
        ...figures.map((f, i) => [`enemy${i}`, f.runner.joints] as const),
      ], session.now);
      // 手首ロックの輪（骨の位置が決まったあとに掛ける）。
      if (playerRig?.Ready && playerRig.LHand && playerRig.RHand) {
        const pose = (t: { node: THREE.Object3D }) => ({ position: t.node.getWorldPosition(new THREE.Vector3()), quaternion: t.node.getWorldQuaternion(new THREE.Quaternion()) });
        wristVisual.update(session.wristLock.isLocked, true, pose(playerRig.LHand), pose(playerRig.RHand));
      } else wristVisual.update(false, false, { position: new THREE.Vector3(), quaternion: new THREE.Quaternion() }, { position: new THREE.Vector3(), quaternion: new THREE.Quaternion() });

      // 接地影（Unity の ContactShadow）。骨は Unity 空間なので x を反転して描画する。
      if (playerRig?.Ready) {
        // UTransform.position は Unity 空間のワールド位置（three.js の Object3D ではない）。
        const u = (t: UTransform | null) => (t ? t.position.clone() : null);
        const bones = {
          hips: u(playerRig.Hips), head: u(playerRig.Head),
          lHand: u(playerRig.LHand), rHand: u(playerRig.RHand),
          lFoot: u(playerRig.LFoot), rFoot: u(playerRig.RFoot),
        };
        const shape = contactShadow.update(bones, dt);
        shadowMesh.visible = shape.visible;
        if (shape.visible) {
          // Unity 空間 (cx, cz) → three.js (-cx, cz)
          shadowMesh.position.set(-shape.cx, 0.014, shape.cz);
          shadowMesh.scale.set(shape.rx * 2, shape.rz * 2, 1);
          (shadowMesh.material as THREE.MeshBasicMaterial).opacity = shape.alpha;
        }
      }
    }
  }
  pressed.clear();

  // カメラ: ThirdPersonCamera の出力（ゲームの数値＝Unity 空間）を three.js のカメラへ写す。
  // シーンの物体は、ゲームの座標をそのまま three.js の座標に置いている（x を反転しない）。カメラも位置はそのまま、向きは「前」と「上」を
  // 四元数の回転で取り出して lookAt する（Unity の LookRotation は +Z が前、three.js のカメラは -Z が前で、四元数をそのまま代入できない）。
  // カメラは −Z 側から +Z を見るので、three.js の右手系では +X が画面の左になる。描画した画像を CSS で左右反転して +X を右へ戻してある。
  const cp = session.cameraRig.position;
  const cq = session.cameraRig.rotation;
  camera.position.copy(cp);
  camera.up.set(0, 1, 0).applyQuaternion(cq);
  camera.lookAt(cp.clone().add(new THREE.Vector3(0, 0, 1).applyQuaternion(cq)));
  camera.fov = session.cameraRig.world.fov?.get() ?? FOV;
  camera.updateProjectionMatrix();
  sun.position.set(cp.x + 2, 4, -3);
  sun.target.position.set(cp.x, 0, 0);
  // マウントパンチ中は固定ショットを保つため、被弾の揺れも足さない（ユーザー指示 2026-12-15）。
  if (!session.mountCamera?.isHolding) shake.apply(camera, now, raw);
  // 手前の敵を透かす（カメラを写したあと、描画の前）。
  {
    const g = session.grapple;
    const camFwd = new THREE.Vector3(0, 0, 1).applyQuaternion(cq);
    const size = renderer.getSize(new THREE.Vector2());
    const captor = (g.captor as unknown) ?? null;
    const faceNow = headPose().position;
    figures.forEach((f, i) => {
      const b = f.brain as unknown;
      const isCaptor = g.isGrappled && captor === b;
      // 引き起こし・馬乗りの相手も「その場面の相手」。透かすと彼女だけが宙に浮いて見える
      // （実測: haul #105〜#140 で敵が全身ゴースト）。
      const isHaul = session.haul.active && (session.haul.attacker as unknown) === b;
      const isMount = session.mount.s.stage >= 2 && (session.mount.attacker as unknown) === b;
      const isHeld = (g.isGrappled && isCaptor) || isHaul || isMount;
      fades[i].update(raw, {
        playerPosition: session.body.position, selfPosition: f.brain.pos, cameraPosition: cp, cameraForward: camFwd,
        project: w => { const d = w.clone().sub(cp).dot(camFwd); const n = w.clone().project(camera); return new THREE.Vector3((n.x + 1) / 2, (n.y + 1) / 2, d); },
        screenWidth: size.x, screenHeight: size.y,
        inMountShot: session.mount.attacker === b && session.mount.s.stage >= 2,
        heldParticipant: isHeld, facePoint: faceNow, proxies: blockers[i].proxies,
      });
    });
  }
  // 顔の可視率を毎フレーム記録する（Unity の -facelog 相当）。
  // 撮影・実プレイ QA が「顔が見えていたか」を数値で判定できるようにする。
  faceLog.length = 0;
  proxyVersion++; // 退避（fades）などで敵の体が変わったあとに測る
  const fr = faceReading();
  const sess = session.grapple.session;
  faceLog.push({
    held: sess.heldSeconds,
    visible: fr.visible,
    inFrame: fr.inFrame,
    facingAngle: fr.facingAngle,
    readable: fr.readable,
    blocker: (fr as { blocker?: string | null }).blocker ?? null,
  });

  renderer.render(scene, camera);
}
frame();

/** いまの画面で、彼女の顔が映っているか（FaceVisibility）。検証用（?game のコンソールから window.__game.faceReading()）。 */
function faceReading() {
  const cp = session.cameraRig.position;
  const cq = session.cameraRig.rotation;
  const probe = makeProbe(cp, cp.clone().add(new THREE.Vector3(0, 0, 1).applyQuaternion(cq)), camera.fov, 0.05);
  return { ...measureFace(probe, headPose(), blockers), size: screenFaceSize(probe, headPose()), lens: lensClearance(cp, blockers) };
}
// ブラウザのコンソール／検証スクリプトから触るための公開口。window に生やしている。
Object.assign(window, { __game: { faceLog, step: (dt = 1 / 60) => { manualDt = dt; try { frame(); } finally { manualDt = null; } }, faceReading, blockers, session, camera, scene, figures, get rig() { return playerRig; }, get animator() { return animator; }, get sfx() { return sfx; }, hitStop, get vrm() { return vrm; }, timeHost } });

