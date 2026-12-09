// PlayerMotor.cs（Unity: RyonaGame/Runtime）の移植。横移動・重力・ノックバック・ダウンの放物線・レーン（奥行き）。
//
// Unity の CharacterController は使わず、床（y = 0）だけの運動学で動かす（当たり判定は元々カプセルと数回のキャストだけ）。
// 移植したもの: 移動（加速・ベルトの向き・左右の限界）、重力、Knockback、LaunchBack、レーンの z 固定と上書き。
// 踏み込み（Lunge）も移した（足の位置のログのためにリグを読む部分は除く）。
// 移植していないもの: ベルトでない向き変えの Slerp（BeltFacing = false）、PlayerWristLock の移動倍率は引数で受ける。
import { RyonaConfig } from './config/ryonaConfig';
import { Mathf } from './mathf';
import { PlayerStats, Vec3 } from './playerStats';

export interface MotorInput {
  /** 左右の入力（-1..1）。横一列の戦闘なので奥行きには動かない。 */
  moveX?: number;
}

export class PlayerMotor {
  // 設定（RyonaConfig.Motor）。Unity では NonSerialized の実行時値で、OnConfigChanged で再適用される。
  baseSpeed = 4.2;
  acceleration = 28;
  turnSpeed = 14;
  gravity = -22;
  /** ベルト用の向き。奥行きに動くときは向きを変えず、左右入力でだけ向き直る。 */
  beltFacing = true;

  /** 左右の限界（ベルトの画面の端）。 */
  forwardLimitX = Number.POSITIVE_INFINITY;
  backLimitX = Number.NEGATIVE_INFINITY;

  /** 位置。y は床からの高さ。 */
  position: Vec3 = { x: 0, y: 0, z: 0 };
  /** 向き（+1 = +X を向く、-1 = -X）。 */
  facingSign = 1;
  /** 移動中か。歩き / 待機の姿勢切替に使う。 */
  isMoving = false;
  /** 移動倍率（PlayerWristLock.MoveScale）。 */
  moveScale = 1;

  private velocityX = 0;
  private verticalVelocity = 0;
  private grounded = true;

  // レーン（奥行き）。通常は laneZ に固定。演出が必要なときだけ上書きする。
  private _laneZ = 0;
  private _hasLaneZOverride = false;
  private _laneZOverride = 0;

  // 攻撃の踏み込み（root を前へ出す）
  private lungeSpeed = 0;
  private lungeLeft = 0;
  private _lungeTravel = 0;
  private lungeFade = 0;

  // ノックバック
  private knockDir: Vec3 = { x: -1, y: 0, z: 0 };
  private knockSpeed = 0;
  private knockLeft = 0;

  // ダウンの放物線
  private launchUp = 0;
  private launchLeft = 0;

  log: ((message: string) => void) | null = null;

  constructor(readonly stats: PlayerStats) {
    this.applyConfig();
    // 設定が変わったら再適用する（Unity: ConfigurableMonoBehaviour.OnConfigChanged）
    RyonaConfig.onChanged(() => this.applyConfig());
  }

  applyConfig(): void {
    const m = RyonaConfig.instance.Motor;
    this.baseSpeed = m.BaseSpeed;
    this.acceleration = m.Acceleration;
    this.turnSpeed = m.TurnSpeed;
    this.gravity = m.Gravity;
    this.beltFacing = m.BeltFacing;
  }

  // ---------------------------------------------------------------- レーン
  get laneZ(): number { return this._laneZ; }
  get hasLaneZOverride(): boolean { return this._hasLaneZOverride; }
  get laneZOverride(): number { return this._laneZOverride; }

  /** 開始時の位置から、通常のレーンの z を決める（Unity の Awake）。 */
  placeAt(position: Vec3): void {
    this.position = { ...position };
    this._laneZ = position.z;
    this.velocityX = 0;
    this.verticalVelocity = 0;
    this.grounded = position.y <= 0.0001;
    this.knockLeft = 0;
    this.launchLeft = 0;
    this._hasLaneZOverride = false;
  }

  setLaneZOverride(z: number): void {
    this._hasLaneZOverride = true;
    this._laneZOverride = z;
  }

