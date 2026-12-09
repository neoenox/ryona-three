// BodyDamage.cs / AttackData.cs / CombatState.cs / DamageResolver.cs の移植。
import { CombatConstants as C } from './combatConstants';
import { BodyPart, HitResult, StaggerTier } from './types';

const clamp = (v: number, min: number, max: number) => (v < min ? min : v > max ? max : v);
const clamp01 = (v: number) => clamp(v, 0, 1);
const lerp = (a: number, b: number, t: number) => a + (b - a) * clamp01(t);

/**
 * 部位ごとの蓄積ダメージ。0 = 無傷 / 100 = 限界。ステージ内では自然回復しない（仕様書 §4.2）。
 * 劣化は閾値ではなく連続的に効かせて「気づいたら脚が重い」という手触りを作る。
 */
export class BodyDamage {
  private readonly values = [0, 0, 0];

  get(part: BodyPart): number {
    return this.values[part];
  }

  apply(part: BodyPart, amount: number): void {
    if (amount <= 0) return;
    this.values[part] = clamp(this.values[part] + amount, 0, C.PartMax);
  }

  reset(): void {
    this.values.fill(0);
  }

  get total(): number {
    return this.values[0] + this.values[1] + this.values[2];
  }

  /** 脚の損傷による移動速度倍率（1.0 → 0.70）。 */
  get moveSpeedMultiplier(): number {
    return lerp(1, C.LegsSpeedFloor, this.get(BodyPart.Legs) / C.PartMax);
  }

  /** 腕の損傷による与ダメージ倍率（1.0 → 0.75）。 */
  get attackDamageMultiplier(): number {
    return lerp(1, C.ArmsDamageFloor, this.get(BodyPart.Arms) / C.PartMax);
  }
}

export enum AttackKind {
  Light = 0,
  Heavy = 1,
  Break = 2,
  Grapple = 3,
  /** 蹴り（プレイヤーの K）。腰から蹴り上げ、足で当てる。 */
  Kick = 4,
}

/** 1 つの攻撃の定義。フレームデータは 60fps 基準で秒に換算して持つ。 */
export class AttackData {
  id = 'light';
  kind = AttackKind.Light;
  damage = 8;
  partDamage = 6;
  targetPart = BodyPart.Torso;
  startupSeconds = 0.05;
  activeSeconds = 0.08;
  recoverySeconds = 0.18;
  /** 踏み込み。発生の瞬間までに root が前へ出る距離（m）。この分だけ間合いが伸びる。 */
  lungeDistance = 0.05;
  /** ひるみ値。0 のままなら種類から既定値を出す（その場で組む攻撃を書き漏らさないため）。 */
  flinch = 0;

  constructor(init?: Partial<AttackData>) {
    Object.assign(this, init);
  }

  /** この攻撃が与えるひるみ値。100 でダウン。 */
  get flinchValue(): number {
    return this.flinch > 0 ? this.flinch : AttackData.defaultFlinch(this.kind);
  }

  get totalSeconds(): number {
    return this.startupSeconds + this.activeSeconds + this.recoverySeconds;
  }

  private static defaultFlinch(kind: AttackKind): number {
    switch (kind) {
      case AttackKind.Light: return 12;
      case AttackKind.Heavy: return 26;
      case AttackKind.Break: return 34;
      case AttackKind.Kick: return 22;
      case AttackKind.Grapple: return 6;
      default: return 0;
    }
  }
}

/** SPEC §4.5 の攻撃テーブル。発生フレームを秒に直してある。 */
export const AttackLibrary = {
  /** プレイヤーのパンチ（J）。弱と同じフレームデータで、id だけ分ける。 */
  punch: () => new AttackData({
    id: 'punch', kind: AttackKind.Light, damage: 8, partDamage: 6, targetPart: BodyPart.Torso,
    startupSeconds: 8 / 60, activeSeconds: 4 / 60, recoverySeconds: 10 / 60, lungeDistance: 0.38,
  }),
  /** プレイヤーのキック（K）。発生は遅いが、間合いが長く、脚へダメージが入る。 */
  kick: () => new AttackData({
    id: 'kick', kind: AttackKind.Kick, damage: 15, partDamage: 12, targetPart: BodyPart.Legs,
    startupSeconds: 13 / 60, activeSeconds: 5 / 60, recoverySeconds: 20 / 60, lungeDistance: 0.30,
  }),
  light: () => new AttackData({
    id: 'light', kind: AttackKind.Light, damage: 8, partDamage: 6, targetPart: BodyPart.Torso,
    // 打撃を 4〜5 コマに分散させるため発生を 2 コマ延ばす（6 → 8）。
    startupSeconds: 8 / 60, activeSeconds: 4 / 60, recoverySeconds: 10 / 60, lungeDistance: 0.38,
  }),
  heavy: () => new AttackData({
    id: 'heavy', kind: AttackKind.Heavy, damage: 18, partDamage: 14, targetPart: BodyPart.Torso,
    startupSeconds: 15 / 60, activeSeconds: 5 / 60, recoverySeconds: 18 / 60, lungeDistance: 0.42,
  }),
  breakAttack: () => new AttackData({
    id: 'break', kind: AttackKind.Break, damage: 14, partDamage: 10, targetPart: BodyPart.Legs,
    startupSeconds: 18 / 60, activeSeconds: 5 / 60, recoverySeconds: 24 / 60, lungeDistance: 0.34,
  }),
  /** 掴み。ダメージはほぼ無く、当たった後はレバガチャ（GrappleResistance）に移る。 */
  grappleAttack: () => new AttackData({
    id: 'grapple', kind: AttackKind.Grapple, damage: 3, partDamage: 0, targetPart: BodyPart.Arms,
    startupSeconds: 33 / 60, activeSeconds: 5 / 60, recoverySeconds: 30 / 60, lungeDistance: 0.10,
  }),
};

