/**
 * モーションだけを見るサンドボックス（?sandbox）。
 *
 * ゲームロジック（敵 AI / 拘束の進行 / ウェーブ / カメラ追従）を止め、彼女の CharacterAnimator だけを動かす。
 * モーション調整中に「掴まれて動けない」「敵に押される」といった外乱を排除するのが目的。
 * 状態は SandboxPuppet が、ゲームと同じ入口（PlayerStats のダウン・被弾、攻撃と掴みの見せかけ）から入れる。
 *
 * 操作:
 *   1〜8      状態（1 Idle / 2 Walk / 3 Stagger / 4 Down / 5 Attack / 6 Guard / 7 GetUp / 8 Grabbed）
 *   J / K / L  攻撃の種類（弱 / 強 / 崩し）。押すと Attack に切り替わる
 *   T         怯みの段階（小 → 中 → 大 → ガード崩し）
 *   F         ダウンの向き（後ろへ倒れる / 前へ崩れる）
 *   G         掴みの種類（羽交い締め → 押さえつけ → ベアハッグ → 足取り）
 *   S         もがき（掴まれているとき）
 *   R         いまの状態を最初からやり直す
 *   Space     一時停止 / 再開
 *   [ / ]     再生速度 0.25 刻み（0.25〜2.0）
 *   .         1 コマ進める（停止中に使う）
 *   C         カメラ（正面 / 斜め前 / 横 / 背中）
 *   ホイール  ズーム
 *   左ドラッグ  腰を中心に回り込む（横で左右、縦で見下ろし / 見上げ）
 *   Z         ズーム（寄り / 標準 / 引き）
 *   V         注視点（腰 → 頭 → 左手 → 右手 → 左足 → 右足）
 *   H         HUD 表示切り替え
 *
 * URL: ?sandbox&state=attack&kind=1&paused=1&cam=1&speed=0.5
 */
import * as THREE from 'three';
import { VRM, VRMHumanBoneName } from '@pixiv/three-vrm';
import { GrappleKind, StaggerTier } from './core';
import { HitResult } from './core/types';
import { PlayerFace, FaceAnimState, type PlayerFaceEnv } from './game/playerFace';
import { VrmFaceSink } from './game/vrmFaceSink';
import { CharacterAnimator, AnimState } from './rig/characterAnimator';
import { ProceduralRig } from './rig/proceduralRig';
import { UTransform } from './unity/transform';
import { sourceFromVrmNodes } from './rig/humanBones';
import { VrmCharacterSlot } from './game/vrmCharacterSlot';
import { ATTACK_BREAK, ATTACK_HEAVY, ATTACK_LIGHT, SandboxPuppet } from './sandboxPuppet';

const params = new URLSearchParams(window.location.search);
const hudEl = document.getElementById('hud');

const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
document.body.appendChild(renderer.domElement);
// ゲーム本体（gameMain）と同じく左右反転する。three.js は右手系で、そのままだと Unity の +X が画面の左になり、
// 左右の腕・脚が逆に映る（モーション確認で左右を取り違える）。
renderer.domElement.style.transform = 'scaleX(-1)';

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x2a2d35);

const camera = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 0.05, 100);
addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
});

scene.add(new THREE.HemisphereLight(0xdfe6f0, 0x3a3f4a, 1.6));
const key = new THREE.DirectionalLight(0xffffff, 2.2);
key.position.set(3, 6, 4);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
Object.assign(key.shadow.camera, { near: 0.5, far: 20, left: -6, right: 6, top: 6, bottom: -6 });
scene.add(key);

const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(30, 30),
  new THREE.MeshStandardMaterial({ color: 0x4a4f58, roughness: 1 }),
);
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

const grid = new THREE.GridHelper(20, 20, 0x6a7078, 0x555a62);
grid.position.y = 0.001;
scene.add(grid);

// ---- 表示用の状態 ------------------------------------------------------

