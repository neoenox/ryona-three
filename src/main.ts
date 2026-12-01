import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRM, VRMLoaderPlugin, VRMUtils, VRMHumanBoneName } from '@pixiv/three-vrm';
import { worldPos } from './ik';
import { ProceduralRig } from './rig/proceduralRig';
import { sourceFromVrmNodes } from './rig/humanBones';
import { UTransform } from './unity/transform';
import { Vec as UVec, add, angleAxis as uAngleAxis, cross as uCross, lookRotation, mul, qMul as uMul, slerp as uSlerp, v3 } from './unity/math';
import { AnimState, CharacterAnimator, GrappleView } from './rig/characterAnimator';
import { WallHandGap, solveOverheadArms as solveOverheadArmsPort } from './rig/overheadArms';
import { PlayerStats, PunchZone } from './game/playerStats';
import { EnemyFigure } from './enemy';
import { FACE_MODES, FaceMode, FaceWeights, CHANNELS, faceWeights, Channel } from './face';
import { AttackLibrary, CombatConstants as C, BodyPart, CombatState, GrappleKind } from './core';
import { WallStage } from './game/grappleSession';
import { Mathf } from './game/mathf';
import { LaunchOptions } from './game/launchOptions';
import { RyonaConfig } from './game/config/ryonaConfig';
import { START, START_YAW, WallHit, WallSequence } from './game/wallSequence';
import { PlayerGrapple } from './game/playerGrapple';
import { PlayerMotor } from './game/playerMotor';
import { WallDirectorAdapter } from './game/wallDirectorAdapter';
import { EnemyBrain, type EnemyWorld } from './game/enemyBrain';
import { buildEnemyFigure } from './rig/enemyFigure';
import { EnemyFigureRunner } from './game/enemyFigureRunner';
import { EnemyRole, AttackData, AttackKind } from './core';

// ---------------------------------------------------------------- 起動オプション（Unity の -flag に当たる。?loop&cam=1 のように URL で渡す）
const opts = LaunchOptions.current;
/** 体の姿勢を移植した CharacterAnimator（PoseGrabbed / PoseDown ...）で組む。 */
const ANIM_POSE = opts.has('animpose');
/** WallSequence（簡易版）の代わりに WallDirector（移植版）を ?walladapter で使う。既定は従来のまま。 */
const WALL_ADAPTER = opts.has('walladapter');
const cfg = () => RyonaConfig.instance;
/** Unity の -wallhandgap（0.03〜0.15、既定 0.075）。 */
const WALL_HAND_GAP = Mathf.clamp(opts.tryFloat('wallhandgap') ?? 0.075, 0.03, 0.15);
const TIME_SCALE = Mathf.clamp(opts.tryFloat('speed') ?? 1, 0.05, 4);
const LOOP = opts.has('loop');

// ---------------------------------------------------------------- scene
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x2a2d33);

const camera = new THREE.PerspectiveCamera(32, innerWidth / innerHeight, 0.05, 50);
addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
});

scene.add(new THREE.HemisphereLight(0xdfe6ff, 0x404048, 1.2));
const sun = new THREE.DirectionalLight(0xffffff, 1.8);
sun.position.set(1.5, 3, 2.5);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -2.5; sun.shadow.camera.right = 2.5;
sun.shadow.camera.top = 2.4; sun.shadow.camera.bottom = -0.2;
sun.shadow.bias = -0.0005;
sun.shadow.normalBias = 0.02;
scene.add(sun);

// 壁（彼女の背中側, z = WALL_Z）と床
const WALL_Z = -0.17;
const wall = new THREE.Mesh(new THREE.BoxGeometry(8, 3.2, 0.2), new THREE.MeshStandardMaterial({ color: 0x6b6f78, roughness: 0.95 }));
wall.position.set(0, 1.6, WALL_Z - 0.1);
wall.receiveShadow = true;
scene.add(wall);
const floor = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), new THREE.MeshStandardMaterial({ color: 0x3b3e45, roughness: 1 }));
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
scene.add(floor);

// ---------------------------------------------------------------- state
let vrm: VRM | null = null;
/** 移植した ProceduralRig（腕の IK・掌・指）。VRM を読み込んだあとに作る。 */
let rig: ProceduralRig | null = null;
const wallSequence = new WallSequence();
/** ?walladapter のときは WallDirector（移植版）を WallSequence 互換 API で包んで使う。既定は従来の WallSequence。 */
let wallAdapter: WallDirectorAdapter<any> | null = null;
const seq: WallSequence | WallDirectorAdapter<any> = wallSequence;
/** main の各所が読む現在の WallSequence / WallDirectorAdapter。 */
let activeSeq: WallSequence | WallDirectorAdapter<any> = seq;
const enemies = {
  captor: new EnemyFigure('拘束役'),
  assist: new EnemyFigure('二体目'),
};
scene.add(enemies.captor.root, enemies.assist.root);

/** ?walladapter 用: EnemyBrain を WallDirector の敵として組み立てる。 */
const adapterFigures: { brain: EnemyBrain; runner: EnemyFigureRunner }[] = [];
let adapterTime = 0;
if (WALL_ADAPTER) {
  enemies.captor.root.visible = enemies.assist.root.visible = false;
  const statsA = new PlayerStats<EnemyBrain>();
  const bodyA = {
    position: new THREE.Vector3(START.x, 0, START.z),
    yaw: START_YAW,
    faceTowards(d: THREE.Vector3) { if (d.lengthSq() > 1e-6) bodyA.yaw = Math.atan2(d.x, d.z); },
  };
  const grappleA = new PlayerGrapple<EnemyBrain>(statsA, bodyA, { AnkleStandoff: 0.85, AnkleLimitSeconds: 1.6, AnkleMashInputs: 8 });
  const motorA = new PlayerMotor(statsA);
  const site: import('./game/wallDirector').WallPinSite = {
    faceZ: WALL_Z, x: 0, name: 'wall',
    beginRise() {}, setRise() {}, retractAfterRelease() {},
  };
  const world: EnemyWorld<EnemyBrain> = {
    target: {
      get position() { return grappleA.body.position; },
      get forward() { return new THREE.Vector3(Math.sin(grappleA.body.yaw), 0, Math.cos(grappleA.body.yaw)); },
    },
    player: statsA, grapple: grappleA, group: null,
    time: () => adapterTime,
    random: Math.random,
    wall: null,
    punchTarget: zone => bodyA.position.clone().add(new THREE.Vector3(0, zone === PunchZone.Face ? 1.35 : 0.95, 0)),
    log: opts.has('walllog') ? m => console.log(m) : undefined,
  };
  const roles = [EnemyRole.Grappler, EnemyRole.Tools, EnemyRole.Striker];
  for (let i = 0; i < 3; i++) {
    const brain = new EnemyBrain(world, RyonaConfig.instance.Enemy, null);
    brain.name = ['拘束役', '二体目', '三体目'][i];
    brain.role = roles[i];
    // 壁の二体目・三人目は持ち場（彼女の右側）へ歩いて来られる位置から始める。
    const spots = [
      new THREE.Vector3(START.x + 0.55, 0, START.z + 0.45),
      new THREE.Vector3(START.x - 1.2, 0, START.z + 0.5),
      new THREE.Vector3(START.x - 2.0, 0, START.z + 0.5),
    ];
    brain.place(spots[i], 0);
    const built = buildEnemyFigure(brain.role, 1.75);
    const runner = new EnemyFigureRunner(built.joints, 1.75);
    scene.add(runner.holder);
    runner.holder.traverse(o => { o.castShadow = true; });
    adapterFigures.push({ brain, runner });
  }
  const brains = adapterFigures.map(f => f.brain);
  wallAdapter = new WallDirectorAdapter<EnemyBrain>({
    grapple: grappleA, stats: statsA, motor: motorA, site,
    startPosition: new THREE.Vector3(START.x, 0, START.z), startYaw: START_YAW,
    pinSpot: new THREE.Vector3(0, 0, 0), pinYaw: 0,
    wallNormal: new THREE.Vector3(0, 0, 1), faceZ: WALL_Z,
    captor: brains[0], assist: brains[1],
    env: {
      enemies: () => brains, sites: [site],
      motor: { laneZ: 0, setLaneZOverride() {}, clearLaneZOverride() {}, snapToLaneFacing() {} },
      forcedTossForward: null, random: Math.random,
      sfx: () => {}, // 音は main 側の演出で出す
    },
  });
  world.wall = wallAdapter.director;
  world.beginWallPin = (captor, spot, yaw, normal, faceZ, s) => wallAdapter!.director.beginWallPin(captor, spot, yaw, normal, faceZ, s);
  // seq は const なので、アダプタを差し込むための可変参照を別途持つ。
  wallAdapter.start();
  activeSeq = wallAdapter;
}

