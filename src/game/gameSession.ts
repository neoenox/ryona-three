// ゲーム全体の組み立て（Unity ではシーンに置いた MonoBehaviour 同士の参照で繋がっていたもの）。
//
// 移植済みの各部（PlayerStats / PlayerMotor / PlayerGrapple / PlayerCombat / EnemyBrain 群 / EncounterDirector / BeltScreenLock / MatchHud）を
// 1 つの世界に繋ぎ、update(dt, input) で 1 フレーム進める。描画（VRM・プリミティブの敵・カメラ・DOM）は持たない。
// main.ts はこの GameSession を作って、毎フレーム update を呼び、position / yaw を見た目へ反映する。
import * as THREE from 'three';
import { AttackLibrary, CombatConstants, EnemyRole, type CombatState, type AttackData } from '../core';
import { RyonaConfig } from './config/ryonaConfig';
import { EncounterDirector, StartX } from './encounterDirector';
import { BeltScreenLock, type BeltLockCamera } from './beltScreenLock';
import { EnemyBrain, EnemyPhase, type EnemyWorld } from './enemyBrain';
import { EnemyGroup } from './enemyGroup';
import { LaunchOptions } from './launchOptions';
import { MatchHud, type HudSnapshot, type HudView } from './matchHud';
import { PlayerCombat, type CombatInput } from './playerCombat';
import { PlayerGrapple } from './playerGrapple';
import { PlayerMotor } from './playerMotor';
import { PlayerStats } from './playerStats';
import { MountCamera, type MountCameraDeps } from './feel/mountCamera';
import { WallPinCamera } from './feel/wallPinCamera';
import { MountBeat as GMBeat, progress as mountProgress, fear as mountFear, blocksGetUp } from './feel/groundMount';
import { blocksGetUp as haulBlocksGetUp, EscapeInputs as HaulEscapeInputs } from './feel/groundHaul';
import { SfxId } from './feel/proceduralSfx';
import { WallDirector, type WallPinSite } from './wallDirector';
import { WallStage } from './grappleSession';
import { ThirdPersonCamera, type CameraTarget, type CameraWorld, type CameraFrame } from './thirdPersonCamera';
import { CameraDirector } from './feel/cameraDirector';
import { GroundMountController, type MountAttacker } from './feel/groundMountController';
import { GroundHaulController, type HaulAttacker } from './feel/groundHaulController';
import { HeldBellyPunchDirector, HeldPunchPhase } from './heldBellyPunchDirector';
import { beginOrderedAttack } from './heldBellyPunchPlacement';
import { HeldPunchCamera, type HeldPunchPoseValues } from './heldBellyPunchCamera';
import type { HeldPunchAnim } from './heldBellyPunchDirector';
import { LanePinCamera } from './feel/lanePinCamera';
import { driveBearHugCamera } from './feel/bearHugCamera';
import { PinballFinishDistanceScale, PinballFinishHoldSeconds, PinballShotDistanceScale, PinballShotPivot, PinballShotSeconds, pinballFocusX } from './feel/pinballCamera';
import { GrappleKind } from '../core';
import { Coroutines } from './coroutines';
import { GrappleHandOff } from './grappleHandOff';
import { PlayerWristLock } from './playerWristLock';
import { PinballDirector } from './pinballDirector';
import { WristPullDirector } from './wristPullDirector';
import { PunchZone } from './playerStats';
import { PinballRules, WristLockRules } from '../core/rules';

/** そのフレームの入力（InputReader の結果）。 */
export interface SessionInput {
  /** 左右（-1..1）。 */
  moveX?: number;
  light?: boolean;
  heavy?: boolean;
  brk?: boolean;
  /** もがき（J / K / L の連打）。 */
  struggle?: boolean;
  /** 倒れているときの R（全回復）。 */
  restart?: boolean;
  /** G（GOD モードの切り替え。Unity の InputReader.GodPressed）。 */
  god?: boolean;
  /** カメラのホイール（上が正）。 */
  scroll?: number;
  /** マウスの移動量（マウス視点のとき）。 */
  look?: { x: number; y: number };
  /** unscaled の経過秒（ヒットストップ中も進む。省略時は dt）。 */
  unscaledDeltaTime?: number;
}

/** 効果音の出口。位置がある音は 3D で鳴らす（C# の PlayAt 相当）。 */
export interface SessionSfx {
  play(id: SfxId, volume: number): void;
  playAt(id: SfxId, volume: number, position: THREE.Vector3): void;
}

export interface GameSessionOptions {
  launch?: LaunchOptions;
  /** 敵の数（既定 3）。名前は A, B, C… 背丈の指定が無いので役割は名前順。 */
  enemyCount?: number;
  /** 乱数（0..1）。既定は Math.random。テストでは固定する。 */
  random?: () => number;
  /** 実カメラ（無ければ半幅 5m の仮のカメラ）。 */
  camera?: (BeltLockCamera & { readonly currentX: number }) | null;
  /** 三人称カメラの投影（画面 0..1）。無ければ screenHalfWidth は距離から近似する。 */
  project?: (point: THREE.Vector3) => { x: number; y: number; z: number };
  /** 三人称カメラの画角（度）の読み書き。 */
  fov?: { get(): number; set(v: number): void };
  /** カメラから彼女までの球キャスト。無ければ障害物回避をしない。 */
  sphereCast?: (origin: THREE.Vector3, radius: number, direction: THREE.Vector3, distance: number) => number | null;
  /** 敵の背丈（EnemyFigure.Height）。 */
  heightOf?: (brain: EnemyBrain) => number;
  /** 壁の押し出し先。無ければ各アリーナの奥に 1 つずつ（見た目なし）。 */
  sites?: WallPinSite[];
  /** 壁の叩きつけ・投げ捨ての音。描画側の WebAudio から渡す（無ければ無音）。 */
  wallSfx?: (id: 'impact' | 'stagger' | 'hurtBelly' | 'swing' | 'bodyDrop', volume: number) => void;
  /** 掴み・敵の予備動作・遭遇の効果音。描画側の WebAudio から渡す（無ければ無音）。 */
  sfx?: SessionSfx;
  /** 壁の叩きつけ・二人がかりの演出（CombatFeel.wallFeel を渡す）。 */
  wallFeel?: { onWallSlam?(): void; onWallSplitFinisher?(): void; onWallGangHit?(strength: number): void };
  /** ベストタイムの保存先。省略時は localStorage（無い・拒否されたら保存しない）。 */
  storage?: { getItem(key: string): string | null; setItem(key: string, value: string): void };
  log?: (message: string) => void;
}

/** localStorage を触れない環境（Node・プライベートモード）でも落ちない保存先。 */
function defaultStorage(): GameSessionOptions['storage'] {
  try {
    if (typeof localStorage === 'undefined') return undefined;
    return {
      getItem: key => { try { return localStorage.getItem(key); } catch { return null; } },
      setItem: (key, value) => { try { localStorage.setItem(key, value); } catch { /* 保存できなくても進める */ } },
    };
  } catch {
    return undefined;
  }
}