const stateNames: Record<number, string> = {
  0: 'Idle', 1: 'Walk', 2: 'Stagger', 3: 'Down', 4: 'Attack', 5: 'Guard', 6: 'GetUp', 7: 'Grabbed',
};
const attackNames: Record<number, string> = { [ATTACK_LIGHT]: '弱', [ATTACK_HEAVY]: '強', [ATTACK_BREAK]: '崩し' };
const tierNames: Record<number, string> = {
  [StaggerTier.Small]: '小', [StaggerTier.Medium]: '中', [StaggerTier.Large]: '大', [StaggerTier.GuardBreak]: 'ガード崩し',
};
const tierCycle = [StaggerTier.Small, StaggerTier.Medium, StaggerTier.Large, StaggerTier.GuardBreak];
const grabNames: Record<number, string> = {
  [GrappleKind.Back]: '羽交い締め', [GrappleKind.Pin]: '押さえつけ', [GrappleKind.BearHug]: 'ベアハッグ', [GrappleKind.AnkleGrab]: '足取り',
};
const grabCycle = [GrappleKind.Back, GrappleKind.Pin, GrappleKind.BearHug, GrappleKind.AnkleGrab];

// カメラは彼女の腰を中心に回る（軌道カメラ）。歩きで動いても画面から外れない。
// yaw は three.js 空間の水平角（0 = +Z = 彼女の正面）、pitch は見下ろしの角度、dist は注視点からの距離。
// マウス: ホイールでズーム、左ドラッグで回り込む。C / Z はショートカット。
const deg = THREE.MathUtils.degToRad;
const camPresets = [
  { name: '正面', yaw: 0, pitch: deg(6) },
  { name: '斜め前', yaw: deg(40), pitch: deg(9) },
  { name: '横', yaw: deg(90), pitch: deg(3) },
  { name: '背中', yaw: deg(180), pitch: deg(7) },
];
const zoomPresets = [
  { name: '寄り', dist: 2.0 },
  { name: '標準', dist: 3.3 },
  { name: '引き', dist: 5.0 },
];
const lookHeight = 1.0;
/** 注視点（V で切り替え）。bone が null なら腰。 */
const focusTargets: { name: string; bone: string | null }[] = [
  { name: '腰', bone: null },
  { name: '頭', bone: 'head' },
  { name: '左手', bone: 'leftHand' },
  { name: '右手', bone: 'rightHand' },
  { name: '左足', bone: 'leftFoot' },
  { name: '右足', bone: 'rightFoot' },
];
const MinDist = 0.4;
const MaxDist = 12;
const MinPitch = deg(-80);
const MaxPitch = deg(85);
/** ドラッグ 1px あたりの回転（ラジアン）。画面の幅 1000px で約 1 周弱。 */
const DragRadPerPixel = 0.006;

const st = {
  speed: 1,
  paused: false,
  camIndex: 0,
  zoomIndex: 1,
  yaw: 0,
  pitch: deg(6),
  dist: 3.3,
  focusIndex: 0,
  showHud: true,
};

function applyCamPreset(i: number): void {
  st.camIndex = i % camPresets.length;
  st.yaw = camPresets[st.camIndex]!.yaw;
  st.pitch = camPresets[st.camIndex]!.pitch;
}

function applyZoomPreset(i: number): void {
  st.zoomIndex = i % zoomPresets.length;
  st.dist = zoomPresets[st.zoomIndex]!.dist;
}
let initialState = AnimState.Idle;
let initialAttack = ATTACK_LIGHT;

if (params.get('state')) {
  const found = Object.entries(stateNames).find(([, v]) => v.toLowerCase() === params.get('state')!.toLowerCase());
  if (found) initialState = Number(found[0]) as AnimState;
}
if (params.get('kind')) initialAttack = Math.max(0, Math.min(2, Number(params.get('kind')) || 0));
if (params.get('speed')) st.speed = Math.max(0.25, Math.min(2, Number(params.get('speed')) || 1));
if (params.get('paused') === '1') st.paused = true;
if (params.get('cam')) applyCamPreset(Math.max(0, Math.min(camPresets.length - 1, Number(params.get('cam')) || 0)));

// ---- 彼女（VRM） -------------------------------------------------------

let vrm: VRM | null = null;
let model: UTransform | null = null;
let animator: CharacterAnimator | null = null;
let puppet: SandboxPuppet | null = null;
let face: PlayerFace | null = null;
let faceSink: VrmFaceSink | null = null;
let ready = false;

/** いまの怯み段階。Stagger に入ったときに食らい顔を出すのに使う。 */

const slot = new VrmCharacterSlot(scene, {
  fileName: 'mio_v1.vrm',
  settings: () => ({ yawOffset: 0, scale: 1 }),
});