let faceMode: FaceMode = 'neutral';
const manual: FaceWeights = Object.fromEntries(CHANNELS.map(c => [c, 0])) as FaceWeights;
let sway = !opts.has('nosway');
let paused = opts.has('paused');
let painHit = 0;         // 被弾の表情の濃さ（0-1）
let painHitAge = 99;
let blinkTimer = 2.5, blinkT = -1;
let time = 0;
let camIndex = Mathf.clamp(opts.tryInt('cam') ?? 0, 0, 3);
let doneAge = 0;

// Unity の CharacterAnimator.OverheadArms と同じ値
const WALL_STICK_HEIGHT = 1.62;
const HAND_HALF = 0.08;
const WALL_HAND_TILT = 12; // 度

// 斜め前（既定）・横寄り・顔アップ。いずれも彼女の顔へ注視点を置く。
const CAMS = [
  { name: '斜め前（既定）', pos: new THREE.Vector3(0.7, 1.95, 2.55), look: new THREE.Vector3(0.0, 1.12, 0.2) },
  { name: '横寄り', pos: new THREE.Vector3(1.7, 1.5, 1.9), look: new THREE.Vector3(0.0, 1.15, 0.2) },
  { name: '顔アップ', pos: new THREE.Vector3(0.5, 1.4, 1.0), look: new THREE.Vector3(0.0, 1.4, 0.0) },
  { name: '横（?lab）', pos: new THREE.Vector3(0.0, 1.15, 3.6), look: new THREE.Vector3(0.0, 0.88, 0.0) },
];
/**
 * 壁を離れたあと（投げ捨て・ダウン）は、彼女が画面から出ないよう横へ追う（Unity の ThirdPersonCamera の BeltMode: X 軸に沿ってだけ追う）。
 * 壁の間は追わない（動かさないほうが顔が読める）。
 */
let camFollowX = 0;
/**
 * 倒れているあいだの構え（0..1）。Unity の Camera.DownPivotHeight / DownDistanceScale / DownBlendSeconds:
 * 寝ている体が画面の下端で切れないよう、見る高さを腰まで下げて少し寄る。
 */
let camDown = 0;
/** 倒れたときに引く倍率。Unity の基準は 5.2m 離れていて DownDistanceScale = 0.85（寄る）だが、この試作は約 2.5m と近く、寝た体（1.7m）がカメラの下に入るので引く。 */
const DOWN_PULLBACK = 1.7;
function applyCamera(shake = new THREE.Vector3()) {
  const c = CAMS[camIndex];
  const K = cfg().Camera;
  const d = Mathf.smoothStep(0, 1, camDown);
  const her = activeSeq.herPosition;
  // 通常は彼女の顔を見る。倒れたら、寝た体の中心（腰の高さ DownPivotHeight、向いた側へ 0.8m）を見る。
  const bodyZ = her.z + (activeSeq.stats.downIsForward ? 1 : -1) * 0.8;
  const look = new THREE.Vector3(
    c.look.x + camFollowX,
    Mathf.lerp(c.look.y, K.DownPivotHeight, d),
    Mathf.lerp(c.look.z, bodyZ, d));
  const pos = new THREE.Vector3(c.pos.x + camFollowX, c.pos.y, c.pos.z);
  pos.sub(new THREE.Vector3(c.look.x + camFollowX, c.look.y, c.look.z)).multiplyScalar(Mathf.lerp(1, DOWN_PULLBACK, d)).add(look);
  camera.position.copy(pos).add(shake);
  camera.lookAt(look);
}
applyCamera();

// ---------------------------------------------------------------- load
const loader = new GLTFLoader();
loader.register(parser => new VRMLoaderPlugin(parser));
loader.load(`${import.meta.env.BASE_URL}mio_v1.vrm`, gltf => {
  const v = gltf.userData.vrm as VRM;
  VRMUtils.removeUnnecessaryVertices(gltf.scene);
  VRMUtils.combineSkeletons(gltf.scene);
  v.scene.traverse(o => { o.frustumCulled = false; o.castShadow = true; });
  scene.add(v.scene);
  vrm = v;
  rig = new ProceduralRig(UTransform.of(v.scene), sourceFromVrmNodes(name => v.humanoid.getNormalizedBoneNode(name as VRMHumanBoneName)));
  if (LAB) startLab(v);
  findDirectShapes(v);
  document.getElementById('loading')!.remove();
  console.log('[spike] VRM loaded', v.meta, 'springJoints=', v.springBoneManager?.joints.size,
    'directShapes=', directShapes.map(d => d.name));
}, undefined, e => {
  document.getElementById('loading')!.textContent = 'VRM の読み込みに失敗: ' + e;
});

// 直接のブレンドシェイプ（Expression に割り当てられていないもの）
const DIRECT_NAMES = ['Fcl_EYE_Angry', 'Fcl_BRW_Angry', 'Fcl_BRW_Sorrow'] as const;
const directShapes: { name: string; mesh: THREE.Mesh; index: number }[] = [];
function findDirectShapes(v: VRM) {
  v.scene.traverse(o => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !m.morphTargetDictionary) return;
    for (const n of DIRECT_NAMES) {
      const i = m.morphTargetDictionary[n];
      if (i !== undefined) directShapes.push({ name: n, mesh: m, index: i });
    }
  });
}