/** 壁の奥行き（彼女のレーン z = 0 から壁の表面まで、m）。敵は壁の手前（−z 側）に立つ。 */
export const WallFaceZ = 1.2;

/** 見た目の無い壁（テスト・ヘッドレス用）。 */
export class PlainWallSite implements WallPinSite {
  rise = 0;
  constructor(readonly x: number, readonly faceZ: number = WallFaceZ, readonly name = 'wall') {}
  beginRise(): void { this.rise = 0; }
  setRise(progress: number): void { this.rise = progress; }
  retractAfterRelease(): void { this.rise = 0; }
}

class SessionInputAdapter implements CombatInput {
  light = false; heavy = false; brk = false; forceLeftPunch = false;
  lightPressed() { return this.light; }
  heavyPressed() { return this.heavy; }
  breakPressed() { return this.brk; }
}

export class GameSession {
  readonly stats: PlayerStats<EnemyBrain>;
  readonly motor: PlayerMotor;
  readonly grapple: PlayerGrapple<EnemyBrain>;
  readonly combat: PlayerCombat;
  readonly group = new EnemyGroup<EnemyBrain>(RyonaConfig.instance.Group.MaxAttackers);
  readonly enemies: EnemyBrain[] = [];
  readonly encounter: EncounterDirector;
  /** 壁拘束の進行（掴み → せり上がり → 叩きつけ → 二人がかり → 投げ捨て）。 */
  readonly wall: WallDirector<EnemyBrain>;
  readonly sites: WallPinSite[];
  readonly lock: BeltScreenLock;
  readonly hud = new MatchHud();
  readonly camera: BeltLockCamera & { currentX: number };
  /** 三人称カメラ（Unity の ThirdPersonCamera）。位置・向きは Unity 空間で出力する。 */
  readonly cameraRig: ThirdPersonCamera;
  /** 戦闘の寄り引き演出（Unity の CameraDirector）。 */
  readonly cameraDirector: CameraDirector;
  /** 馬乗り（Unity の GroundMountAttack）。 */
  readonly mount: GroundMountController;
  /** 引き起こし（Unity の GroundHaulUp）。 */
  readonly haul: GroundHaulController;
  /** 背後拘束中の腹パン演出（Unity の HeldBellyPunchDirector）。 */
  readonly heldPunch: HeldBellyPunchDirector;
  /** 手首ロック（PlayerWristLock）・挟み撃ち（PinballDirector）・手首ロック連動の引き寄せ（WristPullDirector）。 */
  readonly wristLock: PlayerWristLock;
  readonly pinball: PinballDirector;
  readonly wristPull: WristPullDirector;
  private readonly pinballTest: boolean;
  private pinballHoldFrameUntil = -Infinity;
  /** 前のフレームで挟み撃ちのカメラを保っていたか（Unity の Cancel で寄りを戻すため）。 */
  private pinballCameraActive = false;
  /** 彼女の体（Unity 空間）。motor から毎フレーム写す。 */
  readonly body = { position: new THREE.Vector3(StartX, 0, 0), yaw: Math.PI / 2, forward: new THREE.Vector3(1, 0, 0), faceTowards: (_d: THREE.Vector3) => {} };

  private time = 0;
  /** 直近の update の dt（秒）。演出（HeldBellyPunchDirector）が実フレームの刻みを使うため。 */
  private lastDt = 1 / 60;
  /** このフレームのもがき入力。馬乗り・引き起こしの env が読む。 */
  private struggleInput = false;
  /** 前のフレームで馬乗りのロール中だったか（ロール終了時に判定側のうつ伏せフラグを切り替える）。 */
  private mountRollActive = false;
  /** 描画側（VRM のリグ）が準備できたか。馬乗り・引き起こしはリグが要る。 */
  onRigReady: (() => boolean) | null = null;
  /** 敵の胸の位置（ゲームの座標）。引き起こしの間合い（KeepHeadsApart）に使う。 */
  enemyChest: ((brain: EnemyBrain) => THREE.Vector3 | null) | null = null;
  /** 敵の頭の位置（ゲームの座標）。描画側の骨格から渡す（引き起こしのカメラの注視点）。 */
  enemyHead: ((brain: EnemyBrain) => THREE.Vector3 | null) | null = null;
  /** 彼女の腰・頭の骨の位置（ゲームの座標）。描画側の骨から渡す。 */
  /** 彼女の被弾姿勢の値（折れ・疲れ・持ち上げ・ぶら下がり・抱え上げ）。描画側の姿勢から渡す。無ければ 0（寄りの微調整だけが無くなる）。 */
  heldPunchPose: (() => HeldPunchPoseValues) | null = null;
  private readonly heldPunchCamera = new HeldPunchCamera();
  /** 彼女の被弾姿勢（折れ・首の反動・グロッキー）を起動するアニメータ。描画側（gameMain）が付ける。無ければ姿勢は起動しない。 */
  heldAnim: (HeldPunchAnim & { setFinisherHoist(on: boolean): void; setFinisherBuckle(seconds: number, depth: number): void; finishGroundRoll?(): void }) | null = null;
  /** 敵の背丈（描画側が決める。無ければ 1.75）。壁カメラが拘束役の背丈で寄せ方を変える。 */
  private heightOfFn: ((brain: EnemyBrain) => number) | undefined;
  private lanePinCamera: LanePinCamera | null = null;
  private lanePinActive = false;
  rigBones: { hips(): THREE.Vector3 | null; head(): THREE.Vector3 | null; chest?(): THREE.Vector3 | null } | null = null;
  /** 敵の拳の位置（ゲームの座標）。描画側の骨格から渡す。無い間は、拳が狙いに届いた扱いにする（骨格の無い検証用）。 */
  enemyFist: ((brain: EnemyBrain, left: boolean) => THREE.Vector3 | null) | null = null;
  /** 彼女の頭の位置（Unity 空間）。描画側の骨から渡す（壁のカメラが、頭が枠から出ないようにずらすのに使う）。 */
  wallHead: (() => THREE.Vector3 | null) | null = null;
  /** 画面の縦横比（既定 16:9）。 */
  aspect: () => number = () => 16 / 9;
  /** 馬乗りのカメラの選び方（顔が読める画を探す）。彼女の頭・腰と敵の体を渡して有効にする（描画側が骨を持っているため）。 */
  mountCamera: MountCamera | null = null;
  private mountCameraActive = false;
  /** 壁押さえつけのカメラ（顔が読める固定のショット）。 */
  readonly wallCamera: WallPinCamera;
  private wallCameraActive = false;
  private kneesReported = false;
  /** 馬乗りの拳から彼女の頭までの距離（描画側が毎フレーム設定する）。null なら当たり判定しない。 */
  mountFistDistance: number | null = null;
  /**
   * 馬乗りの打撃の当たり判定を、描画側が姿勢を当てたあとに自分で呼ぶ（既定は update の中で前フレームの距離を使う）。
   * Unity は LateUpdate で姿勢（Progress 1）を当ててから拳と頭の距離を測る。update の中で測ると 1 フレーム古い距離（進行 95%）で判定して、
   * 60fps では全弾が外れた（実測: 打ち込みの最後で拳と頭が 0.30〜0.38m。基準は 0.20m 未満）。
   */
  mountStrikeExternal = false;
  /** 馬乗りの打撃を判定する（拳から頭までの距離が分かっているときだけ）。 */
  resolveMountStrike(): void {
    if (this.mountFistDistance === null || !this.stats.isDown) return;
    this.mount.lateUpdate(this.mountFistDistance, (this.mount.s.punches & 1) !== 0);
  }
  private readonly input = new SessionInputAdapter();
  private readonly random: () => number;
  /** 直近の HUD の表示内容。 */
  hudView: HudView;

