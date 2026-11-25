// InputReader.cs の移植。入力の薄いラッパ。Unity の新 Input System / 旧 Input Manager の代わりに、ブラウザのキーボード・マウス・ゲームパッドを読む。
// 「押された瞬間」（wasPressedThisFrame）は、フレームの頭で beginFrame()、終わりで endFrame() を呼ぶことで作る。
// 自動検証用の強制入力（-holdmove / -holdright / -holdattack / -holdlight / -leftpunch / -holdmash）は、起動引数（URL クエリ）から立てる。
import type { CombatInput } from './playerCombat';

/** イベントを受けるもの（window / canvas / テストの偽物）。 */
export interface InputEventTarget {
  addEventListener(type: string, listener: (e: any) => void): void;
  removeEventListener(type: string, listener: (e: any) => void): void;
}

/** Gamepad の最小の形。標準マッピング: ボタン 0 = 下(A) / 2 = 左(X) / 3 = 上(Y) / 9 = スタート、軸 0,1 = 左スティック / 2,3 = 右スティック。 */
export interface GamepadLike {
  readonly axes: readonly number[];
  readonly buttons: readonly { readonly pressed: boolean }[];
}

/** 起動引数の読み取り（LaunchOptions の必要な部分）。 */
export interface InputLaunchOptions {
  has(name: string): boolean;
  tryFloat(name: string): number | undefined;
}

export interface Vec2 { x: number; y: number }

export interface InputReaderOptions {
  launch?: InputLaunchOptions;
  target?: InputEventTarget | null;
  gamepads?: () => readonly (GamepadLike | null)[];
  /** 経過時間に依らない時計（Time.unscaledTime）。秒。 */
  now?: () => number;
  log?: (message: string) => void;
}

const AutoAttackNames = ['light', 'heavy', 'break'] as const;
const PadSouth = 0, PadWest = 2, PadNorth = 3, PadStart = 9;

export class InputReader implements CombatInput {
  // --- 自動検証用の入力注入。キーを押せない環境（バッチ起動・自動撮影）で「歩き」「攻撃」を再現する ---
  /** 歩き続ける（-holdmove）。 */
  forceMove = false;
  /** ベルト（横スクロール）の確認用に、右（+X）へ歩き続ける（-holdright）。 */
  forceRight = false;
  /** 弱 → 強 → 崩し を順番に自動で振る（-holdattack）。 */
  forceAttack = false;
  /** 弱だけを押し続ける（-holdlight。3 段コンボの確認用）。 */
  forceLightOnly = false;
  /** 弱を必ず左で打つ（-leftpunch。2 段目の姿勢確認用）。 */
  forceLeftPunch = false;
  /** 自動のレバガチャ（-holdmash）。掴まれたときの振りほどきを再現する。 */
  forceMash = false;

  private autoAttackTimer = 1.2;
  private autoAttackInterval = 1.6;
  private autoAttackStep = 0;
  private autoAttackPending = false;
  private nextMash = 0;

  private readonly down = new Set<string>();
  private readonly pressedThisFrame = new Set<string>();
  private padPrev: boolean[] = [];
  private padPressed: boolean[] = [];
  private mouseDx = 0;
  private mouseDy = 0;
  private wheelY = 0;
  private readonly now: () => number;
  private readonly gamepads: () => readonly (GamepadLike | null)[];
  private readonly log: ((message: string) => void) | null;
  private readonly listeners: [string, (e: any) => void][] = [];
  private target: InputEventTarget | null = null;

  constructor(opts: InputReaderOptions = {}) {
    const launch = opts.launch;
    if (launch) {
      this.forceMove = launch.has('holdmove');
      this.forceRight = launch.has('holdright');
      this.forceLightOnly = launch.has('holdlight');
      this.forceLeftPunch = launch.has('leftpunch');
      this.forceAttack = launch.has('holdattack');
      this.forceMash = launch.has('holdmash');
      // 自動攻撃の間隔（秒）。硬直の食い込みを試すときに短くする。
      const interval = launch.tryFloat('attackinterval');
      if (interval !== undefined && interval > 0.05) this.autoAttackInterval = interval;
    }
    this.now = opts.now ?? (() => performance.now() / 1000);
    this.gamepads = opts.gamepads ?? (() => (typeof navigator !== 'undefined' && navigator.getGamepads ? (navigator.getGamepads() as readonly (GamepadLike | null)[]) : []));
    this.log = opts.log ?? null;
    if (this.forceMove || this.forceRight || this.forceAttack || this.forceLightOnly)
      this.log?.(`[Input] 強制入力 move=${this.forceMove} right=${this.forceRight} attack=${this.forceAttack} interval=${this.autoAttackInterval.toFixed(2)}`);
    if (opts.target) this.attach(opts.target);
  }

  // ------------------------------------------------------------------ イベントの購読
  attach(target: InputEventTarget): void {
    this.detach();
    this.target = target;
    const add = (type: string, fn: (e: any) => void) => { target.addEventListener(type, fn); this.listeners.push([type, fn]); };
    add('keydown', e => {
      const code = String(e.code ?? '');
      if (!this.down.has(code)) this.pressedThisFrame.add(code);
      this.down.add(code);
    });
    add('keyup', e => { this.down.delete(String(e.code ?? '')); });
    add('blur', () => { this.down.clear(); });
    add('mousemove', e => { this.mouseDx += Number(e.movementX ?? 0); this.mouseDy += Number(e.movementY ?? 0); });
    // ホイールは上が正（Unity の mouse.scroll.y）。ブラウザの deltaY は下が正なので反転する。
    add('wheel', e => { this.wheelY += -Number(e.deltaY ?? 0); });
  }