void slot.load((v) => {
  vrm = v;
  model = UTransform.of(v.scene);
  const rig = new ProceduralRig(
    model,
    sourceFromVrmNodes((n: string) => v.humanoid.getNormalizedBoneNode(n as VRMHumanBoneName)),
  );
  // 敵・拘束・カメラのロジックは渡さない。状態の入口（彼女の状態・攻撃・掴みの見せかけ）は SandboxPuppet が差し込む。
  animator = new CharacterAnimator({
    rig,
    model,
    cameraPosition: () => new THREE.Vector3(-camera.position.x, camera.position.y, camera.position.z),
  });
  animator.teleported();
  puppet = new SandboxPuppet(animator, model);
  puppet.attackKind = initialAttack;
  puppet.set(initialState);
  // 表情を接続する。無いと体だけ反応して顔が無表情のままになる。
  faceSink = new VrmFaceSink(v);
  const env: PlayerFaceEnv = {
    now: () => time,
    random: Math.random,
    get isDead() { return false; },
    grapple: () => null,
    anim: () => ({
      state: puppet && animator && animator.current === AnimState.Down ? FaceAnimState.Down : FaceAnimState.Other,
      stateTime: animator?.stateTime ?? 0,
      stateDuration: animator?.stateDuration ?? 1,
      heldFacePunchImpulse: 0, heldFacePunchBrace: 0, heldComboDangle: 0,
      isHeldBellyPunch: false, isHeldFacePunch: false,
      heldBellyPunchFold: 0, heldBellyPunchAge: 0, heldBellyPunchFatigue: 0,
      heldBellyCaptorLift: 0, heldFacePunchFatigue: 0, dreadLook: 0, finisherHoistWeight: 0,
    }),
    mount: () => null,
  };
  face = new PlayerFace(env, faceSink);
  // 起動時に ?state=stagger が指定されていたら、体だけでなく顔も食らい状態にする。
  // これが無いと「表情が反映されていない」ように見える（T キーを押すまで無表情）。
  // time=0 のまま onHitReceived を呼ぶと holdUntil が 0 のままで pain が立ち上がらないため、
  // 初期表示は previewAmount で直接固定する（ユーザーが操作した瞬間に実処理へ戻る）。
  if (initialState === AnimState.Stagger) {
    face.previewAmount = 0.9;
    face.previewBelly = 0;
  }
  v.scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh) { mesh.castShadow = true; mesh.receiveShadow = true; }
  });
  ready = true;

  const loading = document.getElementById('loading');
  if (loading) loading.style.display = 'none';
});

// ---- ループ ------------------------------------------------------------

let frameCount = 0;
let time = 0;
const fixedDt = 1 / 60;

function tick(dt: number): void {
  if (!animator || !puppet) return;
  time += dt;
  puppet.tick(dt);
  animator.lateUpdate({ time, deltaTime: dt, unscaledTime: time, unscaledDeltaTime: dt, hitStopActive: false });
  // 正規化ボーンに入れた姿勢を、実際のメッシュ（と揺れ物）へ流す。呼ばないと T ポーズのまま映る（gameMain と同じ順）。
  vrm?.update(dt);
  face?.update(dt);
  faceSink?.flush();
  frameCount += 1;
}

/** 食らい顔を出す。怯みの段階に応じて HitResult を作り、PlayerFace へ渡す。 */
function playHurtFace(): void {
  if (!face) return;
  const tier = puppet?.staggerTier ?? 1;
  const stagger = tier === 1 ? StaggerTier.Small : tier === 2 ? StaggerTier.Medium
    : tier === 3 ? StaggerTier.Large : StaggerTier.GuardBreak;
  const damage = tier === 1 ? 8 : tier === 2 ? 18 : tier === 3 ? 30 : 42;
  face.onHitReceived(new HitResult(damage, stagger), {
    belly: false,
    attackerIsCaptor: false,
  });
}