  constructor(opts: GameSessionOptions = {}) {
    const launch = opts.launch ?? LaunchOptions.current;
    this.random = opts.random ?? Math.random;
    const log = opts.log ?? (() => {});
    const sfx = opts.sfx;

    this.stats = new PlayerStats<EnemyBrain>(launch);
    this.motor = new PlayerMotor(this.stats);
    this.motor.placeAt({ x: StartX, y: 0, z: 0 });
    this.motor.log = log;

    this.body.faceTowards = d => { if (d.lengthSq() > 1e-6) this.body.yaw = Math.atan2(d.x, d.z); };
    // 足取りの間合い・制限時間・必要入力は RyonaConfig.Grapple が真実源。
    this.grapple = new PlayerGrapple<EnemyBrain>(this.stats, this.body, RyonaConfig.instance.Grapple);
    // 掴まれ判定とダウンの吹き飛ばしを PlayerStats へ渡す（Unity では PlayerStats が同じ PlayerGrapple / PlayerMotor を参照していた）。
    // これが無いと拘束中でも移動でき、拘束中の腹パンが溜まらず、ダウンで飛ばない。
    this.stats.grapple = this.grapple;
    this.stats.onLaunch = (distance, height, direction) => this.motor.launchBack(distance, height, direction);
    if (sfx) {
      this.grapple.hooks.playSfx = (id, v) => sfx.play(id === 'impact' ? SfxId.Impact : SfxId.Guard, v);
    }

    // 手首ロック。掴まれたとき輪を外して「必要入力数の倍率」を残す（PlayerGrapple.Hold.cs）。
    // 長さ・必要入力数・移動倍率・倍率・クールタイム・猶予は RyonaConfig.WristLock が真実源。
    const wristCfg = RyonaConfig.instance.WristLock;
    this.wristLock = new PlayerWristLock({
      time: () => this.time,
      isDead: () => this.stats.isDead,
      isDown: () => this.stats.isDown,
      isGrappled: () => this.grapple.isGrappled,
      log,
      // 割ったとき、近くの輪を付けた敵へ怯みだけの一撃を返す（AttackLibrary.Light + flinch 12、ダメージ 0）。
      counterHit: a => { const hit = AttackLibrary.light(); hit.damage = 0; hit.flinch = 12; (a as EnemyBrain).takeHit(this.stats.state, hit); },
      distanceTo: a => (a as EnemyBrain).pos.distanceTo(this.body.position),
    }, new WristLockRules(wristCfg.Duration, wristCfg.InputsToBreak, wristCfg.MoveScale,
      wristCfg.EscapeNeedScale, wristCfg.Cooldown, wristCfg.Grace));
    this.wristLock.forceTest = launch.has('wristlocktest');
    this.grapple.hooks.wristPenalty = () => this.wristLock.grabPenalty();

    // 押さえつけが時間切れで解放された（Failed）: HUD に 1.5 秒だけ出す。
    this.grapple.failed.on(() => this.hud.onGrappleReleased(this.grapple.kind));

    this.camera = (opts.camera as (BeltLockCamera & { currentX: number }) | null | undefined) ?? {
      currentX: StartX, gateMaxX: Infinity, gateMinX: -Infinity,
      snapTo(x: number) { this.currentX = x; },
      screenHalfWidth: () => 5,
    };
    this.lock = new BeltScreenLock(this.camera, this.motor, log);

    const self = this;
    this.encounter = new EncounterDirector({
      now: () => this.time,
      get player() { return self.body; },
      camera: this.camera,
      screenLock: this.lock,
      heightOf: opts.heightOf,
      playBodyDrop: (position, volume) => sfx?.playAt(SfxId.BodyDrop, volume, position),
      playEntry: (position, volume) => sfx?.playAt(SfxId.TellHeavy, volume, position),
      playClear: () => sfx?.play(SfxId.Clear, 1),
      storage: opts.storage ?? defaultStorage(),
      log,
    }, launch);

    this.heightOfFn = opts.heightOf;
    // 壁はアリーナごとに 1 つ（間隔・個数は EncounterDirector の設定に従う）。
    this.sites = opts.sites ?? Array.from({ length: this.encounter.arenaCount },
      (_, k) => new PlainWallSite(StartX + this.encounter.arenaPitch * k));
    this.wall = new WallDirector<EnemyBrain>(this.grapple, {
      enemies: () => this.enemies, sites: this.sites, motor: this.motor, random: this.random, log,
      sfx: opts.wallSfx, feel: opts.wallFeel,
      // 壁の腹パン・顔パンの被弾姿勢（PlayerGrapple.Wall の PlayHeldBellyPunch / PlayHeldFacePunch）。
      animator: {
        playHeldBellyPunch: (seconds, fatigue, impact) => this.heldAnim?.playBellyPunch(seconds, fatigue, impact, 0.14, false, false),
        playHeldFacePunch: (seconds, push, strength) => this.heldAnim?.playFacePunch(seconds, push, strength, 0, false, false),
      },
    });

    const world: EnemyWorld<EnemyBrain> = {
      wall: this.wall,
      // 馬乗りが占有している敵・引き起こし中の全員は、通常の AI（追跡・横回り・攻撃）を止める（Unity の GroundMountAttack.Owns）。
      // 他の敵が横を歩き回ると、跨っている敵の位置が上書きされたり、抱え上げている二人の横をすり抜けたりする。
      wristLock: {
        get chance() { return RyonaConfig.instance.WristLock.Chance; },
        get force() { return launch.has('wristlocktest'); },
        tryAttach: (e: EnemyBrain) => self.wristLock.tryAttach(e),
      },
      groundMountOwns: e => this.mount.attacker === (e as unknown) || this.haul.active,
      // -nowallpin（?nowallpin）: 壁を無視してレーンの正面拘束を出す。読む側（enemyBrain.ts の壁探し）はあったが、渡す口が無かった。
      noWallPin: launch.has('nowallpin'),
      beginWallPin: (captor, spot, yaw, normal, faceZ, site) => this.wall.beginWallPin(captor, spot, yaw, normal, faceZ, site),
      target: this.body,
      player: this.stats,
      grapple: this.grapple,
      group: this.group,
      time: () => this.time,
      random: this.random,
      // 拳の狙い（EnemyBrain.PunchTarget）: 顔は頭の中心、腹は腰と胸のあいだ。骨が無ければ彼女の位置 + 高さ。
      punchTarget: (zone, bias) => {
        const b = this.rigBones;
        const hips = b?.hips(), head = b?.head(), chest = b?.chest?.();
        if (zone === PunchZone.Face && head) return head;
        if (zone !== PunchZone.Face && hips && chest) return hips.clone().lerp(chest, Math.min(1, Math.max(0, bias)));
        return this.body.position.clone().setY(this.body.position.y + (zone === PunchZone.Face ? 1.35 : 0.95));
      },
      // 拳の位置（EnemyFigure.Fist）。骨格が無ければ、狙いの座標を拳の位置にする（当たりを範囲だけで決める）。
      fist: (e, left) => this.enemyFist?.(e as unknown as EnemyBrain, left)
        ?? (world as { punchTarget?: (z: PunchZone, b: number) => THREE.Vector3 | null }).punchTarget?.((e as unknown as EnemyBrain).zone, (e as unknown as EnemyBrain).bodyTargetBias) ?? null,
      log,
      onDied: e => this.encounter.onDied(e),
    };
    // 検証フラグ（挟み撃ち・手首ロック）は敵が揃わないと始まらないので、指定が無ければ 3 体に戻す。
    const needsMulti = launch.has('pinballtest') || launch.has('wristlocktest');
    const count = opts.enemyCount ?? (needsMulti ? 3 : 1);
    for (let i = 0; i < count; i++) {
      const b = new EnemyBrain(world, RyonaConfig.instance.Enemy, this.group);
      b.name = String.fromCharCode(65 + i);
      b.role = EnemyRole.Striker;
      if (sfx) b.sfx = (id, v) => sfx.playAt(id === 'tell' ? SfxId.Tell : id === 'tellHeavy' ? SfxId.TellHeavy : id === 'impact' ? SfxId.Impact : SfxId.Swing, v, b.pos);
      b.registerGroup();
      this.enemies.push(b);
    }

    // 検証用の入口（-pinballtest / -wristlocktest）は、2 秒の配置・付与の前に敵が先に掴むと撮れない。配置までの間だけ敵を固定する
    // （Unity は読み込み時間の分だけ敵の到着が遅れ、この競合が起きにくい。ここは差を埋めるための検証用の措置）。
    if (launch.has('pinballtest') || launch.has('wristlocktest')) for (const e of this.enemies) e.lockForHandOff(2.1);

    this.combat = new PlayerCombat({
      stats: this.stats, body: this.body, input: this.input, enemies: () => this.enemies, motor: this.motor, grapple: this.grapple, log,
      wristLock: this.wristLock,
      // 骨格（拳の位置）が無い間は、体の前 0.6m・高さ 1.2m を拳の代わりにする（VRM が付いたら anim.rig の手の位置に替わる）。
      attackOrigin: () => this.body.position.clone().addScaledVector(this.body.forward, 0.6).setY(this.body.position.y + 1.2),
      anim: { ComboStep: -1, cancelAim() {}, aimAt() {} },
    });

    // 三人称カメラ（Unity の ThirdPersonCamera）。target は彼女の位置と向き（Unity 空間）。
    const camWorld: CameraWorld = {
      isDown: () => self.stats.isDown,
      grappleKind: () => self.grapple.isGrappled ? self.grapple.kind : null,
      hipsPosition: () => self.body.position.clone().setY(self.body.position.y + RyonaConfig.instance.Camera.DownPivotHeight),
      project: opts.project,
      fov: opts.fov,
      sphereCast: opts.sphereCast,
    };
    this.cameraRig = new ThirdPersonCamera(this.body as CameraTarget, camWorld);
    this.wallCamera = new WallPinCamera({
      camera: this.cameraRig, head: () => this.wallHead?.() ?? null,
      fov: () => this.cameraRig.world.fov?.get() ?? 40, aspect: () => this.aspect(),
    });
    this.cameraRig.gateMaxX = this.camera.gateMaxX;
    this.cameraRig.gateMinX = this.camera.gateMinX;
    this.cameraDirector = new CameraDirector(this.cameraRig, this.stats, this.combat);
    this.cameraDirector.isHeldPunchCameraActive = () => this.heldPunch.isCameraActive;

    // 馬乗り・引き起こし（Unity の GroundMountAttack / GroundHaulUp）。
    // どちらも PlayerStats.groundMount を触るので、最後に統合した口を設定する。
    const mountEnv = {
      now: () => this.time,
      // 馬乗りの相手探し（倒れて 0.75 秒後から 0.2 秒ごと、いちばん近い 1 体）の中で引き起こしを判定する（Unity の FindAttacker）。
      tryHaul: (e: MountAttacker) => {
        if (!this.haul.shouldHaul(e as unknown as HaulAttacker)) return false;
        this.haul.begin(e as unknown as HaulAttacker);
        return true;
      },
      targetRigReady: () => !!this.onRigReady?.() && this.enemies.some(e => e.canMountDownedPlayer),
      // 馬乗り・引き起こしは、倒れた彼女の腰・頭の骨の位置へ寄る（Unity の TargetRig.Hips / Head）。骨が無い間は体の位置で代用する。
      hips: () => this.rigBones?.hips() ?? this.body.position.clone().setY(this.body.position.y + 0.2),
      head: () => this.rigBones?.head() ?? this.body.position.clone().setY(this.body.position.y + 0.2),
      herRight: () => ({ x: Math.cos(this.body.yaw), z: -Math.sin(this.body.yaw) }),
      isDown: () => this.stats.isDown,
      isDead: () => this.stats.isDead,
      isGettingUp: () => this.stats.isGettingUp,
      downIsForward: () => this.stats.downIsForward,
      getUpRequested: () => this.stats.getUpRequested,
      requestGetUp: () => this.stats.requestGetUp(),
      strugglePressed: () => this.struggleInput,
      onPunch: () => {
        const enemy = this.mount.attacker as unknown as EnemyBrain | null;
        if (!enemy) return;
        const punch = AttackLibrary.light();
        punch.flinch = 0;
        this.stats.receiveHit(enemy.state, punch, { position: enemy.position, brain: enemy });
      },
      onEnd: () => {},
    };
    const haulEnv = {
      targetRigReady: () => !!this.onRigReady?.(),
      hips: () => mountEnv.hips(),
      head: () => mountEnv.head(),
      isDead: () => this.stats.isDead,
      isDown: () => this.stats.isDown,
      isGettingUp: () => this.stats.isGettingUp,
      getUpRequested: () => this.stats.getUpRequested,
      strugglePressed: () => this.struggleInput,
      downIsForward: () => this.stats.downIsForward,
      camera: { requestCinematicShot: (pos: THREE.Vector3, target: THREE.Vector3, cut?: boolean, fov?: number, sharp?: number) => this.cameraRig.requestCinematicShot(pos, target, cut, fov, sharp) },
      attackerHead: () => (this.haul.attacker ? this.enemyHead?.(this.haul.attacker as unknown as EnemyBrain) ?? null : null),
      attackerChest: () => (this.haul.attacker ? this.enemyChest?.(this.haul.attacker as unknown as EnemyBrain) ?? null : null),
      herRoot: () => ({ x: this.body.position.x, z: this.body.position.z, forwardX: Math.sin(this.body.yaw), forwardZ: Math.cos(this.body.yaw) }),
      onBegin: () => {},
      onEnd: () => {},
      // 引き起こしが終わったら、起き上がらせて拘束へ直接つなぐ（C# の Finish: EndDownByHaul → Begin(Back / Pin) → TakeOverHold）。
      onFinish: (enemy: unknown, prone: boolean) => {
        const brain = enemy as EnemyBrain;
        this.stats.endDownByHaul();
        // うつ伏せの引き起こしは、固定ショットから拘束の寄りへ戻す補間が彼女の頭を通り抜けて画が空白になる（#240〜#247）。
        // 仰向けは補間の終点が遠い（5.7m）ので、切ると画が飛ぶ。うつ伏せだけカットする。
        if (prone) this.cameraRig.cutCinematicExit();
        if (!this.grapple.isGrappled && brain.isAlive) {
          const kind = prone ? GrappleKind.Pin : GrappleKind.Back;
          // 引き起こしから直接入った拘束であることを beginHold に渡す（成功時に haulHandoff へ移る）。
          this.grapple.haulHandoffSource = true;
          if (this.grapple.begin(brain, kind)) {
            brain.takeOverHold(Infinity);
            // begin の snapToCaptor が体を拘束の間合い（Pin は GrabStandoff 0.60m）へ寄せる。ここは haul.update の中で、
            // 直後の syncBody が motor の古い位置で体を上書きするので、寄せた位置を motor へ書き戻す（Unity は transform ひとつ）。
            // 書き戻さないと間合いが引き起こし中の 0.34m のまま残り、拘束役の体が顔の前に入った（haulprone の readable 13%）。
            const b = this.body.position;
            this.motor.position.x = b.x; this.motor.position.y = b.y; this.motor.position.z = b.z;
          }
          // 掴めなかったときは、次の（無関係な）拘束へ引き継がない。
          if (!this.grapple.isGrappled) this.grapple.haulHandoffSource = false;
        }
      },
    };
    this.mount = new GroundMountController(this.stats, mountEnv);
    this.haul = new GroundHaulController(this.stats, haulEnv);
    const controller = this;
    this.stats.groundMount = {
      get blocksGetUp() { return controller.groundMountBlocks(); },
      resetKnockdown() { controller.mount.resetKnockdown(); controller.haul.resetForKnockdown(); },
    };

    // 背後拘束の腹パン演出（HeldBellyPunchDirector）。位置合わせコルーチンはここで進める。
    const punchCoroutines = new Coroutines();
    const selfPunch = this;
    this.heldPunch = new HeldBellyPunchDirector({
      dt: () => this.lastDt,
      time: () => selfPunch.time,
      log,
      enemies: () => selfPunch.enemies,
      stats: this.stats,
      random: this.random,
      tryChain: () => {
        const handOff = new GrappleHandOff({ enemies: () => selfPunch.enemies, random: this.random });
        // 検証用: -handoffkind=pin / back で引き渡しの種類を固定する（Unity の GrappleHandOff と同じ）。
        const forcedKind = launch.value('handoffkind')?.trim().toLowerCase();
        if (forcedKind === 'pin' || forcedKind === 'back') handOff.forceKind = forcedKind;
        if (!handOff.decideAfterCombo(this.grapple.captor as EnemyBrain, this.grapple)) return false;
        return handOff.tryChain(this.grapple);
      },
      // 引き渡しは、カメラが演出の寄りから通常へ戻るのを待つ（C# の UpdateHandOff: IsFocusing / EffectDistanceScale ≠ 1 / EffectPivotOffset ≠ 0）。
      isCameraFocusing: () => this.cameraRig.isFocusing || Math.abs(this.cameraRig.effectDistanceScale - 1) > 1e-3 || Math.abs(this.cameraRig.effectPivotOffset) > 1e-3,
      coroutines: punchCoroutines,
      cameraOnHerRight: () => false,
      tryOrderFinisherAttack: zone => {
        const puncher = selfPunch.enemies.find(e => e.isAlive && e !== selfPunch.grapple.captor);
        if (!puncher) return false;
        return beginOrderedAttack(puncher, zone, false, true, 5, false, 0.24, {
          dt: () => selfPunch.lastDt, time: () => selfPunch.time, log,
        });
      },
      anim: () => this.heldAnim,
      setFinisherHoist: on => this.heldAnim?.setFinisherHoist(on),
      setFinisherBuckle: (seconds, depth) => this.heldAnim?.setFinisherBuckle(seconds, depth),
      beginCaptorEvade: (distance, seconds) => (this.grapple.captor as unknown as EnemyBrain | null)?.beginEvade(distance, seconds),
      forceDownForFinisher: (zone, distance, height) => {
        this.stats.clearHeldBellyDamage();
        this.stats.forceDown({
          seconds: 2.0, reason: zone === PunchZone.Face ? 'held-face-finisher' : 'held-belly-finisher',
          launchDistance: distance, launchHeight: height, forward: false,
        });
      },
      onFinisherImpact: zone => { log?.(`[HeldPunch] finisher hit ${zone}`); },
    });
    // 挟み撃ち（PinballDirector）と手首ロック連動の引き寄せ（WristPullDirector）。
    const pinballCfg = RyonaConfig.instance.Pinball;
    this.pinballTest = launch.has('pinballtest');
    this.pinball = new PinballDirector({
      enemies: () => this.enemies,
      playerPos: () => this.body.position,
      time: () => this.time,
      random: this.random,
      otherSequenceBusy: () => this.grapple.isGrappled || this.grapple.isHandingOff || this.stats.isDown || this.stats.isDead
        || (this.mount.attacker !== null && this.mount.attacker !== undefined),
      heldPunchActive: () => this.heldPunch.currentPhase !== HeldPunchPhase.Idle,
      log,
      // 受け止め成功: 拘束を解き、前後の敵を怯ませる（C# の Escape）。
      onEscape: () => {
        this.grapple.release();
        const light = AttackLibrary.light();
        light.damage = 0; light.flinch = 14;
        const f = this.pinball.frontEnemy, r = this.pinball.rearEnemy;
        f?.takeHit(this.stats.state, light);
        r?.takeHit(this.stats.state, light);
        this.pinball.cancel();
      },
      // 締めの一発（または保険）: 拘束を解いてうつ伏せに倒し、少しのあいだ倒れる彼女を寄りで見せる（C# の FinishOnHit / FinishFallback）。
      onFinish: () => {
        const front = this.pinball.frontEnemy;
        this.grapple.release();
        this.stats.forceDown({ seconds: CombatConstants.DownDuration, reason: 'pinball-finish', attacker: front as never, launchDistance: 0, launchHeight: 0, forward: true });
        this.pinballHoldFrameUntil = this.time + PinballFinishHoldSeconds;
        this.pinball.cancel();
      },
    }, new PinballRules(pinballCfg.Rounds, pinballCfg.Distance, pinballCfg.DistanceGain,
      pinballCfg.Speed, pinballCfg.SpeedGain, pinballCfg.WindowHalfSeconds, pinballCfg.WindowNarrowing));
    this.pinball.delayFirstStart(4);
    this.stats.hitReceived.on(result => {
      if (result.damage <= 0) return;
      const attacker = this.stats.lastAttackerBrain as EnemyBrain | null;
      this.pinball.onSandwichHit(attacker);
      this.pinball.onFinishHit(attacker);
      this.pinball.onOpeningHit(attacker);
    });
    this.wristPull = new WristPullDirector({
      enemies: () => this.enemies,
      herPos: () => this.body.position,
      herForward: () => this.body.forward,
      time: () => this.time,
      attackPressed: () => this.input.light || this.input.heavy || this.input.brk,
      log,
    });
    this.wristPull.test = launch.has('wristpulltest');
    this.wristPull.testCounter = launch.has('wristpullcounter');

    this.grapple.started.on(() => this.heldPunch.onGrappleStarted(this.grapple));
    this.grapple.heldThrowLanded.on(attacker => this.heldPunch.onHeldThrowLanded(attacker as unknown as EnemyBrain));
    this.grapple.released.on(() => this.heldPunch.onGrappleEnded());
    // タッグパンチの命中を演出へ渡す（EnemyBrain.Strike → PlayerStats.ReceiveHit のあとに来る）。
    this.stats.hitReceived.on(result => {
      const zone = this.stats.lastHitZone;
      if (zone === undefined || zone === null) return;
      if (this.heldPunch.currentPhase === HeldPunchPhase.Finisher || this.heldPunch.currentPhase === HeldPunchPhase.FinisherDodge) {
        this.heldPunch.onFinisherHit(zone);
      } else {
        this.heldPunch.onHit(zone);
      }
      void result;
    });

    this.encounter.start(this.enemies);
    this.hudView = this.hud.update(this.hudSnapshot(), 0);
  }

