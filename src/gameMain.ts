// ?game: 移植したゲームの本体を動かす入口。GameSession（移植済みの各部を繋いだ世界）を毎フレーム進め、結果を three.js の見た目へ写す。
//   A / D または ← / →: 移動　J: 弱　K: 強　L: 崩し　（掴まれたら J / K / L を連打）　R: 倒れたら復帰　Esc: 一時停止
// 描画: 彼女 = VRM（CharacterAnimator が姿勢を作る）、敵 = プリミティブの骨格（EnemyFigureRunner が姿勢を作る）。
import * as THREE from 'three';
import { type VRM, type VRMHumanBoneName } from '@pixiv/three-vrm';
import { ProceduralRig } from './rig/proceduralRig';
import { sourceFromVrmNodes } from './rig/humanBones';
import { UTransform } from './unity/transform';
import { CharacterAnimator, AnimState } from './rig/characterAnimator';
import { buildEnemyFigure } from './rig/enemyFigure';
import { EnemyFigureRunner } from './game/enemyFigureRunner';
import { JointWarningMonitor } from './rig/jointProbe';
import { WallStage } from './game/grappleSession';
import { AttackId, EnemyPhase } from './game/enemyBrain';
import { HaulBeat } from './game/feel/groundHaul';
import { HeldPunchPhase } from './game/heldBellyPunchDirector';
import { GameSession, WallFaceZ } from './game/gameSession';
import { PunchZone } from './game/playerStats';
import { braceBearHugArms } from './rig/bearHugBrace';
import { StartX } from './game/encounterDirector';
import type { WallPinSite } from './game/wallDirector';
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
import { VrmCharacterSlot } from './game/vrmCharacterSlot';

const opts = LaunchOptions.current;
/** 顔の 5 点のうち 3 点以上が隠れたら「半分以上覆われた」とみなす（可視率 0.4 以下）。 */
const FaceHalfCovered = 0.4;
/** ゲームのログは ?gamelog のときだけ出す（既定のプレイ・撮影のコンソールを汚さない）。 */
const gameLog = (message: string): void => { if (opts.has('gamelog')) console.log(message); };
const FOV = 40; // Unity の Prototype.unity のメインカメラの field of view（壁拘束の間も毎フレーム 40.0 を記録）
const CAM_DISTANCE = 6.4;

// ---------------------------------------------------------------- シーン
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
document.body.appendChild(renderer.domElement);
// カメラは Unity と同じく −Z 側から +Z を見る（壁は +Z 側＝奥）。three.js は右手系なので、そのままだと +X が画面の左になる。画像を左右反転して +X を右へ戻す。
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

// ---------------------------------------------------------------- 壁（アリーナごとに奥へ 1 枚。押さえつけのときにせり上がる）
class VisualWallSite implements WallPinSite {
  readonly mesh: THREE.Mesh;
  private target = 0;
  private current = 0;
  constructor(readonly x: number, readonly faceZ: number = WallFaceZ, readonly name = 'wall') {
    this.mesh = new THREE.Mesh(new THREE.BoxGeometry(9, 3.6, 0.3), new THREE.MeshStandardMaterial({ color: 0x6b6f78, roughness: 0.95 }));
    this.mesh.receiveShadow = true;
    this.mesh.position.set(x, -3.6, faceZ + 0.15);
    scene.add(this.mesh);
  }
  beginRise(): void { this.target = 1; }
  setRise(progress: number): void { this.target = this.current = Math.min(1, Math.max(0, progress)); this.apply(); }
  retractAfterRelease(): void { this.target = 0; }
  /** 引っ込むときはゆっくり戻す。 */
  update(dt: number): void {
    if (this.current > this.target) { this.current = Math.max(this.target, this.current - dt / 0.6); this.apply(); }
  }
  private apply(): void { this.mesh.position.y = -3.6 + 3.6 * this.current; }
}
const wallSites = Array.from({ length: 5 }, (_, k) => new VisualWallSite(StartX + 10 * k));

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
// 敵の背丈（Unity のシーンの敵は 3 体で背丈が違う: Grappler 1.85 / Tools 1.79 / Striker 1.72。壁拘束の拘束役は最も高い敵）。
// 壁カメラの寄せ方（shortT）が拘束役の背丈で変わる。腕の狙い（aimArm）の不具合を直したあとで、顔の読める割合が崩れないことを確認して入れた（REPORT.md の「拘束・膝」）。
const EnemyHeights = [1.85, 1.79, 1.72];