function applyCamera(): void {
  // 彼女の腰（three.js 空間）を注視して、相対位置にカメラを置く。根元（足元の基準点）を見ると、
  // 倒れた体が画面の外へ伸びて切れる（前へ崩れるダウンで実測）。高さは立ち姿で 1.0、倒れると床近くまで下げる。
  const hips = vrm?.humanoid?.getNormalizedBoneNode('hips' as VRMHumanBoneName);
  const center = hips ? hips.getWorldPosition(new THREE.Vector3())
    : vrm ? new THREE.Vector3().setFromMatrixPosition(vrm.scene.matrixWorld) : new THREE.Vector3();
  center.y = THREE.MathUtils.clamp(center.y + 0.1, 0.35, lookHeight);
  // V で注視点を手・足・頭へ切り替えられる（指や足首を寄りで見るため）。
  const focus = focusTargets[st.focusIndex]!;
  if (focus.bone) {
    const node = vrm?.humanoid?.getNormalizedBoneNode(focus.bone as VRMHumanBoneName);
    if (node) node.getWorldPosition(center);
  }
  const flat = Math.cos(st.pitch) * st.dist;
  camera.position.set(
    center.x + Math.sin(st.yaw) * flat,
    center.y + Math.sin(st.pitch) * st.dist,
    center.z + Math.cos(st.yaw) * flat,
  );
  camera.lookAt(center);
}

function render(): void {
  applyCamera();
  renderer.render(scene, camera);
}

function variantText(): string {
  if (!puppet) return '';
  switch (puppet.motion) {
    case AnimState.Attack: return `  攻撃=${attackNames[puppet.attackKind]}`;
    case AnimState.Stagger: return `  段階=${tierNames[puppet.staggerTier]}`;
    case AnimState.Down: case AnimState.GetUp: return `  向き=${puppet.downForward ? '前へ崩れる' : '後ろへ倒れる'}`;
    case AnimState.Grabbed: return `  掴み=${grabNames[puppet.grabKind]}`;
    default: return '';
  }
}

function updateHud(): void {
  if (!hudEl) return;
  if (!st.showHud) { hudEl.style.display = 'none'; return; }
  hudEl.style.display = 'block';
  const wanted = puppet ? stateNames[puppet.motion] : stateNames[initialState];
  const actual = animator ? stateNames[animator.current] : '-';
  const notes: string[] = [];
  if (puppet?.unsupported) notes.push('<span style="color:#ff8a7a">未移植: この状態へ入る経路が移植側に無い（構えのまま）</span>');
  if (animator?.usedFallbackPose != null)
    notes.push(`<span style="color:#ff8a7a">暫定の立ち姿で代用中: ${stateNames[animator.usedFallbackPose]}</span>`);
  hudEl.innerHTML = `<div style="font:13px/1.65 ui-monospace,monospace;color:#e8edf5;white-space:pre">` +
    `<b style="color:#7fd4ff">SANDBOX</b>${ready ? '' : ' (読み込み中…)'}  frame ${frameCount}  t=${time.toFixed(2)}s\n` +
    `見せる状態 : <b>${wanted}</b>${variantText()}\n` +
    `実際の状態 : ${actual}\n` +
    `速度 ${st.speed.toFixed(2)}x${st.paused ? '  【停止】' : ''}   カメラ 向き ${Math.round(THREE.MathUtils.radToDeg(st.yaw))}° / 見下ろし ${Math.round(THREE.MathUtils.radToDeg(st.pitch))}° / 距離 ${st.dist.toFixed(2)}m / 注視 ${focusTargets[st.focusIndex]!.name}\n` +
    (notes.length ? notes.join('\n') + '\n' : '') +
    `\n1-8 状態  J/K/L 攻撃  T 怯み段階  F ダウン向き  G 掴み  S もがき  R やり直し\n` +
    `Space 停止  [/] 速度  . コマ送り  C カメラ  Z ズーム  V 注視点  H HUD
` +
    `ホイール ズーム  ドラッグ 回転</div>`;
}

// ---- 入力 --------------------------------------------------------------

/** 怯み段階に応じた表情の強さ（サンドボックスの固定表示用）。 */
function hurtPreviewFor(tier: StaggerTier): number {
  return tier === StaggerTier.Small ? 0.66 : tier === StaggerTier.Medium ? 0.88
    : tier === StaggerTier.Large ? 1 : 1;
}

function setMotion(state: AnimState): void {
  frameCount = 0;
  time = 0;
  if (face) {
    face.previewAmount = -1; face.previewBelly = -1;
    // Stagger は PlayerFace の hold が短く 0.4 秒で無表情に戻ってしまうため、
    // サンドボックスではpreview で固定して「耐える顔」を見せ続ける（3 キーでも反映される）。
    if (state === AnimState.Stagger) {
      face.previewAmount = puppet ? hurtPreviewFor(puppet.staggerTier) : 0.88;
      face.previewBelly = 0;
    }
  }
  puppet?.set(state);
}