  get now(): number { return this.time; }

  /** 馬乗りのカメラを有効にする。head / hips は彼女の骨、figures は顔を隠しうる敵の体（FaceVisibility の遮蔽判定）。 */
  attachMountCamera(deps: Pick<MountCameraDeps, 'head' | 'hips' | 'figures' | 'nearClip'>): MountCamera {
    this.mountCamera = new MountCamera({ camera: this.cameraRig, now: () => this.time, ...deps });
    return this.mountCamera;
  }

  /** 馬乗りか引き起こしが彼女の起き上がりを止めているか。 */
  groundMountBlocks(): boolean {
    const m = this.mount.s;
    const h = this.haul.s;
    return (m.attackerPresent && m.stage >= 3) || (h.active && h.stage >= 2);
  }

  /** 1 フレーム進める。dt は秒。 */
  update(dt: number, input: SessionInput = {}): HudView {
    this.time += dt;
    this.lastDt = dt;
    this.struggleInput = !!input.struggle;

    // 戦闘の寄り引きと死亡演出。Unity の CameraDirector は Update（unscaled）で回る。
    // これを呼ばないと死亡時の 1.25 引き / -0.85 見下ろしと deathFramingActive が動かない。
    this.cameraDirector.update(input.unscaledDeltaTime ?? dt);

    this.stats.update(dt, { strugglePressed: input.struggle, moveSqrMagnitude: (input.moveX ?? 0) ** 2, godPressed: input.god });
    // 死亡したら馬乗りを終了する。mount.update は死亡時に呼ばれないため、ここで止めないと
    // mount.attacker が残り、死亡姿勢の上に馬乗りの腕・膝が乗り続ける。
    if (this.stats.isDead && this.mount.active) this.mount.resetKnockdown();
    // 馬乗り・引き起こしは「リグが準備できている倒れた彼女」に対してだけ始まる。
    if (this.stats.isDown && !this.stats.isDead) {
      const candidates = this.enemies.filter(e => e.isAlive && e.isActiveAndEnabled && e.canMountDownedPlayer);
      // 引き起こし中は馬乗りの検索をしない（Unity: GroundMountAttack の検索条件 !Haul.Active）。両方が同じ敵にかかると、引き起こしの姿勢が勝つ。
      // 引き起こしの判定は馬乗りの相手探しの中（mountEnv.tryHaul）。以前はここで毎フレーム・候補全員に確率 0.35 を振っていたので、
      // 倒れた 1 フレーム後にほぼ必ず引き起こしになり、Unity のように馬乗りへ進むことがなかった。
      if (!this.haul.active || this.mount.active) this.mount.update(dt, candidates as MountAttacker[]);
      this.haul.update(dt);
      // 打撃の当たり判定（拳から頭までの距離は描画側の骨が分かったときに渡す）。
      if (!this.mountStrikeExternal) this.resolveMountStrike();
      const rolling = this.mount.active && this.mount.s.stage === GMBeat.Roll;
      if (this.mountRollActive && !rolling) {
        // うつ伏せ→仰向けのロールが終わったら判定側も仰向けへ。ここを更新しないと、
        // 殴打の瞬間に poseDown が「まだうつ伏せ」として再び前へ崩れる。
        this.stats.finishGroundRoll();
        this.heldAnim?.finishGroundRoll?.();
      }
      this.mountRollActive = rolling;
    }
    // ロール中に死亡・強制起床した（mount.update を呼ばないのでロール終了を観測できない）。
    // ここを戻さないと、次にダウンしたときロールが「終わった」扱いで finishGroundRoll が空振りする。
    if (!this.mount.active) this.mountRollActive = false;
    // 掴まれている間は、掴みが体を動かす（引き寄せ・押し出し）ので、body の位置が正。モーターへ書き戻す。
    this.syncBody();
    this.grapple.update(dt, this.time, !!input.struggle);
    this.wall.update(dt);
    // 敵（EnemyBrain）が膝を打ち切ったことを WallDirector へ伝える（C# の OnWallKneesFinished に相当する結線）。
    // これが無いと膝待ちのタイムアウト（30 秒）まで二人目が呼ばれず、二人がかりが始まる前に拘束時間が切れる。
    const ws = this.grapple.session;
    if (ws.isWall && ws.stage === WallStage.Held) {
      if (!this.kneesReported && this.grapple.kneeCount >= CombatConstants.PinKneeCount) {
        this.kneesReported = true;
        this.wall.onWallKneesFinished();
      }
    } else {
      this.kneesReported = false;
    }
    if (this.grapple.isGrappled) {
      const b = this.body.position;
      this.motor.position.x = b.x; this.motor.position.y = b.y; this.motor.position.z = b.z;
    }

    this.heldPunch.update(dt, this.grapple);
    this.driveHeldPunchCamera();
    this.driveLanePinCamera(dt);
    this.driveBearHugShot();
    this.input.light = !!input.light;
    this.input.heavy = !!input.heavy;
    this.input.brk = !!input.brk;
    // 手首ロック・挟み撃ち・引き寄せ（C# の Update 順: PlayerWristLock / PinballDirector / WristPullDirector）。
    this.wristLock.update(dt, this.enemies);
    this.updatePinball(dt);
    // 挟み撃ちの開始で掴まれたとき、掴みが動かした彼女の位置をモーターへ書き戻す（次のフレームで古い位置に戻されないように）。
    if (this.grapple.isGrappled) { const b = this.body.position; this.motor.position.x = b.x; this.motor.position.y = b.y; this.motor.position.z = b.z; }
    this.wristPull.update(dt, this.grapple, this.wristLock.isLocked, this.stats.isDown, this.stats.isDead);
    this.combat.update(dt, this.time);
    this.motor.moveScale = this.wristLock.moveScale;
    this.motor.update(dt, { moveX: input.moveX ?? 0 });
    this.syncBody();

    for (const e of this.enemies) e.update(dt);
    for (const e of this.enemies) e.lateUpdate(dt);

    this.encounter.update(dt);
    this.lock.lateUpdate();

    this.hudView = this.hud.update(this.hudSnapshot(), dt, !!input.restart);
    if (this.hudView.restoreRequested) this.stats.restoreAll();

    // カメラはLateUpdate（Unity と同じく、全ての状態が決まったあとに構図を決める）。
    this.cameraRig.gateMaxX = this.camera.gateMaxX;
    this.cameraRig.gateMinX = this.camera.gateMinX;
    const frame: CameraFrame = {
      deltaTime: dt,
      unscaledDeltaTime: input.unscaledDeltaTime ?? dt,
      time: this.time,
      scroll: input.scroll,
      look: input.look,
    };
    // 壁押さえつけ中は、顔が読める固定のショットを要求する（Unity の PinHoldPose.LateUpdate のカメラ部分）。
    const wsn = this.grapple.session;
    if (wsn.isWall && this.grapple.captor) {
      const captor = this.grapple.captor as unknown as EnemyBrain;
      const assist = (wsn.assist ?? null) as unknown as EnemyBrain | null;
      this.wallCamera.update({
        isWallTransition: wsn.isWallTransition, isWallToss: wsn.isWallToss, wallPhase: wsn.stage,
        wallPhaseProgress: wsn.stageProgress, wallSlideWeight: wsn.wallSlideWeight, wallTossLower: wsn.wallTossLower,
        wallFaceZ: this.wall.wallFaceZ, kneePulse: this.grapple.kneePulse, wallEntranceLook: this.wall.wallEntranceLook,
        wallSplitWeight: wsn.splitWeight, wallSplitWeightR: wsn.splitWeightR, wallGangWeight: wsn.gangWeight,
        wallSplitCameraPushTarget: this.wall.wallSplitCameraPushTarget,
      }, this.body.position, this.body.forward, captor.position, this.heightOfFn?.(captor as unknown as EnemyBrain) ?? 1.75, assist ? assist.position : null, assist, input.unscaledDeltaTime ?? dt);
      this.wallCameraActive = true;
    } else if (this.wallCameraActive) {
      this.wallCamera.reset();
      this.wallCameraActive = false;
    }
    // 馬乗り中は、顔が読める画を選んで固定する（Unity の GroundMountAttack.LateUpdate）。cameraRig.update の前に要求する。
    if (this.mountCamera) {
      const m = this.mount.s;
      const mounting = this.stats.isDown && !this.stats.isDead && this.mount.active;
      if (mounting) {
        m.downIsForward = this.stats.downIsForward;
        this.mountCamera.update(m.stage, mountProgress(m), mountFear(m), m.downIsForward, null, input.unscaledDeltaTime ?? dt);
        this.mountCameraActive = true;
      } else if (this.mountCameraActive) {
        this.mountCamera.reset();
        this.mountCameraActive = false;
      }
    }
    this.cameraRig.update(frame);
    return this.hudView;
  }