// ---------------------------------------------------------------- 被弾の演出（Unity の CombatFeel: ヒットストップ・カメラの揺れ）
const fx = {
  /** 腹パンで折れた状態。peak まで attack 秒、hold 秒保ち、release 秒で戻る。 */
  fold: { age: 99, from: 0, peak: 0, release: 0.5 },
  fold_value: 0,
  hitStop: 0,
  shakeAge: 99,
  shakeAmp: 0,
};
const FOLD_ATTACK = 0.08, FOLD_HOLD = 0.12;
const smooth = (x: number) => Mathf.smoothStep(0, 1, x);

function foldNow(): number {
  const f = fx.fold;
  if (f.age < FOLD_ATTACK) return Mathf.lerp(f.from, f.peak, smooth(f.age / FOLD_ATTACK));
  if (f.age < FOLD_ATTACK + FOLD_HOLD) return f.peak;
  return f.peak * (1 - smooth((f.age - FOLD_ATTACK - FOLD_HOLD) / f.release));
}

function onWallHit(h: WallHit) {
  const F = cfg().Feel;
  // 折れの深さは impact（序盤 0.85 → 締め 1.7）。後半（疲労）ほど戻りが遅い。
  fx.fold = { age: 0, from: fx.fold_value, peak: Math.min(1.5, h.impact * 0.9), release: h.interval * 0.9 + 0.2 * h.fatigue };
  painHitAge = 0;
  // 移植した姿勢（?animpose）では、腹パンの折れは HeldPunch が受ける（重さ・疲労・戻りの長さ）
  wallAnim?.playHeldBellyPunch(Math.max(0.46, h.interval * 0.9 + 0.2 * h.fatigue + 0.2), h.fatigue, h.impact, 0.14, h.finisher);
  fx.hitStop = F.ReceivedHitStop * (h.finisher ? F.HeavyHitStopScale : 1);
  fx.shakeAge = 0;
  fx.shakeAmp = F.ReceivedShake * (h.finisher ? F.HeavyShakeScale : 1);
}
activeSeq.onHit = onWallHit;
activeSeq.onToss = () => {
  // 投げ捨てられる（Unity: 風切り音のあと着地まで飛ぶ）。重い一撃と同じ揺れとヒットストップ。
  const F = cfg().Feel;
  painHitAge = 0;
  fx.hitStop = F.ReceivedHitStop * F.HeavyHitStopScale;
  fx.shakeAge = 0;
  fx.shakeAmp = F.ReceivedShake * F.HeavyShakeScale;
};
activeSeq.onStage = stage => {
  if (stage === WallStage.Slam) {
    // 壁へ叩きつけられる（Unity: 打撃＋のけぞり＋腹の声）
    painHitAge = 0;
    fx.hitStop = cfg().Feel.ReceivedHitStop;
    fx.shakeAge = 0;
    fx.shakeAmp = cfg().Feel.ReceivedShake;
  }
};

function shakeOffset(): THREE.Vector3 {
  const F = cfg().Feel;
  if (fx.shakeAge >= F.ReceivedShakeSeconds) return new THREE.Vector3();
  const k = 1 - fx.shakeAge / F.ReceivedShakeSeconds;
  const a = fx.shakeAmp * k * k;
  return new THREE.Vector3(Math.sin(fx.shakeAge * 90), Math.cos(fx.shakeAge * 73), Math.sin(fx.shakeAge * 61 + 1)).multiplyScalar(a);
}

// ---------------------------------------------------------------- pose
const bone = (n: VRMHumanBoneName) => vrm!.humanoid.getNormalizedBoneNode(n)!;
let legLen: [number, number] | null = null;

/** 彼女の位置と向き。壁の間は段階から、投げ捨てからは PlayerMotor（放物線・レーン）が決める（どちらも WallSequence が持つ）。 */
function placeHer(): THREE.Vector3 {
  const p = activeSeq.herPosition;
  const pos = new THREE.Vector3(p.x, p.y, p.z);
  vrm!.scene.position.copy(pos);
  vrm!.scene.rotation.set(0, activeSeq.herYaw, 0);
  return pos;
}

/** 倒れる・起き上がる姿勢の進み具合 0..1（0 = 立っている、1 = 床に寝ている）。Unity の DownFallSeconds = 0.95 秒、起き上がりは 0.8 秒。 */
const DOWN_FALL_SECONDS = 0.95;
function lyingAmount(): number {
  const st = activeSeq.stats;
  if (!st.isDown) return 0;
  if (st.isGettingUp) return smooth(st.downRemaining / 0.8); // 起き上がり: 寝ている → 立つ
  return smooth(activeSeq.downAge / DOWN_FALL_SECONDS);
}

/**
 * 倒れた姿勢。体全体を足元の軸で寝かせる（後ろへ倒れるなら仰向け、前へ崩れるならうつ伏せ）。
 * Unity の CharacterAnimator.PoseDown（約 700 行）の代わりの簡易版: 関節ごとの崩れ方は作らず、剛体として回すだけ。
 */
function applyLying(amount: number): void {
  if (amount <= 0) return;
  const forward = activeSeq.stats.downIsForward;
  // X 軸まわりに +a で頭が +Z（前）へ、-a で後ろへ倒れる
  vrm!.scene.rotation.x = (forward ? 1 : -1) * (Math.PI / 2) * amount;
  vrm!.scene.position.y += 0.13 * amount; // 軸が足元なので、体の厚みぶん床から持ち上げる
}