function cycle<T>(list: readonly T[], current: T): T {
  return list[(list.indexOf(current) + 1) % list.length]!;
}

window.addEventListener('keydown', (e) => {
  if (['Space', 'BracketLeft', 'BracketRight', 'Period'].includes(e.code)) e.preventDefault();
  switch (e.code) {
    case 'Digit1': case 'Digit2': case 'Digit3': case 'Digit4':
    case 'Digit5': case 'Digit6': case 'Digit7': case 'Digit8':
      setMotion((Number(e.code.slice(-1)) - 1) as AnimState);
      break;
    case 'KeyJ': case 'KeyK': case 'KeyL':
      if (puppet) puppet.attackKind = e.code === 'KeyJ' ? ATTACK_LIGHT : e.code === 'KeyK' ? ATTACK_HEAVY : ATTACK_BREAK;
      setMotion(AnimState.Attack);
      break;
    case 'KeyT':
      if (puppet) { puppet.staggerTier = cycle(tierCycle, puppet.staggerTier); setMotion(AnimState.Stagger); }
      break;
    case 'KeyF':
      if (puppet) {
        puppet.downForward = !puppet.downForward;
        if (puppet.motion !== AnimState.GetUp) setMotion(AnimState.Down);
        else setMotion(AnimState.GetUp);
      }
      break;
    case 'KeyG':
      if (puppet) { puppet.grabKind = cycle(grabCycle, puppet.grabKind); setMotion(AnimState.Grabbed); }
      break;
    case 'KeyS': puppet?.struggle(); break;
    case 'KeyR': if (puppet) setMotion(puppet.motion); break;
    case 'Space': st.paused = !st.paused; break;
    case 'BracketLeft': st.speed = Math.max(0.25, st.speed - 0.25); break;
    case 'BracketRight': st.speed = Math.min(2, st.speed + 0.25); break;
    case 'Period': tick(fixedDt); render(); break;
    case 'KeyC': applyCamPreset(st.camIndex + 1); break;
    case 'KeyZ': applyZoomPreset(st.zoomIndex + 1); break;
    case 'KeyH': st.showHud = !st.showHud; break;
    case 'KeyV':
      st.focusIndex = (st.focusIndex + 1) % focusTargets.length;
      // 手・足へ寄せるときは近づける（腰の距離のままだと小さくて見えない）。
      if (focusTargets[st.focusIndex]!.bone && st.dist > 1.2) st.dist = 0.8;
      break;
    default: break;
  }
  updateHud();
});

// ---- マウス（ズームと回転） -------------------------------------------

const canvasEl = renderer.domElement;

// ホイールでズーム。距離に比例して変えるので、寄っても引いても同じ手触りになる。
canvasEl.addEventListener('wheel', (e) => {
  e.preventDefault();
  st.dist = THREE.MathUtils.clamp(st.dist * Math.exp(e.deltaY * 0.0012), MinDist, MaxDist);
  updateHud();
}, { passive: false });

// 左ボタンでドラッグすると、腰を中心に回り込む（以前は Ctrl が要ったが、ドラッグだけでよいと指定 2026-11-26）。
// 画面は左右反転（scaleX(-1)）しているので、横の向きはその分を打ち消す。右へドラッグすると彼女が右へ回って見える
// （カメラは左へ回り込む）。縦は下へドラッグすると上から見下ろす。
let dragging = false;
let lastX = 0;
let lastY = 0;
canvasEl.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  dragging = true;
  lastX = e.clientX;
  lastY = e.clientY;
  canvasEl.setPointerCapture(e.pointerId);
  canvasEl.style.cursor = 'grabbing';
  e.preventDefault();
});
canvasEl.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  const dx = e.clientX - lastX;
  const dy = e.clientY - lastY;
  lastX = e.clientX;
  lastY = e.clientY;
  st.yaw += dx * DragRadPerPixel;
  st.pitch = THREE.MathUtils.clamp(st.pitch + dy * DragRadPerPixel, MinPitch, MaxPitch);
  updateHud();
});
const endDrag = (e: PointerEvent): void => {
  if (!dragging) return;
  dragging = false;
  if (canvasEl.hasPointerCapture(e.pointerId)) canvasEl.releasePointerCapture(e.pointerId);
  canvasEl.style.cursor = '';
};
canvasEl.addEventListener('pointerup', endDrag);
canvasEl.addEventListener('pointercancel', endDrag);