  /** 腹パンの連撃・トドメ・崩れのあいだ、顔と上半身へ寄った構図を毎フレーム保つ（C# の HoldFraming / ApplyCollapseCamera）。 */
  private driveHeldPunchCamera(): void {
    const hp = this.heldPunch;
    if (!hp.isCameraActive) return;
    const input = {
      zone: hp.comboZone, herX: this.stats.position.x, facingX: this.stats.forward.x,
      impactPulse: hp.impactPulse, finisherShotBlend: hp.finisherShotBlend,
      pose: this.heldPunchPose?.() ?? { bodyFold: 0, bodyFatigue: 0, bodyLift: 0, bodyDangle: 0, finisherHoist: 0 },
    };
    const c = this.heldPunchCamera;
    const seconds = hp.currentPhase === HeldPunchPhase.Collapse ? 2.4 : 0.5;
    this.cameraRig.holdFocus(c.shotDistanceScale(input), c.shotPivot(input), c.focusX(input), seconds, c.shotPitch(input), c.focusYaw(input));
  }

  /** レーンの押さえつけ（壁以外）のあいだ、彼女を画の端へずらした寄りと、膝の間の斜め前の固定ショットを保つ（PinHoldPose のカメラ）。 */
  private driveLanePinCamera(dt: number): void {
    const g = this.grapple;
    const captor = g.captor as unknown as EnemyBrain | null;
    const active = g.isGrappled && g.kind === GrappleKind.Pin && !g.isWallPin && !!captor && captor.isPinning && !this.heldPunch.isCameraActive;
    if (!active) {
      if (this.lanePinActive) { this.lanePinCamera?.reset(); this.lanePinActive = false; }
      return;
    }
    this.lanePinActive = true;
    this.lanePinCamera ??= new LanePinCamera(this.cameraRig);
    this.lanePinCamera.update(dt, {
      herPos: new THREE.Vector3(this.stats.position.x, this.stats.position.y, this.stats.position.z),
      herForward: new THREE.Vector3(this.stats.forward.x, this.stats.forward.y, this.stats.forward.z), himPos: captor!.pos,
      kneePulse: g.kneePulse, isPreparingHandOff: g.isPreparingPinHandOff,
    });
  }