/** 1 人の戦闘リソース。HP / 部位ダメージ / ひるみ（ダウンゲージ）。仕様書 §4.1・§4.2。 */
export class CombatState {
  readonly body = new BodyDamage();
  private _hp: number;
  private _maxHp: number = C.MaxHp;
  private _flinch = 0;
  /** 最後にひるみが増えてからの経過秒（減衰の待ち時間に使う）。 */
  private flinchIdle = 0;
  /** ダウン中かどうか。ゲーム側の状態機械が管理する。 */
  isDown = false;

  constructor() {
    this._hp = this._maxHp;
  }

  get hp(): number { return this._hp; }
  get maxHp(): number { return this._maxHp; }
  /** ひるみ（ダウンゲージ）0〜MaxFlinch。 */
  get flinch(): number { return this._flinch; }
  get isAlive(): boolean { return this._hp > 0; }
  /** 移動速度倍率（脚の損傷）。 */
  get moveSpeedMultiplier(): number { return this.body.moveSpeedMultiplier; }

  /** 個体ごとに最大 HP を変える（雑魚は低く、ボスは高く）。 */
  setMaxHp(value: number): void {
    this._maxHp = value < 1 ? 1 : value;
    this._hp = this._maxHp;
  }

  /** 時間経過でのひるみの減衰。最後の被弾からしばらくは減らない。 */
  tick(deltaSeconds: number): void {
    if (deltaSeconds <= 0) return;
    this.flinchIdle += deltaSeconds;
    if (this.flinchIdle >= C.FlinchDecayDelay && this._flinch > 0)
      this._flinch = clamp(this._flinch - C.FlinchDecayPerSecond * deltaSeconds, 0, C.MaxFlinch);
  }

  /** ひるみを加算する。上限に達したら true（＝ダウンさせる）。 */
  addFlinch(amount: number): boolean {
    if (amount <= 0) return false;
    this.flinchIdle = 0;
    this._flinch = clamp(this._flinch + amount, 0, C.MaxFlinch);
    return this._flinch >= C.MaxFlinch;
  }

  /** ひるみを 0 に戻す（ダウンしたとき）。 */
  resetFlinch(): void {
    this._flinch = 0;
    this.flinchIdle = 0;
  }

  applyHpDamage(amount: number): void {
    if (amount <= 0) return;
    this._hp = clamp(this._hp - amount, 0, this._maxHp);
  }

  healHp(amount: number): void {
    if (amount <= 0) return;
    this._hp = clamp(this._hp + amount, 0, this._maxHp);
  }

  /** HP をこの値未満にしない（ゴッドモードの死亡防止）。 */
  ensureHpAtLeast(value: number): void {
    if (this._hp < value) this._hp = clamp(value, 0, this._maxHp);
  }

  /** チェックポイント復帰用。部位ダメージは仕様上リセットする。 */
  restoreAll(): void {
    this._hp = this._maxHp;
    this.body.reset();
    this.isDown = false;
    this.resetFlinch();
  }
}

/** ヒット解決の唯一の入口。演出も AI もここを通す。 */
export const DamageResolver = {
  resolve(attacker: CombatState | null, attack: AttackData | null, defender: CombatState | null, scale = 1): HitResult {
    if (!attacker || !attack || !defender) return new HitResult();
    if (scale < 0) scale = 0;

    // 攻撃側の腕の損傷は「与ダメージ」を落とす（仕様書 §4.2）
    const damage = attack.damage * attacker.body.attackDamageMultiplier * scale;
    const partDamage = attack.partDamage * scale;

    defender.applyHpDamage(damage);
    if (partDamage > 0) defender.body.apply(attack.targetPart, partDamage);

    return new HitResult(damage, tierFromKind(attack.kind));
  },
};

function tierFromKind(kind: AttackKind): StaggerTier {
  switch (kind) {
    case AttackKind.Light: return StaggerTier.Small;
    case AttackKind.Heavy: return StaggerTier.Medium;
    case AttackKind.Break: return StaggerTier.Medium;
    case AttackKind.Kick: return StaggerTier.Medium;
    case AttackKind.Grapple: return StaggerTier.Large;
    default: return StaggerTier.None;
  }
}