// ---- 起動 --------------------------------------------------------------

let last = performance.now();
const loop = (now: number): void => {
  requestAnimationFrame(loop);
  const raw = Math.min((now - last) / 1000, 1 / 20);
  last = now;
  if (!st.paused) tick(raw * st.speed);
  updateHud();
  render();
};
requestAnimationFrame(loop);

// ---- 外部 API（撮影・QA 用） -------------------------------------------

(window as unknown as Record<string, unknown>).__sandbox = {
  get ready() { return ready; },
  get frame() { return frameCount; },
  /** 固定ステップで n フレーム進める（描画込み）。 */
  step(n = 1) {
    for (let i = 0; i < n; i++) tick(fixedDt);
    render(); updateHud();
    return { frame: frameCount, time: +time.toFixed(3), state: animator?.current ?? null };
  },
  /** 見せる状態を切り替える（名前か番号）。 */
  set(nameOrIndex: string | number) {
    const idx = typeof nameOrIndex === 'number' ? nameOrIndex
      : Number(Object.entries(stateNames).find(([, v]) => v.toLowerCase() === String(nameOrIndex).toLowerCase())?.[0] ?? 0);
    setMotion(idx as AnimState);
    render(); updateHud();
  },
  setAttackKind(kind: number) { if (puppet) puppet.attackKind = kind; setMotion(AnimState.Attack); render(); updateHud(); },
  setStaggerTier(tier: StaggerTier) { if (puppet) puppet.staggerTier = tier; setMotion(AnimState.Stagger); render(); updateHud(); },
  setGrabKind(kind: GrappleKind) { if (puppet) puppet.grabKind = kind; setMotion(AnimState.Grabbed); render(); updateHud(); },
  setDownForward(v: boolean) { if (puppet) puppet.downForward = v; render(); updateHud(); },
  struggle() { puppet?.struggle(); },
  setSpeed(v: number) { st.speed = Math.max(0.25, Math.min(2, v)); updateHud(); },
  setPaused(v: boolean) { st.paused = v; updateHud(); },
  setCamera(i: number) { applyCamPreset(i); render(); updateHud(); },
  setZoom(i: number) { applyZoomPreset(i); render(); updateHud(); },
  /** 注視点を切り替える（'腰' / '頭' / '左手' / '右手' / '左足' / '右足' か番号）。 */
  setFocus(nameOrIndex: string | number) {
    const i = typeof nameOrIndex === 'number' ? nameOrIndex : focusTargets.findIndex(f => f.name === nameOrIndex);
    st.focusIndex = Math.max(0, i) % focusTargets.length;
    render(); updateHud();
  },
  /** 軌道カメラを直接置く（度・度・m）。 */
  setOrbit(yawDeg: number, pitchDeg: number, dist?: number) {
    st.yaw = deg(yawDeg);
    st.pitch = THREE.MathUtils.clamp(deg(pitchDeg), MinPitch, MaxPitch);
    if (dist !== undefined) st.dist = THREE.MathUtils.clamp(dist, MinDist, MaxDist);
    render(); updateHud();
  },
  get orbit() {
    return { yaw: +THREE.MathUtils.radToDeg(st.yaw).toFixed(1), pitch: +THREE.MathUtils.radToDeg(st.pitch).toFixed(1), dist: +st.dist.toFixed(3) };
  },
  get state() {
    return {
      motion: puppet?.motion ?? initialState,
      name: stateNames[puppet?.motion ?? initialState],
      actual: animator ? stateNames[animator.current] : null,
      unsupported: puppet?.unsupported ?? false,
      fallbackPose: animator?.usedFallbackPose ?? null,
      attackKind: puppet?.attackKind ?? initialAttack,
      staggerTier: puppet?.staggerTier ?? null,
      grabKind: puppet?.grabKind ?? null,
      downForward: puppet?.downForward ?? false,
      speed: st.speed, paused: st.paused, frame: frameCount, time: +time.toFixed(3),
    };
  },
  get animator() { return animator; },
  get puppet() { return puppet; },
  get face() { return face; },
  get bone() {
    return (name: string) => {
      const b = vrm?.humanoid?.getNormalizedBoneNode(name as VRMHumanBoneName);
      return b ? { x: +b.rotation.x.toFixed(4), y: +b.rotation.y.toFixed(4), z: +b.rotation.z.toFixed(4) } : null;
    };
  },
  renderer, scene, camera,
};