  private syncBody(): void {
    const p = this.motor.position;
    this.body.position.set(p.x, p.y, p.z);
    // ベルトの向きは motor が持つ（左右の入力で ±X）。
    if (this.motor.beltFacing && !this.grapple.isGrappled) this.body.yaw = this.motor.laneFacingSign >= 0 ? Math.PI / 2 : -Math.PI / 2;
    this.body.forward.set(Math.sin(this.body.yaw), 0, Math.cos(this.body.yaw));
    // PlayerStats の位置と向き（腹パンの発注が「正面寄りの敵」を探す・被弾の向き・ノックバックが読む）。同期しないと原点・+Z のままになる。
    this.stats.position = { x: p.x, y: p.y, z: p.z };
    this.stats.forward = { x: this.body.forward.x, y: 0, z: this.body.forward.z };
  }

  /** 距離が最も近い、生きている敵。 */
  nearestEnemy(): EnemyBrain | null {
    let best: EnemyBrain | null = null;
    let bestD = Infinity;
    for (const e of this.enemies) {
      if (!e.isAlive) continue;
      const d = e.position.distanceTo(this.body.position);
      if (d < bestD) { bestD = d; best = e; }
    }
    return best;
  }

  /** 挟み撃ちの毎フレーム（PinballDirector.Update）。 */
  private updatePinball(dt: number): void {
    const cfg = RyonaConfig.instance.Pinball;
    const p = this.pinball;
    if (p.isActive) {
      const f = p.frontEnemy, r = p.rearEnemy;
      if (f && r) {
        // Unity の FrameCamera（PinballDirector.cs:622）: 前後の敵の中間を映す寄り（0.46 / 注視点 0 / 0.3 秒）。
        // 彼女が画の端へ寄らないよう、中心を彼女から離しすぎない範囲に限る（feel/pinballCamera.ts）。
        this.cameraRig.holdFocus(PinballShotDistanceScale, PinballShotPivot, pinballFocusX(f.pos.x, r.pos.x, this.body.position.x), PinballShotSeconds);
      }
      this.pinballCameraActive = true;
      // 受け止めの入力（逃げる）。挟み撃ちの最中は効かない（逃げ場がない）。
      if (!p.isInSandwich && (this.input.light || this.input.heavy || this.input.brk)) p.brace(this.time);
    } else if (this.pinballCameraActive) {
      // Unity の Cancel（PinballDirector.cs:619）: 挟み撃ちが終わったら寄りをその場で戻す（残り時間の減衰を待たない）。
      this.pinballCameraActive = false;
      this.cameraRig.holdFocus(1, 0, 0, 0);
    }
    // 締めのあと少しの間は、倒れる彼女を寄りで見せる（Unity の FinishHoldSeconds 1.2 秒のあいだ 0.55）。
    if (!p.isActive && this.time < this.pinballHoldFrameUntil) {
      this.cameraRig.holdFocus(PinballFinishDistanceScale, 0, this.body.position.x, PinballShotSeconds);
    }
    if (this.pinballTest) { p.updateTest(this.grapple, cfg.CooldownSeconds, this.stats.isDown, dt); return; }
    p.update(dt, this.grapple, cfg.Chance, cfg.CooldownSeconds);
  }