  clearLaneZOverride(): void {
    this._hasLaneZOverride = false;
  }

  /** 向きをレーンの向きに合わせる。 */
  snapToLaneFacing(): void {
    this.facingSign = this.facingSign >= 0 ? 1 : -1;
  }

  // ---------------------------------------------------------------- 踏み込み
  /** 踏み込みで実際に前へ出た距離。足を床に残すために Animator が読む。踏み込みが終わると 0 へ戻る（足が体の下へ寄る）。 */
  get lungeTravel(): number { return this._lungeTravel; }
  /** ベルトの向き（+1 / -1）。攻撃は画面の左右へ出す。 */
  get laneFacingSign(): number { return this.facingSign; }

  /**
   * 攻撃の踏み込み。発生の瞬間までに distance ぶん前へ出る。当たり判定は root の位置で決まるので、出た分だけ間合いが伸びる。
   * 相手はキャラクタコントローラが押し返す（ここでは床だけの運動学なので、押し返しは呼び出し側）。
   */
  lunge(distance: number, seconds: number, attackId: string | null = null): void {
    if (distance <= 0 || seconds <= 0.01) return;
    this.lungeSpeed = distance / seconds;
    this.lungeLeft = seconds;
    // 前の踏み込みの戻しが終わる前に次が来ても、足を跳ばさないよう 0 に戻さない。
    this.lungeFade = distance / 0.22; // 0.22 秒かけて足を体の下へ戻す
    this.log?.(`[Lunge] start ${attackId ?? ''} ${distance.toFixed(2)}m / ${seconds.toFixed(2)}s`);
  }

  // ---------------------------------------------------------------- ノックバック・吹き飛ばし
  /** 空中にいるか（演出側が「飛ばされている」姿勢を選ぶのに使う）。 */
  get isAirborne(): boolean { return this.launchLeft > 0; }

  /**
   * 突き飛ばす。怯んでいても止めない（その場に残すと包囲されて袋叩きになる）。
   * 奥行き（z）と高さには動かさず、左右の向きだけを使う。
   */
  knockback(distance: number, seconds: number, direction: Vec3 | null = null): void {
    if (distance <= 0 || seconds <= 0.01) return;
    const d = direction ?? { x: -this.facingSign, y: 0, z: 0 };
    const x = d.x; // y・z は捨てる
    this.knockDir = Math.abs(x) * Math.abs(x) > 1e-4 ? { x: Math.sign(x), y: 0, z: 0 } : { x: -1, y: 0, z: 0 };
    this.knockSpeed = distance / seconds;
    this.knockLeft = seconds;
    this.log?.(`[Knockback] ${distance.toFixed(2)}m / ${seconds.toFixed(2)}s`);
  }

  /**
   * 後ろへ放物線を描いて吹き飛ばす。height は最高到達点（m）。
   * 滞空時間は重力から決まるので、distance の水平移動をその時間で割って飛ばす。
   */
  launchBack(distance: number, height: number, direction: Vec3 | null = null): void {
    const g = Math.abs(this.gravity) > 0.01 ? Math.abs(this.gravity) : 22;
    this.launchUp = Math.sqrt(2 * g * Math.max(0.05, height));
    const air = (2 * this.launchUp) / g;
    this.launchLeft = air;
    // 上向きの初速を渡す（以降は update の重力が放物線を作る）
    this.verticalVelocity = this.launchUp;
    this.grounded = false;
    this.knockback(distance, air, direction);
    this.log?.(`[Launch] ${distance.toFixed(2)}m h=${height.toFixed(2)} air=${air.toFixed(2)}s`);
  }

