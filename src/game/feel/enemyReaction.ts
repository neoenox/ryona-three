// Feel/EnemyReaction.cs の移植。敵の被弾リアクション（フラッシュ / つぶれ / ノックバック）。
// Renderer / MaterialPropertyBlock 依存は THREE.Object3D と THREE.MeshStandardMaterial に置き換える。
import * as THREE from 'three';
import { Mathf } from '../../unity/math';
import { StaggerTier } from '../../core';
import { RyonaConfig } from '../config/ryonaConfig';

export interface EnemyReactionSettings {
  flashSeconds: number;
  squashSeconds: number;
  knockbackDistance: number;
  flashColor: THREE.Color;
}

/** RyonaConfig.EnemyReaction の値を、このコンポーネントの既定値にする（値は移行時と同じ）。 */
export function enemyReactionSettingsFromConfig(): EnemyReactionSettings {
  const c = RyonaConfig.instance.EnemyReaction;
  return {
    flashSeconds: c.FlashSeconds,
    squashSeconds: c.SquashSeconds,
    knockbackDistance: c.KnockbackDistance,
    flashColor: new THREE.Color(c.FlashColor.r, c.FlashColor.g, c.FlashColor.b),
  };
}

/** 怯み段階ごとの演出の強さ（C# の TierWeight）。None は 0（無反応）。 */
export function tierWeight(tier: StaggerTier): number {
  switch (tier) {
    case StaggerTier.Small: return 0.5;
    case StaggerTier.Medium: return 1.0;
    case StaggerTier.Large: return 1.6;
    case StaggerTier.GuardBreak: return 2.0;
    default: return 0;
  }
}

/** 敵の被弾リアクション。 */
export class EnemyReaction {
  private flashRemaining = 0;
  private flashDuration = 0;
  private squashRemaining = 0;
  private squashDuration = 0;
  private squashed = new THREE.Vector3(1, 1, 1);
  private baseScale = new THREE.Vector3(1, 1, 1);
  private baseEmission = new THREE.Color(0, 0, 0);
  private settings: EnemyReactionSettings;

  constructor(private readonly target: THREE.Object3D,
    private readonly materials: THREE.MeshStandardMaterial[],
    settings: Partial<EnemyReactionSettings> = {}) {
    this.settings = { ...enemyReactionSettingsFromConfig(), ...settings };
    this.baseScale.copy(target.scale);
    this.captureBaseEmission();
  }

  applySettings(s: Partial<EnemyReactionSettings>): void {
    this.settings = { ...this.settings, ...s };
  }

  private captureBaseEmission(): void {
    if (this.materials.length > 0) this.baseEmission.copy(this.materials[0].emissive);
  }

  /** 被弾（C# の OnHit）。dead は EnemyBrain が既に IsAlive=false にしている場合。 */
  onHit(tier: StaggerTier, dead: boolean, herPos: THREE.Vector3 | null): void {
    const w = dead ? 2.4 : tierWeight(tier);
    if (w <= 0) return;
    this.flash(w);
    this.squash(w, dead);
    if (herPos) this.knockback(w, herPos);
  }

  private flash(weight: number): void {
    if (this.materials.length === 0) return;
    const gain = Mathf.lerp(1.2, 2.4, Mathf.clamp01(weight * 0.5));
    const c = this.settings.flashColor;
    this.setEmission(new THREE.Color(c.r * gain, c.g * gain, c.b * gain));
    this.flashDuration = Math.max(0.01, this.settings.flashSeconds);
    this.flashRemaining = this.flashDuration;
  }

  private squash(weight: number, dead: boolean): void {
    const w = Mathf.clamp(weight, 0, 2.5);
    // Medium(1.0) で y=0.86 / xz=1.08 になる
    const yScale = 1 - 0.14 * w;
    const xzScale = 1 + 0.08 * w;
    this.squashed.set(this.baseScale.x * xzScale, this.baseScale.y * yScale, this.baseScale.z * xzScale);
    this.target.scale.copy(this.squashed);
    this.squashDuration = Math.max(0.01, dead ? this.settings.squashSeconds * 2.5 : this.settings.squashSeconds);
    this.squashRemaining = this.squashDuration;
  }

  private knockback(weight: number, herPos: THREE.Vector3): void {
    const dir = this.target.position.clone().sub(herPos);
    dir.y = 0;
    if (dir.lengthSq() < 0.0001) return;
    const distance = this.settings.knockbackDistance * Mathf.clamp(weight, 0, 2.5);
    this.target.position.addScaledVector(dir.normalize(), distance);
  }

  /** 毎フレーム（unscaled 秒）。フラッシュは光を戻し、つぶれは smoothstep で戻る。 */
  update(unscaledDelta: number): void {
    if (this.flashRemaining > 0) {
      this.flashRemaining = Math.max(0, this.flashRemaining - unscaledDelta);
      if (this.flashRemaining <= 0) this.setEmission(this.baseEmission);
    }
    if (this.squashRemaining > 0) {
      this.squashRemaining = Math.max(0, this.squashRemaining - unscaledDelta);
      const k = Mathf.clamp01(this.squashRemaining / this.squashDuration);
      // C# は t が進むほど戻るので、残り割合 k=1 → つぶれたまま、k=0 → 元に戻る
      const e = k * k * (3 - 2 * k);
      this.target.scale.copy(this.squashed).lerp(this.baseScale, 1 - e);
      if (this.squashRemaining <= 0) this.target.scale.copy(this.baseScale);
    }
  }

  private setEmission(color: THREE.Color): void {
    for (const m of this.materials) m.emissive.copy(color);
  }

  /** 見た目が入れ替わったら基線を取り直す。 */
  invalidateParts(materials?: THREE.MeshStandardMaterial[]): void {
    if (materials) this.materials.splice(0, this.materials.length, ...materials);
    this.baseScale.copy(this.target.scale);
    this.captureBaseEmission();
  }

  /** 途中で無効化されても、つぶれたまま・光ったままにしない。 */
  restoreVisual(): void {
    this.target.scale.copy(this.baseScale);
    this.setEmission(this.baseEmission);
    this.flashRemaining = 0;
    this.squashRemaining = 0;
  }

  get isFlashing(): boolean { return this.flashRemaining > 0; }
  get isSquashing(): boolean { return this.squashRemaining > 0; }
}