function poseBody(dt: number) {
  if (ANIM_POSE) { poseBodyPort(dt); return; }
  const v = vrm!;
  const s = activeSeq.session;
  v.humanoid.resetNormalizedPose();
  const root = placeHer();
  v.scene.updateMatrixWorld(true);

  if (!legLen) {
    const l1 = worldPos(bone('leftUpperLeg')).distanceTo(worldPos(bone('leftLowerLeg')));
    const l2 = worldPos(bone('leftLowerLeg')).distanceTo(worldPos(bone('leftFoot')));
    legLen = [l1, l2];
  }

  const fold = fx.fold_value;
  const held = s.stage === WallStage.Held;
  const swayW = sway && held ? 1 : 0;
  const slide = s.wallSlideWeight; // 壁に沿ってずり落ちる（Lean → Regrip）
  const s1 = Math.sin(time * 2.3), s2 = Math.sin(time * 3.7 + 1.1);

  // 膝: 被弾（fold）とずり落ち（slide）で曲がる。足が床に残るよう、脚の長さから腰の下がりを求める。
  const thigh = 0.10 + 0.18 * fold + 0.55 * slide;
  const knee = 0.20 + 0.32 * fold + 0.95 * slide;
  const [L1, L2] = legLen;
  const drop = L1 + L2 - L1 * Math.cos(thigh) - L2 * Math.cos(knee - thigh);

  const hips = bone('hips');
  hips.position.y += -drop;
  hips.position.z += -0.035 * fold - 0.03 * slide;
  hips.position.x += 0.02 * s1 * swayW;
  hips.rotation.y = 0.10 * s1 * swayW;
  hips.rotation.z = 0.04 * s2 * swayW;

  // 上体を前へ折る（spine → chest → upperChest → neck → head へ分けて配る）。ずり落ちるときは壁へもたれて少し反る。
  bone('spine').rotation.x = 0.30 * fold - 0.06 * slide;
  bone('chest').rotation.x = 0.22 * fold - 0.05 * s2 * swayW * 0.4 - 0.05 * slide;
  const uc = v.humanoid.getNormalizedBoneNode('upperChest');
  if (uc) uc.rotation.x = 0.10 * fold;
  bone('chest').rotation.y = -0.12 * s1 * swayW;
  // 首と頭は起こし返す（前へ倒すと前髪が顔に落ちて表情が読めない。撮って確認済み）。
  bone('neck').rotation.x = -0.06 * fold;
  // 顔はカメラ（+X 寄り）へ少し向けておく。もがきで左右へ振る。
  bone('head').rotation.x = -0.22 * fold - 0.04;
  bone('head').rotation.y = 0.18 + 0.10 * s2 * swayW;
  bone('head').rotation.z = -0.06 * s1 * swayW;

  for (const side of ['left', 'right'] as const) {
    bone(`${side}UpperLeg`).rotation.x = -thigh;
    bone(`${side}LowerLeg`).rotation.x = knee;
    bone(`${side}Foot`).rotation.x = -0.10 - 0.14 * fold - 0.10 * slide;
  }

  // 腕の初期姿勢（下ろした腕）。ここから IK の重みで頭上へブレンドする。
  bone('leftUpperArm').rotation.z = -1.25;
  bone('rightUpperArm').rotation.z = 1.25;
  bone('leftLowerArm').rotation.y = 0.2;
  bone('rightLowerArm').rotation.y = -0.2;

  v.scene.updateMatrixWorld(true);
  solveOverheadArms(root, dt);

  // 倒れているあいだは、腕・脚まで解いたあとに体ごと寝かせる（IK は立った姿勢のまま解くので、剛体として回して矛盾しない）。
  applyLying(lyingAmount());
  v.scene.updateMatrixWorld(true);
}

/** 壁の腕 IK は、移植した solveOverheadArms（src/rig/overheadArms.ts）に任せる。重みは GrappleSession が決める。 */
let armHold = 0; // 手首を掴まれて頭上へ上がる重み。壁を離れたら 0.25 秒で抜ける（Unity の WallExitSeconds）
WallHandGap.value = WALL_HAND_GAP;
const wallView: GrappleView = {
  get isGrappled() { return activeSeq.session.isWall; }, isHandingOff: false, kind: GrappleKind.Pin, pushPulse: 0, captor: null,
  get wallPinWeight() { return activeSeq.session.isWall ? activeSeq.session.wallRestraintWeight : 0; },
  get isWallPin() { return activeSeq.session.isWall; }, hasWallFace: true, wallPinNormal: v3(0, 0, 1), wallFaceZ: WALL_Z,
  get isWallTransition() { return activeSeq.session.isWallTransition; },
  get wallPhaseProgress() { return activeSeq.session.stageProgress; },
  get wallSlideWeight() { return activeSeq.session.wallSlideWeight; },
  get wallSplitPunchLeft() { return activeSeq.session.splitPunchLeft; },
  get wallSplitFace() { return activeSeq.session.splitFace; },
  get wallSplitWeight() { return activeSeq.session.splitWeight; },
  get wallSplitWeightR() { return activeSeq.session.splitWeightR; },
  get wallGangWeight() { return activeSeq.session.gangWeight; },
  get wallRestraintWeight() { return armHold; },
  get wallAdhereWeight() { return activeSeq.adhereWeight; },
  get wallPhase() { return activeSeq.session.stage; },
  get wallTossLower() { return activeSeq.session.wallTossLower; },
  get wallTossSide() { return activeSeq.tossSide; },
};
/**
 * 移植した CharacterAnimator で体を組む（?animpose）。状態は PlayerStats（ダウン・起き上がり）と GrappleView（壁の拘束）から決まる。
 * 手書きの膝・背骨の代わりに PoseGrabbed（壁の運搬・押さえつけ・腹パンの折れ）と PoseDown / PoseGetUp が動く。
 */
let wallAnim: CharacterAnimator | null = null;
const wallMotor = {
  lungeTravel: 0,
  get forward() { return UTransform.of(vrm!.scene).forward; },
  get isAirborne() { return activeSeq.motor.isAirborne; },
  beltFacing: false, laneFacingSign: 1,
};
function poseBodyPort(dt: number) {
  const v = vrm!;
  placeHer();
  const s = activeSeq.session;
  armHold = s.isWall ? s.wallGripWeight : Mathf.moveTowards(armHold, 0, dt / 0.25);
  if (!wallAnim) {
    wallAnim = new CharacterAnimator({
      rig: rig!, model: UTransform.of(v.scene), stats: activeSeq.stats, motor: wallMotor, grapple: wallView,
      cameraPosition: () => new THREE.Vector3(-camera.position.x, camera.position.y, camera.position.z),
    });
    wallAnim.teleported();
  }
  v.humanoid.resetNormalizedPose();
  v.scene.updateMatrixWorld(true);
  const stopped = fx.hitStop > 0;
  wallAnim.lateUpdate({ time, deltaTime: stopped ? 0 : dt, unscaledDeltaTime: dt, hitStopActive: stopped });
  v.scene.updateMatrixWorld(true);
}

function solveOverheadArms(_root: THREE.Vector3, dt: number) {
  const s = activeSeq.session;
  armHold = s.isWall ? s.wallGripWeight : Mathf.moveTowards(armHold, 0, dt / 0.25);
  solveOverheadArmsPort({ rig: rig!, model: UTransform.of(vrm!.scene), grapple: wallView });
}

/** three.js ⇄ Unity 空間（x を反転）。位置・向きのどちらにも使える。 */
const U = (v: THREE.Vector3) => new THREE.Vector3(-v.x, v.y, v.z);