const WallSfxId = {
  impact: SfxId.Impact, stagger: SfxId.Stagger, hurtBelly: SfxId.HurtBelly,
  swing: SfxId.Swing, bodyDrop: SfxId.BodyDrop,
} as const;
/** 音は最初のキー入力のあとに作る（ブラウザの自動再生ポリシー）。GameSession の構築時に sfx の出口が呼ばれるので宣言は前へ置く。 */
let sfx: WebAudioSfx | null = null;
let voicesLoaded = false;

const session = new GameSession({
  launch: opts, camera: beltCamera, sites: wallSites, heightOf: b => EnemyHeights[(b.name.charCodeAt(0) - 65) % EnemyHeights.length],
  project: projectUnity, fov: fovHandle,
  wallSfx: (id, v) => sfx?.play(WallSfxId[id], v),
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
session.wallHead = () => (playerRig?.Head ? playerRig.Head.node.getWorldPosition(new THREE.Vector3()) : null);
session.aspect = () => camera.aspect;
session.enemyChest = brain => {
  const f = figures.find(x => x.brain === brain);
  return f ? f.runner.joints.chest.getWorldPosition(new THREE.Vector3()) : null;
};
session.enemyHead = brain => {
  const f = figures.find(x => x.brain === brain);
  return f ? f.runner.joints.head.getWorldPosition(new THREE.Vector3()) : null;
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

const moveToward = (a: number, b: number, d: number) => (Math.abs(b - a) <= d ? b : a + Math.sign(b - a) * d);

// ---------------------------------------------------------------- 彼女の姿勢が読む拘束の状態（GrappleView）
// PlayerGrapple 自身は、壁の見た目の重み（手首を掴まれて頭上へ・二人がかりで両腕を広げる・三人がかり・投げ捨て）を持たない。
// それらは GrappleSession（段階と重み）と WallDirector（顔の向き・投げ捨ての向き・二人目の登場）にあるので、姿勢が読む形に束ねる。
let armHold = 0;      // 手首を掴まれて頭上へ上がる重み。壁を離れたら 0.25 秒で抜ける（Unity の WallExitSeconds）
let adhereWeight = 0; // 壁の手首固定（Held）に合わせて 0..1（WallAdhereSeconds 0.40）
const wallOverrides: Record<string, () => unknown> = {
  hasWallFace: () => session.wall.hasWallFace,
  wallPinNormal: () => session.wall.wallPinNormal,
  wallFaceZ: () => session.wall.wallFaceZ,
  // Unity の PlayerGrapple.IsWallTransition（壁で Held 以外の間）。これが無いと、壁の座り込み・投げ捨て（poseWallTransition）の姿勢が使われず、汎用の押さえつけの姿勢になる。
  isWallTransition: () => session.grapple.session.isWallTransition,
  // 彼女の姿勢が読む、拘束役の「受け止め」（引き渡しで受け取るとき）と、壁の二人目が入ってくる位置（顔をそちらへ向ける）。
  captorCatch: () => { const c = session.grapple.captor as unknown as { isCatching: boolean; catchImpact: number } | null; return c ? { isCatching: c.isCatching, catchImpact: c.catchImpact } : null; },
  // 姿勢側の host.position は UTransform（Unity 空間、x 反転）なので、敵の位置（ゲームの座標）も toU で揃える。
  // 揃えないと x の差が彼女の位置の 2 倍に膨らみ、振り向きが ±42° のクランプに張り付いて拘束役の側を向く（二人がかりの turned 40）。
  wallEntrantPosition: () => { const e = session.wall.wallEntrant as unknown as { position: THREE.Vector3 } | null; return e ? toU(e.position) : null; },
  wallPhase: () => session.grapple.session.stage,
  wallPhaseProgress: () => session.grapple.session.stageProgress,
  wallSlideWeight: () => session.grapple.session.wallSlideWeight,
  wallSplitPunchLeft: () => session.grapple.session.splitPunchLeft,
  wallSplitFace: () => session.grapple.session.splitFace,
  wallSplitWeight: () => session.grapple.session.splitWeight,
  wallSplitWeightR: () => session.grapple.session.splitWeightR,
  wallGangWeight: () => session.grapple.session.gangWeight,
  wallTossLower: () => session.grapple.session.wallTossLower,
  wallTossSide: () => session.wall.wallTossSide,
  // Unity の PlayerGrapple.WallRestraintWeight は GrappleSession.WallRestraintWeight（Restrain の進行 → Held で 1）そのまま。
  // 握りの重み（Regrip から 1）を渡すと、座り込みの間（Regrip）から腕が頭上へ上がってしまう。
  wallRestraintWeight: () => session.grapple.session.wallRestraintWeight,
  wallAdhereWeight: () => adhereWeight,
  wallEntranceLook: () => session.wall.wallEntranceLook,
  wallEntranceSurprise: () => session.wall.wallEntranceSurprise,
};
const grappleView = new Proxy(session.grapple, {
  get(target, key, receiver) {
    const f = typeof key === 'string' ? wallOverrides[key] : undefined;
    return f ? f() : Reflect.get(target, key, receiver);
  },
});

// ---------------------------------------------------------------- 彼女の姿勢が読む馬乗りの状態（MountView）
/** ゲームの座標 → 姿勢コード（UTransform と同じ Unity 空間。x 反転）。 */
const toU = (v: THREE.Vector3) => new THREE.Vector3(-v.x, v.y, v.z);
function mountView(): MountView | null {
  const c = session.mount;
  if (!c.active || c.s.stage === GMBeat.Idle) return null;
  const st = c.s;
  const att = c.attacker as unknown as { position: THREE.Vector3; yaw: number } | null;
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
    stage: st.stage as unknown as MountView['stage'],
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
    isWallPin: g.isWallPin,
    frontEscapePoseWeight: g.frontEscapePoseWeight,
    frontEscapeEffort: g.frontEscapeEffort,
    wallEntranceSurprise: session.wall.wallEntranceSurprise,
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
    motor: {
      lungeTravel: 0,
      get forward() { return UTransform.of(v.scene).forward; },
      get isAirborne() { return session.motor.isAirborne; },
      get beltFacing() { return session.motor.beltFacing; },
      get laneFacingSign() { return session.motor.laneFacingSign; },
    },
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
  // 被弾の姿勢（折れ・首の反動・グロッキー）を、腹パンの演出と壁の二人がかり・三人がかりから起動する。
  const anim = animator;
  session.heldAnim = {
    playThrowLead: () => anim.playHeldThrowLead(), endThrowLead: () => anim.endHeldThrowLead(), clearGroggy: () => anim.clearHeldGroggy(),
    playBellyPunch: (seconds, fatigue, impact, hold, finalHit, keepGroggy) => anim.playHeldBellyPunch(seconds, fatigue, impact, hold, finalHit, keepGroggy),
    // 意図的に Unity と違う（2026-11-25 の判断）: push はゲームの座標のまま渡し、toU で Unity 空間へ揃えない。
    // 揃えると首の振れが Unity どおり（左右反転）になるが、壁 3 人がかりの顔パンの山で後頭部がカメラを向く
    // （#1401 / #1407、向き 74° → 76°）。readable は 398 → 397/526 で横ばいなので、顔が映る今の向きを残す。
    // 揃える差分: Verify/qa/facepush-toU.patch。背後拘束・レーンの顔パンも同じ経路を通る（影響は未計測）。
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
  const ctx = sfx.ctx as unknown as { decodeAudioData(data: ArrayBuffer): Promise<AudioBuffer> };
  const files: [SfxId, string][] = [
    [SfxId.HurtSmall, `${import.meta.env.BASE_URL}voice/hurt_small.wav`],
    [SfxId.HurtLarge, `${import.meta.env.BASE_URL}voice/hurt_large.wav`],
    [SfxId.HurtBelly, `${import.meta.env.BASE_URL}voice/hurt_belly.wav`],
  ];
  for (const [id, url] of files) {
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const clip = await ctx.decodeAudioData(await res.arrayBuffer());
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
const bar = (v: number, color: string) =>
  `<div style="width:300px;height:8px;background:rgba(255,255,255,.15);border-radius:4px;margin:2px 0"><div style="width:${Math.round(v * 100)}%;height:100%;background:${color};border-radius:4px"></div></div>`;
// 同じ内容なら innerHTML を書き換えない（毎フレームの DOM 再構築を避ける）。
let hudHtml = '';
function renderHud(h: HudView) {
  const grapple = h.grappleVisible
    ? `<div style="margin-top:6px;color:${css(h.grappleColor)};white-space:pre-line">${h.grappleText}</div>${bar(h.grappleFill, css(h.grappleFillColor))}` : '';
  const enemy = h.enemyHpFill > 0
    ? `<b>敵</b> <span style="opacity:.7;color:${css(h.enemyColor)}">${h.enemyText}</span>${bar(h.enemyHpFill, '#e06666')}` : '';
  const wrist = h.wristVisible ? `<div style="color:#ffdf99">${h.wristText}</div>` : '';
  const html =
    `<b>体力</b>${bar(h.hpFill, '#c74747')}` +
    enemy +
    `<b>ダウン</b> <span style="opacity:.7">${h.downHitsText}</span>${bar(h.downFill, '#c2a6ff')}` +
    `<b>腹</b> <span style="opacity:.7">${h.bellyHitsText}</span>${bar(h.bellyFill, '#ffa154')}` +
    `<div style="color:${css(h.statusColor)}">${h.statusText}</div>` +
    `<div style="color:${css(h.encounterColor)}">${h.encounterText}</div>` +
    (h.lockVisible ? `<div style="color:${css(h.lockColor)}">→ 画面ロック中（倒すと進める）</div>` : '') +
    wrist +
    grapple +
    (h.bannerVisible ? `<div style="font-size:26px;color:${css(h.bannerColor)};margin-top:10px">${h.bannerTitle}<br><span style="font-size:15px">${h.bannerDetail}</span></div>` : '') +
    `<div style="opacity:.55;margin-top:8px">A/D 移動　J 弱　K 強　L 崩し　R 復帰　G GOD モード　Esc 一時停止</div>`;
  if (html === hudHtml) return;
  hudHtml = html;
  hudEl.innerHTML = html;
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
    `壁 ${WallStage[s.stage]} p=${s.stageProgress.toFixed(2)}${s.wallSequenceActive ? ' seq' : ''}${s.wallPauseActive ? ' pause' : ''}` +
      ` 二人目=${s.splitStarted ? 'あり' : 'なし'} 連撃=${HeldPunchPhase[hp.currentPhase]} ${hp.comboHitsLanded}/${hp.comboHitsTotal}`,
    `馬乗り ${GMBeat[m.stage]} p=${mountProgress(m).toFixed(2)} 拳=${m.punches}　引き起こし ${HaulBeat[h.stage]} p=${(h.duration > 0 ? Math.min(1, h.elapsed / h.duration) : 0).toFixed(2)}`,
    `敵 ${figures.map((f, i) => `#${i} ${f.brain.isAlive ? EnemyPhase[f.brain.phase] : 'Dead'}/${AttackId[f.brain.currentAttack]}`).join(' ')}`,
  ].join('\n');
}

const titleEl = document.createElement('div');
Object.assign(titleEl.style, { position: 'fixed', inset: '0', display: title ? 'grid' : 'none', placeItems: 'center', background: '#0e0f16', color: '#fff3dc', textAlign: 'center', zIndex: '10' });
titleEl.innerHTML = `<div><div style="font-size:96px">MIO</div><div style="font-size:24px;opacity:.85">何かキーを押して開始</div><div style="font-size:15px;opacity:.7;margin-top:10px">A / D または ← / →：移動　J 弱　K 強　L 崩し</div><div style="font-size:18px;color:#ffeb99;margin-top:8px">${bestTimeLabel(Number(localStorage.getItem('Mio.BestClearSeconds.Normal10.v3') ?? 0)) ?? ''}</div></div>`;
document.body.appendChild(titleEl);
const pauseEl = document.createElement('div');
Object.assign(pauseEl.style, { position: 'fixed', inset: '0', display: 'none', placeItems: 'center', background: 'rgba(8,9,13,.88)', color: '#fff3dc', fontSize: '56px', zIndex: '9' });
pauseEl.textContent = 'PAUSE（Esc で再開）　←→ 音量　R はじめから　Q 終了';
document.body.appendChild(pauseEl);

// ---------------------------------------------------------------- 毎フレーム
const clock = new THREE.Clock();
// 検証用: __manualFrames を立てると自動の rAF を止め、__game.step(dt) で描画込みの 1 フレームずつ進められる（ペインの rAF が遅いとき用）。
let manualDt: number | null = null;

/** 直前フレームの顔の可視率（Unity の -facelog 相当）。撮影・QA が読む。 */
const faceLog: Array<{
  stage: number; held: number; visible: number; inFrame: number;
  facingAngle: number; readable: boolean; blocker: string | null;
}> = [];
function frame() {
  proxyVersion++;
  if (!(window as unknown as { __manualFrames?: boolean }).__manualFrames) requestAnimationFrame(frame);
  const raw = manualDt ?? Math.min(clock.getDelta(), 1 / 20);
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
    // もがきは J / K / L と Space。Unity の InputReader.StrugglePressed と同じ組み合わせ。
    // Space を入れ忘れると、掴まれても inputCount が 0 のままで絶対に抜けられない。
    const strike = tapped('KeyJ', 'KeyK', 'KeyL', 'Space');
    const hud = session.update(dt, {
      moveX: (down('KeyD', 'ArrowRight') ? 1 : 0) - (down('KeyA', 'ArrowLeft') ? 1 : 0),
      light: tapped('KeyJ'), heavy: tapped('KeyK'), brk: tapped('KeyL'),
      struggle: strike, restart: tapped('KeyR'), god: tapped('KeyG'),
      scroll: wheel, unscaledDeltaTime: raw,
    });
    wheel = 0;
    renderHud(hud);
    renderMotionDebug();
    {
      const ws = session.grapple.session;
      armHold = ws.isWall ? ws.wallGripWeight : moveToward(armHold, 0, dt / 0.25);
      adhereWeight = moveToward(adhereWeight, ws.isWall && ws.stage === 8 ? 1 : 0, dt / 0.40);
    }
    for (const w of wallSites) w.update(dt);

    // 見た目へ写す
    // 彼女の体（敵の掴み・拳が合わせる先）。シーンのワールド位置のまま渡す（敵の骨格も同じ空間に置いてある）。
    const wp = (t: { node: THREE.Object3D } | null | undefined) => (t ? t.node.getWorldPosition(new THREE.Vector3()) : null);
    const targetRig = playerRig && playerRig.Ready ? {
      head: wp(playerRig.Head), neck: wp(playerRig.Neck), hips: wp(playerRig.Hips), chest: wp(playerRig.Chest), spine: wp(playerRig.Spine),
      lHand: wp(playerRig.LHand), rHand: wp(playerRig.RHand), lLowerArm: wp(playerRig.LLowerArm), rLowerArm: wp(playerRig.RLowerArm),
      lUpperArm: wp(playerRig.LUpperArm), rUpperArm: wp(playerRig.RUpperArm), lFoot: wp(playerRig.LFoot),
    } : undefined;
    for (const f of figures) {
      f.runner.update(f.brain, { herPos: session.body.position, herForward: session.body.forward, time: session.now, random: 0.5, targetRig, wall: session.wall, groundMount: session.mount, groundHaul: session.haul }, dt);
    }
    // 敵の体が動いたので、部品の逆行列のキャッシュを捨てる（bodyProxies）。
    proxyVersion++;
    // 馬乗りの拳の当たり判定: 打つ側の拳（偶数発は右、奇数発は左）から彼女の頭までの距離（Unity の `Vector3.Distance(Fist(LeftPunch), Head)`）。
    const mountFigure = figures.find(f => f.brain === (session.mount.attacker as unknown));
    if (mountFigure && playerRig?.Head) {
      const fist = (session.mount.s.punches & 1) !== 0 ? mountFigure.runner.joints.fistL : mountFigure.runner.joints.fistR;
      mountFigure.runner.holder.updateWorldMatrix(true, true);
      session.mountFistDistance = fist.getWorldPosition(new THREE.Vector3()).distanceTo(playerRig.Head.node.getWorldPosition(new THREE.Vector3()));
    } else {
      session.mountFistDistance = null;
    }
    // 姿勢を当てたあと（Unity の LateUpdate と同じ順）に、同じフレームの距離で判定する。
    session.mountStrikeExternal = true;
    session.resolveMountStrike();
    if (vrm && animator) {
      vrm.scene.position.set(session.body.position.x, session.body.position.y, session.body.position.z);
      vrm.scene.rotation.set(0, session.body.yaw, 0);
      vrm.humanoid.resetNormalizedPose();
      vrm.scene.updateMatrixWorld(true);
      animator.lateUpdate({ time: session.now, deltaTime: dt, unscaledDeltaTime: raw, hitStopActive: false });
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
  shake.apply(camera, now, raw);
  // 手前の敵を透かす（カメラを写したあと、描画の前）。
  {
    const g = session.grapple;
    const camFwd = new THREE.Vector3(0, 0, 1).applyQuaternion(cq);
    const size = renderer.getSize(new THREE.Vector2());
    const wallPin = g.isGrappled && g.isWallPin;
    const captor = (g.captor as unknown) ?? null;
    const ws = g.session;
    // 透かす前の幾何学的な遮蔽者（alpha を無視して測る。フェードの結果で判定が揺れないように）。
    // 拘束役・殴打役はフェードを止めているが、顔の半分以上（顔の 5 点のうち 3 点以上）を覆っているなら透かす。
    // 1 点に触れただけでは透かさない（拘束中ずっと半透明になり、抱えている画が崩れる）。
    const opaque = blockers.map(b => ({ name: b.name, isActiveAndEnabled: b.isActiveAndEnabled, currentAlpha: 1, proxies: b.proxies }));
    const opaqueFace = playerRig?.Ready
      ? measureFace(makeProbe(cp, cp.clone().add(new THREE.Vector3(0, 0, 1).applyQuaternion(cq)), camera.fov, 0.05), headPose(), opaque)
      : null;
    const faceOccluder = opaqueFace && opaqueFace.visible <= FaceHalfCovered ? opaqueFace.blocker : null;
    figures.forEach((f, i) => {
      const b = f.brain as unknown;
      const isCaptor = g.isGrappled && captor === b;
      const isHeld = g.isGrappled && (isCaptor || ws.assist === b || ws.third === b || session.heldPunch.currentPuncher === b || session.heldPunch.dreadTarget === b);
      fades[i].update(raw, {
        playerPosition: session.body.position, selfPosition: f.brain.pos, cameraPosition: cp, cameraForward: camFwd,
        project: w => { const d = w.clone().sub(cp).dot(camFwd); const n = w.clone().project(camera); return new THREE.Vector3((n.x + 1) / 2, (n.y + 1) / 2, d); },
        screenWidth: size.x, screenHeight: size.y,
        inMountShot: session.mount.attacker === b && session.mount.s.stage >= 2,
        wallShot: wallPin, splitShot: wallPin && ws.isSplitActive && (isCaptor || ws.assist === b || ws.third === b),
        isWallCaptor: wallPin && isCaptor, wallCaptorPosition: wallPin && captor ? (captor as { pos: THREE.Vector3 }).pos : null,
        heldParticipant: isHeld,
        faceOccluder: faceOccluder !== null && faceOccluder === f.brain.name,
      });
    });
  }
  // 顔の可視率を毎フレーム記録する（Unity の -facelog 相当）。
  // 撮影・実プレイ QA が「顔が見えていたか」を数値で判定できるようにする。
  // RequiredRatio との比較は呼び出し側（テスト・撮影スクリプト）が行う。
  faceLog.length = 0;
  proxyVersion++; // 退避（fades）などで敵の体が変わったあとに測る
  const fr = faceReading();
  const sess = session.grapple.session;
  faceLog.push({
    stage: sess.stage,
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
(window as unknown as Record<string, unknown>).__game = { faceLog, step: (dt = 1 / 60) => { manualDt = dt; try { frame(); } finally { manualDt = null; } }, faceReading, blockers, session, camera, scene, figures, get rig() { return playerRig; }, get animator() { return animator; }, get sfx() { return sfx; }, hitStop, get vrm() { return vrm; }, timeHost };