  // ---------------------------------------------------------------- 毎フレーム
  update(dt: number, input: MotorInput = {}): void {
    if (this.stats.isDead) {
      // 死んでも横には動かないが、重力は止めない。空中で HP が尽きたときに
      // その高さで固まると死体が浮いたままになるので、地面まで落として着地させる。
      this.haltHorizontalMotion();
      this.applyGravity(dt);
      // 空中扱いは残り時間ぶんだけ続ける（演出側が「飛ばされながら落ちる」姿勢を選べる）。
      this.tickLaunchTime(dt);
      this.applyLane();
      return;
    }

    // 掴まれている間は動けない（レバガチャだけ受け付ける）。踏み込み・ノックバック・吹き飛びの残りはここで切る
    // （減らさずに抱えていると、解放直後に不意に滑り出す）。
    if (this.stats.grapple?.isGrappled) {
      this.haltHorizontalMotion();
      this.launchLeft = 0;
      this.applyLane();
      return;
    }

    const moveX = this.stats.isStunned || this.stats.isDown ? 0 : Mathf.clamp(input.moveX ?? 0, -1, 1);

    const speed = this.baseSpeed * this.stats.state.moveSpeedMultiplier * this.moveScale;
    this.velocityX = Mathf.moveTowards(this.velocityX, moveX * speed, this.acceleration * dt);

    // ベルト: 左右入力でだけ向き直る（奥行きに動くときは向きを変えない）
    if (this.beltFacing && Math.abs(moveX) >= 0.2) this.facingSign = Math.sign(moveX);

    // 重力と接地
    this.position.x += this.velocityX * dt;
    this.applyGravity(dt);

    // ベルトの画面。左右の端より外へは歩けない
    if (this.position.x > this.forwardLimitX || this.position.x < this.backLimitX) {
      this.position.x = Mathf.clamp(this.position.x, this.backLimitX, this.forwardLimitX);
      this.velocityX = 0;
    }

    // 踏み込み。当たり判定の瞬間に予定の距離まで届くよう、残り時間で刻む。被弾したら踏み込みは止める（スタッガー中に滑っていかない）。
    if (this.lungeLeft > 0) {
      if (this.stats.isStunned) {
        this.lungeLeft = 0;
      } else {
        const step = Math.min(dt, this.lungeLeft);
        this.lungeLeft -= step;
        this.position.x += this.facingSign * (this.lungeSpeed * step);
        this._lungeTravel += this.lungeSpeed * step;
      }
    }

    // 踏み込みが終わったら、足が体の下へ戻るぶんだけ踏み込み量を戻す。
    if (this.lungeLeft <= 0 && this._lungeTravel > 0) this._lungeTravel = Mathf.moveTowards(this._lungeTravel, 0, this.lungeFade * dt);

    // 突き飛ばされ。怯み中でも止めない（囲みから抜けるための移動）
    if (this.knockLeft > 0) {
      const step = Math.min(dt, this.knockLeft);
      this.knockLeft -= step;
      this.position.x += this.knockDir.x * this.knockSpeed * step;
    }

    // 着地したら空中扱いを終える（次フレームからは普通の接地）
    this.tickLaunchTime(dt);

    this.isMoving = this.velocityX * this.velocityX > 0.05;
    this.stats.isMoving = this.isMoving;
    this.applyLane();
  }

  /** 横方向の移動を止める（死亡・掴まれ中）。踏み込みとノックバックの残りも切り、解放後に滑り出さないようにする。 */
  private haltHorizontalMotion(): void {
    this.isMoving = false;
    this.stats.isMoving = false;
    this.velocityX = 0;
    this.lungeLeft = 0;
    this._lungeTravel = 0;
    this.knockLeft = 0;
  }

  /** 空中扱いの残り時間を進める。0 になったフレームで着地としてログに出す。 */
  private tickLaunchTime(dt: number): void {
    if (this.launchLeft <= 0) return;
    this.launchLeft = Math.max(0, this.launchLeft - dt);
    if (this.launchLeft <= 0) this.log?.(`[Launch] landed y=${this.position.y.toFixed(2)}`);
  }

  /** 重力を掛けて床（y = 0）で止める。生存中も死亡中も同じ式を使う。 */
  private applyGravity(dt: number): void {
    if (this.grounded && this.verticalVelocity < 0) this.verticalVelocity = -2;
    this.verticalVelocity += this.gravity * dt;
    this.position.y += this.verticalVelocity * dt;
    if (this.position.y <= 0) {
      this.position.y = 0;
      this.grounded = true;
    } else {
      this.grounded = false;
    }
  }

  /** Unity の LateUpdate: z は常にレーン（または上書き）へ戻す。 */
  private applyLane(): void {
    this.position.z = this._hasLaneZOverride ? this._laneZOverride : this._laneZ;
  }
}