// ---------------------------------------------------------------- 敵の立ち位置（拘束役は壁際へ詰め、二体目は横から来て、二人は正面側に立つ）
function placeEnemies(dt = 1 / 60) {
  if (wallAdapter && adapterFigures.length) {
    // ?walladapter: 敵の位置・姿勢は EnemyBrain と EnemyFigureRunner が持つ。
    // 彼女のワールド骨を targetRig として渡し、手首・拳を合わせる（?game と同じ結線）。
    const wp = (t: { node: THREE.Object3D } | null | undefined) => (t ? t.node.getWorldPosition(new THREE.Vector3()) : null);
    const targetRig = rig && rig.Ready ? {
      head: wp(rig.Head), neck: wp(rig.Neck), hips: wp(rig.Hips), chest: wp(rig.Chest), spine: wp(rig.Spine),
      lHand: wp(rig.LHand), rHand: wp(rig.RHand), lLowerArm: wp(rig.LLowerArm), rLowerArm: wp(rig.RLowerArm),
      lUpperArm: wp(rig.LUpperArm), rUpperArm: wp(rig.RUpperArm), lFoot: wp(rig.LFoot),
    } : undefined;
    const g = wallAdapter.grapple;
    const herForward = new THREE.Vector3(Math.sin(g.body.yaw), 0, Math.cos(g.body.yaw));
    for (const f of adapterFigures) {
      f.runner.update(f.brain, {
        herPos: g.body.position, herForward, time: adapterTime, random: 0.5,
        targetRig, wall: wallAdapter.director, cameraOnRight: true,
      }, dt);
    }
    return;
  }
  const s = activeSeq.session;
  const her = vrm!.scene.position;
  const belly = worldPos(bone('spine')).add(new THREE.Vector3(0, 0.02, 0.13));
  const handL = worldPos(bone('leftHand')), handR = worldPos(bone('rightHand'));
  const facing = new THREE.Vector3(her.x, 0, her.z);

  // 拘束役: 掴んだ位置から壁際（wallCaptorTravel）へ詰め、二人がかりでは彼女の左前へ回り込む
  // 拘束役は彼女の左前（カメラ側）に最初から立ち、右手で彼女の左手首を持つ（Unity と同じ持ち方）。
  // 正面に立つと顔が隠れるし、途中で右から左へ回り込むと一瞬カメラの前を横切る（実測: 可視率 0%）。
  const grabSpot = new THREE.Vector3(START.x + 0.55, 0, START.z + 0.45);
  const pinSpot = new THREE.Vector3(her.x + C.WallSplitStandGap, 0, 0.58);
  const cap = grabSpot.clone().lerp(pinSpot, s.wallCaptorTravel);
  cap.z = Mathf.lerp(cap.z, her.z + C.WallSplitStandFront, s.splitWeight);

  // 二体目: 横で待ち、Held になったら彼女の右前へ歩いて来る
  const waitSpot = new THREE.Vector3(-1.9, 0, 1.3);
  const standSpot = new THREE.Vector3(her.x - C.WallSplitStandGap, 0, her.z + C.WallSplitStandFront);
  const arrive = s.splitStarted ? smooth(s.splitAssistAge / 1.6) : 0;
  const ast = waitSpot.clone().lerp(standSpot, arrive);

  if (!s.isWall) {
    // 投げ捨てたあと: 二人は持ち場に立ったまま、飛んでいく彼女を目で追う（手は離す）
    cap.set(C.WallSplitStandGap, 0, C.WallSplitStandFront);
    ast.set(-C.WallSplitStandGap, 0, C.WallSplitStandFront);
  }
  enemies.captor.update(time, {
    x: cap.x, z: cap.z, facing, hold: s.isWall ? handL : null, belly,
    punch: activeSeq.strikeOf(activeSeq.captor),
  });
  enemies.assist.update(time, {
    x: ast.x, z: ast.z, facing,
    hold: s.isWall && s.splitReady ? handR : null, belly,
    punch: activeSeq.strikeOf(activeSeq.assist),
  });
}

// ---------------------------------------------------------------- face
function updateFace(dt: number) {
  const v = vrm!;
  // まばたき（Unity: 2.6〜5.2 秒ごと、0.16 秒）
  blinkTimer -= dt;
  if (blinkTimer <= 0 && blinkT < 0) { blinkT = 0; blinkTimer = 2.6 + Math.random() * 2.6; }
  let blink = 0;
  if (blinkT >= 0) {
    blinkT += dt;
    const u = blinkT / 0.16;
    blink = u < 0.5 ? u * 2 : 2 - u * 2;
    if (blinkT >= 0.16) blinkT = -1;
  }

  // 被弾の表情は 0.6 秒保ってから 1 秒で抜ける
  painHitAge += dt;
  painHit = painHitAge < 0.6 ? 1 : Math.max(0, 1 - (painHitAge - 0.6) / 1.0);

  const base = faceMode === 'manual' ? manual : faceWeights(faceMode, 1);
  const hit = faceWeights('bellyPain', 1);
  const wts = {} as FaceWeights;
  for (const c of CHANNELS) wts[c] = THREE.MathUtils.lerp(base[c], Math.max(base[c], hit[c]), painHit);
  if (faceMode !== 'manual' && wts.blink < 0.9 && wts.surprised < 0.5) wts.blink = Math.max(wts.blink, blink);
  // 倒れているあいだは目を閉じる（起き上がり始めたら開ける）
  if (activeSeq.stats.isDown && !activeSeq.stats.isGettingUp) wts.blink = 1;
  current = wts;

  const em = v.expressionManager!;
  em.setValue('blink', wts.blink);
  em.setValue('angry', wts.angry);
  em.setValue('sad', wts.sad);
  em.setValue('aa', wts.aa);
  em.setValue('ih', wts.ih);
  em.setValue('surprised', wts.surprised);
}
let current: FaceWeights = faceWeights('neutral', 1);

/** vrm.update() のあとに書く（Expression の書き込みで上書きされないように）。 */
function writeDirectShapes() {
  for (const d of directShapes) {
    const key = d.name as Channel;
    d.mesh.morphTargetInfluences![d.index] = current[key];
  }
}

// ---------------------------------------------------------------- 顔の可視率（Unity の FaceVisibility 相当・簡易）
const raycaster = new THREE.Raycaster();
function faceVisibility(): { ratio: number; blocker: string } {
  if (!vrm) return { ratio: 0, blocker: '' };
  const head = bone('head');
  const offsets = [[0, 0.06, 0.09], [0.032, 0.075, 0.085], [-0.032, 0.075, 0.085], [0, 0.025, 0.09], [0, 0.12, 0.08]];
  let visible = 0; let blocker = '';
  const targets: THREE.Object3D[] = [];
  if (adapterFigures.length) {
    for (const f of adapterFigures) f.runner.holder.traverse(o => { if ((o as THREE.Mesh).isMesh) targets.push(o); });
  } else {
    targets.push(...enemies.captor.meshes(), ...enemies.assist.meshes());
  }
  for (const o of offsets) {
    const p = head.localToWorld(new THREE.Vector3(...o));
    const ndc = p.clone().project(camera);
    const inView = Math.abs(ndc.x) <= 1 && Math.abs(ndc.y) <= 1 && ndc.z < 1;
    if (!inView) continue;
    const dir = p.clone().sub(camera.position);
    const dist = dir.length();
    raycaster.set(camera.position, dir.normalize());
    raycaster.far = dist;
    const hits = raycaster.intersectObjects(targets, false);
    if (hits.length === 0) visible++; else blocker = hits[0].object.parent?.name || hits[0].object.name;
  }
  return { ratio: visible / offsets.length, blocker };
}