  /**
   * ベアハッグ中は、抱えている敵の体が彼女の顔を隠す。Unity の BearHugPose.LateUpdate（実行順 21000）と
   * 同じく、二人の上体と背中へ回した腕が入る寄りを毎フレーム保つ（feel/bearHugCamera.ts）。
   * 条件も Unity に合わせる: 彼女がベアハッグで拘束され、その拘束役が実際に抱えている間だけ。
   */
  private driveBearHugShot(): void {
    const g = this.grapple;
    if (!g.isGrappled || g.kind !== GrappleKind.BearHug) return;
    const captor = g.captor as unknown as EnemyBrain | null;
    if (!captor || !captor.isBearHugging) return;
    driveBearHugCamera(this.cameraRig, this.body.position.x, this.body.forward.x, g.squeezePulse);
  }

  private hudSnapshot(): HudSnapshot {
    const s = this.stats;
    const enemy = this.nearestEnemy();
    const e = this.encounter;
    const g = this.grapple;
    return {
      player: {
        hp: s.state.hp, maxHp: s.state.maxHp, flinch: s.state.flinch, heldBellyDamage: s.heldBellyDamage, hasHeldBellyDown: s.hasHeldBellyDown,
        isDown: s.isDown, isDead: s.isDead, godMode: s.godMode, isStunned: s.isStunned,
      },
      enemy: enemy ? { hp: enemy.state.hp, maxHp: enemy.state.maxHp, phase: enemy.phase as EnemyPhase } : null,
      grapple: {
        isGrappled: g.isGrappled, isHandingOff: g.isHandingOff, kind: g.kind, isWallPin: g.isWallPin, progress: g.progress,
        requiredInputs: g.requiredInputs, inputCount: g.inputCount, isStruggleSuppressed: g.isStruggleSuppressed,
        isWallTransition: g.session.isWallTransition, wallPhase: g.session.stage, frontEscapeRemaining: g.frontEscapeRemaining,
        isPreparingPinHandOff: g.isPreparingPinHandOff, isWallGangActive: g.session.gangActive, wallGangHits: g.session.gangHits,
        wallGangTotal: g.session.gangTotal, isWallSplitActive: g.session.isSplitActive,
        // 壁 2 人がかりの 6 発カウント（wallDirector が s.splitHits++ で更新する）。
        wallSplitHits: g.session.splitHits,
        // 猶予の残り秒（wallPauseActive の間だけ limitRemaining を返す）。
        wallPauseRemaining: this.wall.wallPauseRemaining,
        // WallSequenceActive。時間切れの解放を止めている間だけ true。
        isWallSequenceActive: g.session.wallSequenceActive,
        hasTimeLimit: g.hasTimeLimit, remaining: g.remaining,
      },
      // 馬乗りと引き起こし。escapeProgress は「もがきの進み具合」で、
      // コントローラが持つ struggles を必要入力数（馬乗り 6・引き起こし 8）で割った値。
      mount: this.mount.active ? {
        blocksGetUp: blocksGetUp(this.mount.s),
        stage: this.mount.s.stage,
        escapeProgress: Math.max(0, Math.min(1, this.mount.s.struggles / 6)),
        haul: this.haul.active ? {
          blocksGetUp: haulBlocksGetUp(this.haul.s),
          escapeProgress: Math.max(0, Math.min(1, this.haul.s.struggles / HaulEscapeInputs)),
        } : null,
      } : null,
      bellyPunch: {
        isCameraActive: this.heldPunch.isCameraActive,
        isThrowIncoming: this.heldPunch.currentPhase === HeldPunchPhase.WaitingThrow,
        isFinisherActive: this.heldPunch.currentPhase === HeldPunchPhase.Finisher ||
          this.heldPunch.currentPhase === HeldPunchPhase.FinisherDodge,
        isPerforming: this.heldPunch.isPerforming,
        isFaceCombo: this.heldPunch.comboZone === PunchZone.Face,
        comboHitsLanded: this.heldPunch.comboHitsLanded,
        comboHitsTotal: this.heldPunch.comboHitsTotal,
        nextThrowRemaining: this.heldPunch.nextThrowRemaining,
      },
      encounter: {
        kills: e.kills, alive: e.alive, wave: e.wave, cleared: e.cleared, arenaMovingNext: e.arenaMovingNext, nextWaveRemaining: e.nextWaveRemaining,
        stageCleared: e.stageCleared, clearTimeSeconds: e.clearTimeSeconds, bestClearSeconds: e.bestClearSeconds,
      },
      screenLocked: this.lock.isLocked,
      lockRoom: this.lock.isLocked ? this.motor.forwardLimitX - this.motor.position.x : null,
      wrist: { isLocked: this.wristLock.isLocked, inputs: this.wristLock.inputs, inputsToBreak: this.wristLock.inputsToBreak, remaining: this.wristLock.remaining },
      unscaledTime: this.time,
    };
  }
}

export type { CombatState, AttackData };