  detach(): void {
    for (const [type, fn] of this.listeners) this.target?.removeEventListener(type, fn);
    this.listeners.length = 0;
    this.target = null;
    this.down.clear();
    this.pressedThisFrame.clear();
  }

  // ------------------------------------------------------------------ フレームの区切り
  /** フレームの頭で呼ぶ。ゲームパッドのボタンの「押された瞬間」を作る。自動攻撃のタイマーも進める。 */
  beginFrame(dt = 0): void {
    const pad = this.pad();
    const n = Math.max(this.padPrev.length, pad ? pad.buttons.length : 0);
    this.padPressed = [];
    const cur: boolean[] = [];
    for (let i = 0; i < n; i++) {
      const pressed = !!pad && !!pad.buttons[i]?.pressed;
      cur[i] = pressed;
      this.padPressed[i] = pressed && !this.padPrev[i];
    }
    this.padPrev = cur;
    if (dt > 0) this.tickAutoAttack(dt);
  }

  /** フレームの終わりで呼ぶ。押された瞬間・マウスの移動量・ホイールを捨てる。 */
  endFrame(): void {
    this.pressedThisFrame.clear();
    this.mouseDx = 0;
    this.mouseDy = 0;
    this.wheelY = 0;
  }

  private pad(): GamepadLike | null {
    for (const g of this.gamepads()) if (g) return g;
    return null;
  }

  // ------------------------------------------------------------------ 自動攻撃
  /** 1.6 秒ごとに「次に撃つ攻撃」を 1 つ予約する。 */
  tickAutoAttack(dt: number): void {
    if (!this.forceAttack && !this.forceLightOnly) return;
    this.autoAttackTimer -= dt;
    if (this.autoAttackTimer > 0) return;
    this.autoAttackTimer = this.autoAttackInterval;
    this.autoAttackPending = true;
  }

  /** 予約された攻撃が「今の種類」と一致したときだけ消費する。硬直や被弾で押せない間は予約を保持し、空いた最初のフレームで撃つ。 */
  private autoPressed(kind: number): boolean {
    if ((!this.forceAttack && !this.forceLightOnly) || !this.autoAttackPending) return false;
    const want = this.forceLightOnly ? 0 : this.autoAttackStep % AutoAttackNames.length;
    if (want !== kind) return false;
    this.autoAttackPending = false;
    this.autoAttackStep++;
    this.log?.(`[Input] auto attack ${AutoAttackNames[want]}`);
    return true;
  }

  // ------------------------------------------------------------------ 読み取り
  private isDown(...codes: string[]): boolean { return codes.some(c => this.down.has(c)); }
  private keyPressed(code: string): boolean { return this.pressedThisFrame.has(code); }
  private padDown(button: number): boolean { return !!this.padPressed[button]; }

  /** 移動入力（x = 右が正、y = 上が正）。キーボードとパッドを同時に使っても壊れないよう、長さ 1 へ丸める。 */
  move(): Vec2 {
    if (this.forceMove) return { x: 0, y: 1 };
    if (this.forceRight) return { x: 1, y: 0 };

    const v = { x: 0, y: 0 };
    if (this.isDown('KeyW', 'ArrowUp')) v.y += 1;
    if (this.isDown('KeyS', 'ArrowDown')) v.y -= 1;
    if (this.isDown('KeyD', 'ArrowRight')) v.x += 1;
    if (this.isDown('KeyA', 'ArrowLeft')) v.x -= 1;

    // パッド対応。左スティックの遊び（0.2）を切ってから足す。
    const pad = this.pad();
    if (pad) {
      const sx = pad.axes[0] ?? 0, sy = -(pad.axes[1] ?? 0); // ブラウザは下が正
      if (sx * sx + sy * sy > 0.04) { v.x += sx; v.y += sy; }
    }

    const len = Math.hypot(v.x, v.y);
    if (len > 1) { v.x /= len; v.y /= len; }
    return v;
  }

  lightPressed(): boolean { return this.autoPressed(0) || this.keyPressed('KeyJ') || this.padDown(PadSouth); }
  heavyPressed(): boolean { return this.autoPressed(1) || this.keyPressed('KeyK') || this.padDown(PadWest); }
  breakPressed(): boolean { return this.autoPressed(2) || this.keyPressed('KeyL') || this.padDown(PadNorth); }
  restartPressed(): boolean { return this.keyPressed('KeyR') || this.padDown(PadStart); }
  /** ゴッドモードの切り替え（G）。 */
  godPressed(): boolean { return this.keyPressed('KeyG'); }
  /** 押さえつけの確認用（P キー）。 */
  pinTestPressed(): boolean { return this.keyPressed('KeyP'); }

  /** 掴まれた状態でのレバガチャ。攻撃キー（J/K/L）とスペースのどれでも 1 回と数える。左右移動キーは移動とぶつかるので数えない。 */
  strugglePressed(): boolean {
    if (this.autoMash()) return true;
    return this.lightPressed() || this.heavyPressed() || this.breakPressed() || this.keyPressed('Space');
  }

  private autoMash(): boolean {
    if (!this.forceMash) return false;
    const t = this.now();
    if (t < this.nextMash) return false;
    this.nextMash = t + 0.11; // 1 秒に約 9 回
    return true;
  }

  /** マウスの移動量（ピクセル）。右スティックは桁をそろえるため 12 倍して足す。 */
  lookDelta(): Vec2 {
    const d = { x: this.mouseDx, y: this.mouseDy };
    const pad = this.pad();
    if (pad) {
      const sx = pad.axes[2] ?? 0, sy = pad.axes[3] ?? 0;
      if (sx * sx + sy * sy > 0.04) { d.x += sx * 12; d.y += sy * 12; }
    }
    return d;
  }

  /** 縦のマウスホイール入力。上が正、下が負。 */
  scrollDelta(): number { return this.wheelY; }
}