// ---------------------------------------------------------------- UI
const hud = document.getElementById('hud')!;
const panel = document.getElementById('panel')!;
const sliders = new Map<Channel, { input: HTMLInputElement; label: HTMLSpanElement }>();
panel.innerHTML = '<h4>表情の重み（動かすと手動モード）</h4>';
for (const c of CHANNELS) {
  const row = document.createElement('label');
  const input = document.createElement('input');
  input.type = 'range'; input.min = '0'; input.max = '1'; input.step = '0.01'; input.value = '0';
  const val = document.createElement('span'); val.className = 'v';
  row.append(c, input, val);
  panel.append(row);
  input.addEventListener('input', () => {
    if (faceMode !== 'manual') { Object.assign(manual, current); faceMode = 'manual'; }
    manual[c] = parseFloat(input.value);
  });
  sliders.set(c, { input, label: val });
}

function restart() {
  activeSeq.start();
  fx.fold = { age: 99, from: 0, peak: 0, release: 0.5 };
  fx.fold_value = 0;
  fx.hitStop = 0;
  fx.shakeAge = 99;
  painHitAge = 99;
  doneAge = 0;
  armHold = 0;
  camFollowX = 0;
  camDown = 0;
}

// ---------------------------------------------------------------- ?lab: 移植した CharacterAnimator だけで立ち・歩き・被弾を確かめる
const LAB = opts.has('lab');
interface LabCombat { isAttacking: boolean; currentAttack: ReturnType<typeof AttackLibrary.light> | null; aimDistance: number; left: number }
type LabGrapple = { -readonly [K in keyof GrappleView]: GrappleView[K] };
interface Lab { stats: PlayerStats; anim: CharacterAnimator; model: UTransform; walking: boolean; t: number; hits: number; combat: LabCombat; combo: number; grapple: LabGrapple }
let lab: Lab | null = null;

function startLab(v: VRM) {
  const model = UTransform.of(v.scene);
  const stats = new PlayerStats();
  const combat: LabCombat = { isAttacking: false, currentAttack: null, aimDistance: 0.9, left: 0 };
  const grapple: LabGrapple = {
    isGrappled: false, isHandingOff: false, kind: GrappleKind.Back, pushPulse: 0, wallPinWeight: 0, isWallTransition: false,
    wallSplitWeight: 0, wallGangWeight: 0, captor: null, strugglePulse: 0, kneePulse: 0, liftPulse: 0, squeezePulse: 0, heldSeconds: 0,
  };
  const anim = new CharacterAnimator({
    rig: rig!, model, stats, combat, grapple,
    // 顔を殴られたとき、顔をカメラ側へ背ける（カメラの位置は Unity 空間で渡す）
    cameraPosition: () => new THREE.Vector3(-camera.position.x, camera.position.y, camera.position.z),
  });
  // 彼女は Unity の +X（ベルトの右）を向いて立つ。横から見るので、歩くと画面の端へ向かう
  model.rotation = lookRotation(UVec.right());
  anim.teleported();
  lab = { stats, anim, model, walking: false, t: 0, hits: 0, combat, combo: 0, grapple };
  enemies.captor.root.visible = enemies.assist.root.visible = false;
  wall.visible = false;
  camIndex = 3;
}

function labHit(kind: 'light' | 'heavy' | 'face' | 'knock' | 'knockBack') {
  const L = lab!;
  // 正面から殴られる（knockBack は背後から。背後からの一撃で倒れると前へ崩れてうつ伏せになる）
  const front = add(L.model.position, mul(L.model.forward, kind === 'knockBack' ? -1 : 1));
  const attacker = { position: { x: front.x, y: front.y, z: front.z } };
  L.stats.lastHitZone = kind === 'face' ? PunchZone.Face : PunchZone.Body;
  L.anim.PreviewHitZone = L.stats.lastHitZone;
  const n = kind === 'knock' || kind === 'knockBack' ? 9 : 1;
  for (let i = 0; i < n; i++) L.stats.receiveHit(new CombatState(), kind === 'heavy' ? AttackLibrary.heavy() : AttackLibrary.light(), attacker);
  L.hits += n;
}

/** 攻撃を出す。弱は 1 段目（右）→ 2 段目（左）を交互に出す（ComboStep）。 */
function labAttack(attack: ReturnType<typeof AttackLibrary.light>) {
  const L = lab!;
  if (L.stats.isDown || L.stats.isStunned) return;
  if (attack.kind === 0) L.combo = (L.combo + 1) % 2;
  L.anim.ComboStep = attack.kind === 0 ? L.combo : 0;
  L.combat.currentAttack = attack;
  L.combat.isAttacking = true;
  L.combat.left = attack.totalSeconds;
}

function labGrab(kind: GrappleKind) {
  const g = lab!.grapple;
  g.kind = kind;
  g.isGrappled = true;
  g.heldSeconds = 0;
}

function labKey(key: string): boolean {
  const L = lab!;
  switch (key) {
    case 'w': L.walking = !L.walking; return true;
    case 'h': labHit('light'); return true;
    case 'b': labHit('heavy'); return true;
    case 'f': labHit('face'); return true;
    case 'k': labHit('knock'); return true;
    case 'j': labHit('knockBack'); return true;
    case 'a': labAttack(AttackLibrary.light()); return true;
    case 'x': labAttack(AttackLibrary.heavy()); return true;
    case 'z': labAttack(AttackLibrary.breakAttack()); return true;
    // 拘束（相手は出さない。姿勢だけ見る）。G 羽交い締め / V 押さえつけ / U ベアハッグ / O 足取り / L 離す
    case 'g': labGrab(GrappleKind.Back); return true;
    case 'v': labGrab(GrappleKind.Pin); return true;
    case 'u': labGrab(GrappleKind.BearHug); return true;
    case 'o': labGrab(GrappleKind.AnkleGrab); return true;
    case 'l': L.grapple.isGrappled = false; return true;
    case 'n': L.anim.playHeldBellyPunch(0.54, 0.35, 1.08, 0.14); return true; // 腹パン
    case 'y': L.anim.playHeldBellyPunch(0.8, 0.5, 1.2, 0.14, true); return true; // 最終打（グロッキー）
    case 'm': L.anim.playHeldFacePunch(0.5, L.model.transformDirection(v3(0, 0, 1)), 1, 0.4); return true; // 顔パン
    case 'i': L.grapple.kneePulse = 1; return true; // 膝蹴り（押さえつけ）
    case 'r': L.stats.restoreAll(); L.model.position = v3(0, 0, 0); L.anim.teleported(); L.hits = 0; return true;
  }
  return false;
}

function labStep(dt: number) {
  const L = lab!;
  L.t += dt;
  if (L.walking && !L.stats.isDown && !L.stats.isStunned) {
    // 前（Unity の +X）へ歩く。画面の端まで行ったら反対側へ戻す
    const speed = 1.6;
    let p = add(L.model.position, mul(L.model.forward, speed * dt));
    if (p.x > 2.5) { p = v3(-2.5, p.y, p.z); L.model.position = p; L.anim.teleported(); } else L.model.position = p;
    L.stats.isMoving = true;
  } else {
    L.stats.isMoving = false;
  }
  const g = L.grapple;
  if (g.isGrappled) {
    g.heldSeconds = (g.heldSeconds ?? 0) + dt;
    g.strugglePulse = 0.4 * (1 + Math.sin(L.t * 5));
    g.kneePulse = Math.max(0, (g.kneePulse ?? 0) - dt * 3);
    g.liftPulse = g.kind === GrappleKind.BearHug ? Math.min(1, g.heldSeconds / 0.8) : 0;
    g.squeezePulse = g.kind === GrappleKind.BearHug ? 0.6 : 0;
  }
  if (L.combat.isAttacking) { L.combat.left -= dt; if (L.combat.left <= 0) L.combat.isAttacking = false; }
  // ダウンしたら、一拍おいて自動でもがいて起き上がる
  L.stats.update(dt, { strugglePressed: L.stats.isDown && L.t % 1 < 0.1 });
  vrm!.humanoid.resetNormalizedPose();
  L.anim.lateUpdate({ time: L.t, deltaTime: dt, unscaledTime: L.t });
  vrm!.update(dt);
  // 画面の端へ行く彼女を横へ追う（three.js の x は Unity の −x）
  // 倒れているあいだは、寝た体（足元から約 0.8m 向こう）の中心を見る。後ろへ倒れるなら彼女の背中側、前へ崩れるなら正面側
  const lyingShift = L.stats.isDown ? (L.stats.downIsForward ? -0.8 : 0.8) : 0;
  camFollowX += (-L.model.position.x + lyingShift - camFollowX) * (1 - Math.exp(-6 * dt));
}

function labHud(): string {
  const L = lab!;
  const a = L.anim;
  return `<b>?lab</b>（移植した CharacterAnimator だけ）　<b>W</b> 歩く(${L.walking ? 'ON' : 'OFF'})　<b>A</b> 弱攻撃　<b>X</b> 強攻撃　<b>Z</b> 崩し　<b>H</b> 軽打を受ける　<b>B</b> 強打を受ける　<b>F</b> 顔　<b>K</b> 9 発（仰向け）　<b>J</b> 背後から 9 発（うつ伏せ）　<b>G</b> 羽交い締め　<b>V</b> 押さえつけ　<b>U</b> ベアハッグ　<b>O</b> 足取り　<b>L</b> 離す　<b>N</b> 腹パン　<b>Y</b> 最終打　<b>M</b> 顔パン　<b>I</b> 膝　<b>R</b> 戻す<br>` +
    `<b>状態</b> ${AnimState[a.current]}（${a.stateTime.toFixed(2)}/${a.stateDuration.toFixed(2)}s）${a.usedFallbackPose !== null ? '　<span style="color:#e0a050">暫定の立ち姿</span>' : ''}<br>` +
    `<b>HP</b> ${L.stats.state.hp.toFixed(0)}　ひるみ ${L.stats.state.flinch.toFixed(0)}　怯み ${L.stats.stunRemaining.toFixed(2)}s　速さ ${a.planarSpeed.toFixed(2)} m/s　歩き位相 ${a.walkPhase.toFixed(1)}<br>` +
    `腕 L上 (${a.DebugArmLUpper.x.toFixed(2)}, ${a.DebugArmLUpper.y.toFixed(2)}, ${a.DebugArmLUpper.z.toFixed(2)})　体幹ヨー ${a.DebugTorsoYaw.toFixed(1)}°`;
}

addEventListener('keydown', e => {
  if (LAB && lab && labKey(e.key.toLowerCase())) return;
  const m = FACE_MODES.find(f => f.key === e.key);
  if (m) { faceMode = m.id; painHitAge = 99; return; }
  switch (e.key.toLowerCase()) {
    case ' ': case 'p': paused = !paused; e.preventDefault(); break;
    case 's': sway = !sway; break;
    case 'r': restart(); break;
    case 'c': camIndex = (camIndex + 1) % CAMS.length; applyCamera(); break;
    case 'h': enemies.captor.root.visible = enemies.assist.root.visible = !enemies.captor.root.visible; break;
  }
});

const STAGE_LABEL: Record<number, string> = {
  [WallStage.None]: '—', [WallStage.Grab]: '掴み', [WallStage.Rise]: 'せり上がり', [WallStage.Throw]: '叩きつけへ飛ぶ',
  [WallStage.Slam]: '叩きつけ', [WallStage.Lean]: 'もたれる', [WallStage.Regrip]: '掴み直し', [WallStage.Restrain]: '引き上げ',
  [WallStage.Held]: '手首固定', [WallStage.TossWindup]: '投げ捨て', [WallStage.TossAir]: '投げ捨て', [WallStage.TossLand]: '投げ捨て',
};
const bar = (v: number, max: number, color: string) =>
  `<span style="display:inline-block;width:90px;height:7px;background:#0006;border-radius:3px;vertical-align:middle">` +
  `<span style="display:block;width:${Math.round(100 * Mathf.clamp01(v / max))}%;height:100%;background:${color};border-radius:3px"></span></span>`;

function updateHud(vis: { ratio: number; blocker: string }) {
  if (LAB && lab) { hud.innerHTML = labHud(); return; }
  const s = activeSeq.session;
  const p = activeSeq.player;
  const mode = faceMode === 'manual' ? '手動' : FACE_MODES.find(f => f.id === faceMode)!.label;
  const st = activeSeq.stats;
  const stage = activeSeq.phase === 'pause' ? '猶予（Y 字のまま）'
    : activeSeq.phase === 'down' ? (st.isGettingUp ? '起き上がり' : activeSeq.motor.isAirborne ? '投げ飛ばされ中' : 'ダウン')
    : activeSeq.phase === 'done' ? '立ち直った'
    : STAGE_LABEL[s.stage];
  hud.innerHTML =
    `<b>表情</b> ${FACE_MODES.map(f => `${f.key}:${f.label}`).join(' / ')} / 0:手動<br>` +
    `<b>Space</b> 一時停止${paused ? '中' : ''}　<b>R</b> 最初から　<b>S</b> もがき(${sway ? 'ON' : 'OFF'})　<b>C</b> カメラ　<b>H</b> 敵<br>` +
    `<b>段階</b> ${stage}（${Math.round(s.stageProgress * 100)}%）　経過 ${activeSeq.elapsed.toFixed(1)}s<br>` +
    `<b>HP</b> ${bar(p.hp, p.maxHp, '#e0605a')} ${p.hp.toFixed(1)}　` +
    `<b>腹</b> ${bar(activeSeq.heldBelly, C.MaxHeldBellyDamage, '#e0a050')} ${activeSeq.heldBelly.toFixed(1)}<br>` +
    `<b>ひるみ</b> ${bar(p.flinch, C.MaxFlinch, '#d0c050')} ${p.flinch.toFixed(0)}　怯み ${activeSeq.stats.stunRemaining.toFixed(2)}s　${activeSeq.stats.isDown ? 'ダウン' : s.isWall ? '倒れない（掴まれ中）' : '立っている'}<br>` +
    `<b>腹パン</b> ${s.splitHits}/${C.WallSplitPunchCount}　押さえ ${s.wallRestraintWeight.toFixed(2)}　貼り付き ${activeSeq.adhereWeight.toFixed(2)}　` +
    `Y字 右${s.splitWeightR.toFixed(2)} 左${s.splitWeight.toFixed(2)}<br>` +
    `表情: <b>${mode}</b>　被弾: ${painHit.toFixed(2)}　カメラ: ${CAMS[camIndex].name}<br>` +
    `顔の可視率: <b>${Math.round(vis.ratio * 100)}%</b>${vis.blocker ? `（遮蔽: ${vis.blocker}）` : ''}`;
  for (const [c, sl] of sliders) {
    if (document.activeElement !== sl.input) sl.input.value = String(current[c]);
    sl.label.textContent = current[c].toFixed(2);
  }
}

// ---------------------------------------------------------------- loop
const clock = new THREE.Clock();
let fixedDt = 0; // >0 なら撮影用に固定ステップで進める

function step(rawDt: number) {
  const dt = rawDt * TIME_SCALE;
  time += dt;
  if (LAB) { if (lab && vrm) labStep(dt); return; }

  // ヒットストップ中は進行を止める（髪・表情・揺れは進む）
  const gameDt = fx.hitStop > 0 ? 0 : dt;
  fx.hitStop = Math.max(0, fx.hitStop - dt);
  fx.shakeAge += dt;
  fx.fold.age += gameDt;
  fx.fold_value = foldNow();

  // ?walladapter: WallDirector は PlayerGrapple のフックで動くので、アダプタより先に掴みを回す。
  // 敵（EnemyBrain）も同じフレームで更新し、膝・二体目の歩き・三人がかりを進める。
  if (wallAdapter && gameDt > 0) {
    adapterTime += gameDt;
    wallAdapter.grapple.update(gameDt, adapterTime, false);
    for (const f of adapterFigures) { f.brain.update(gameDt); f.brain.lateUpdate(gameDt); }
  }
  activeSeq.update(gameDt);

  // 壁を離れたら、彼女が画面から出ないよう横へ追う（壁の間は追わない）
  const followTarget = activeSeq.session.isWall ? 0 : activeSeq.herPosition.x;
  camFollowX += (followTarget - camFollowX) * (1 - Math.exp(-6 * dt));
  camDown = Mathf.moveTowards(camDown, activeSeq.stats.isDown && !activeSeq.stats.isGettingUp ? 1 : 0, dt / cfg().Camera.DownBlendSeconds);

  // 終わったら少し見せて、?loop ならやり直す
  if (activeSeq.isDone) { doneAge += dt; if (LOOP && doneAge > 2.5) restart(); }

  if (vrm) {
    poseBody(dt);
    updateFace(dt);
    vrm.update(dt);
    writeDirectShapes();
    placeEnemies(dt);
  }
}

// 計測: 区間ごとの CPU 時間（ms、指数移動平均）と実 FPS
const perf = { fps: 0, step: 0, render: 0, hud: 0, frameMs: 0 };
let perfLast = performance.now();
const ema = (a: number, b: number) => a * 0.95 + b * 0.05;
function frame() {
  const now = performance.now();
  perf.frameMs = ema(perf.frameMs, now - perfLast);
  perf.fps = 1000 / Math.max(perf.frameMs, 0.001);
  perfLast = now;
  const dt = fixedDt > 0 ? fixedDt : Math.min(clock.getDelta(), 1 / 30);
  const t0 = performance.now();
  if (!paused) step(dt);
  applyCamera(shakeOffset());
  const t1 = performance.now();
  renderer.render(scene, camera);
  const t2 = performance.now();
  updateHud(faceVisibility());
  const t3 = performance.now();
  perf.step = ema(perf.step, t1 - t0);
  perf.render = ema(perf.render, t2 - t1);
  perf.hud = ema(perf.hud, t3 - t2);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// 撮影・自動確認用（ブラウザのコンソールから呼べる）
(window as any).spike = {
  setFace: (m: FaceMode) => { faceMode = m; painHitAge = 99; },
  restart,
  /** 投げ捨てで前（うつ伏せ）へ崩れるかを固定する（null で 50% ずつ）。 */
  setTossForward: (b: boolean | null) => { activeSeq.forcedTossForward = b; },
  setCamera: (i: number) => { camIndex = i; applyCamera(); },
  setSway: (b: boolean) => { sway = b; },
  /** 固定ステップで n 秒進めてから PNG を返す（撮影用）。paused = true にしてから使う。 */
  advance: (seconds: number, stepDt = 1 / 60) => {
    for (let t = 0; t < seconds - 1e-9; t += stepDt) step(stepDt);
    applyCamera(shakeOffset());
    renderer.render(scene, camera);
    return renderer.domElement.toDataURL('image/png');
  },
  /** 進行の状態（テスト・確認用）。 */
  state: () => ({
    phase: activeSeq.phase, airborne: activeSeq.motor.isAirborne, gettingUp: activeSeq.stats.isGettingUp, forward: activeSeq.stats.downIsForward,
    her: { ...activeSeq.herPosition }, lying: lyingAmount(),
    stage: WallStage[activeSeq.session.stage], progress: activeSeq.session.stageProgress, elapsed: activeSeq.elapsed,
    hp: activeSeq.player.hp, belly: activeSeq.heldBelly, torso: activeSeq.player.body.get(BodyPart.Torso),
    flinch: activeSeq.player.flinch, stun: activeSeq.stats.stunRemaining, down: activeSeq.stats.isDown,
    hits: activeSeq.session.splitHits, done: activeSeq.isDone, restraint: activeSeq.session.wallRestraintWeight,
    adhere: activeSeq.adhereWeight, splitL: activeSeq.session.splitWeight, splitR: activeSeq.session.splitWeightR, fold: fx.fold_value,
  }),
  shot: () => { renderer.render(scene, camera); return renderer.domElement.toDataURL('image/png'); },
  visibility: faceVisibility,
  /** ?lab の状態（CharacterAnimator と PlayerStats）。 */
  lab: () => lab && ({
    state: AnimState[lab.anim.current], stateTime: lab.anim.stateTime, stateDuration: lab.anim.stateDuration,
    hp: lab.stats.state.hp, flinch: lab.stats.state.flinch, stun: lab.stats.stunRemaining, down: lab.stats.isDown,
    gettingUp: lab.stats.isGettingUp, speed: lab.anim.planarSpeed, phase: lab.anim.walkPhase, fallback: lab.anim.usedFallbackPose,
    headYaw: lab.anim.DebugHeadYaw, torsoYaw: lab.anim.DebugTorsoYaw,
  }),
  perf: () => ({ ...perf, calls: renderer.info.render.calls, triangles: renderer.info.render.triangles }),
  weights: () => ({ ...current }),
  get vrm() { return vrm; },
  set fixedDt(v: number) { fixedDt = v; },
  set paused(v: boolean) { paused = v; },
  get paused() { return paused; },
};
