// EncounterDirector.cs の移植。ベルト（横スクロール）の敵の出し方。ファイナルファイト式。
//
// 敵は画面の右端の少し外から入ってくる。倒しているあいだは画面がロックされ、全滅させるとロックが外れて右へ進める。
// 1 画面ぶん進むと次の一団が入ってくる。敵は作り置き（EnemyBrain.revive）で、位置だけ画面外へ運ぶ。倒された敵を次の一団に使い回すので個体数は増えない。
import * as THREE from 'three';
import { ArenaPlan, EnemyRole, EnemyRoleRules, type RoleCandidate } from '../core';
import { RyonaConfig } from './config/ryonaConfig';
import type { LaunchOptions } from './launchOptions';
import type { EnemyBrain } from './enemyBrain';
import type { BeltScreenLock } from './beltScreenLock';

/** 最初のアリーナ中心。 */
export const StartX = -6;
/** 入場時に横へずらす間隔（m）。到着時刻をずらして「1 体ずつ来る」ようにする（歩行 約 2m/s で 0.8 秒ずつ）。 */
export const EntrySpacing = 1.6;
export const BestTimeKey = 'Mio.BestClearSeconds.Normal10.v3';

/** ベストタイムの保存枠。敵の数でルールが違うので、数ごとに別の鍵にする（1 対 1 の記録で 3 体時代の記録を潰さない）。 */
export function bestTimeKeyFor(enemyCount: number): string {
  return `${BestTimeKey}.n${enemyCount}`;
}

export interface EncounterHost {
  /** 現在時刻（秒）。 */
  now(): number;
  /** 彼女の位置。 */
  readonly player: { readonly position: THREE.Vector3 } | null;
  /** カメラ（画面の中心 X と、奥行き z の画面の半幅）。 */
  readonly camera: { readonly currentX: number; screenHalfWidth(z: number): number } | null;
  /** 画面ロック。 */
  readonly screenLock: BeltScreenLock | null;
  /** 敵の背丈（EnemyFigure.Height）。分からなければ 0。 */
  heightOf?(brain: EnemyBrain): number;
  /** 着地音（BodyDrop）。 */
  playBodyDrop?(position: THREE.Vector3, volume: number): void;
  /** 入場の合図（TellHeavy）。 */
  playEntry?(position: THREE.Vector3, volume: number): void;
  /** ステージクリアの音。 */
  playClear?(): void;
  /** ベストタイムの保存先（localStorage 相当）。 */
  storage?: { getItem(key: string): string | null; setItem(key: string, value: string): void };
  log?(message: string): void;
}

export class EncounterDirector {
  // --- 調整値（RyonaConfig.Encounter が真実源） ---
  arenaPitch = 10;
  wavesPerArena = 2;
  arenaCount = 5;
  entryOffset = 2;
  waveGap = 1.2;
  minSpawnGap = 2.2;
  bodyDropDelay = 0.7;
  bodyDropVolume = 0.95;
  maxWaves = 10;

  private enemies: EnemyBrain[] = [];
  private pendingDrops: THREE.Vector3[] = [];
  private pendingTimer = 0;
  private nextWaveAt = 0;
  private currentArena = 0;
  private recordEligible = true;
  private started = false;

  kills = 0;
  alive = 0;
  wave = 0;
  lastEntryX = 0;
  stageCleared = false;
  clearTimeSeconds = 0;
  bestClearSeconds = 0;
  runSeconds = 0;

  constructor(private readonly host: EncounterHost, options?: LaunchOptions) {
    this.applySettings();
    RyonaConfig.onChanged(() => { this.applySettings(); this.log('[EncounterDirector] Config hot-reloaded'); });
    if (options) this.applyLaunchOptions(options);
  }

  get plan(): ArenaPlan { return new ArenaPlan(StartX, this.arenaPitch, this.wavesPerArena, this.arenaCount); }
  get cleared(): boolean { return this.alive <= 0; }
  /** 次にロックするアリーナの入場 X（計測用）。 */
  get nextTriggerX(): number { return this.plan.centerOf(this.plan.arenaOf(this.wave + 1)) - this.entryOffset; }
  /** 同一アリーナの次の波までの残り秒（HUD 用）。 */
  get nextWaveRemaining(): number { return Math.max(0, this.nextWaveAt - this.host.now()); }
  /** 次の波が別アリーナなら true（HUD の案内出し分け用）。 */
  get arenaMovingNext(): boolean { return this.plan.arenaOf(this.wave + 1) !== this.currentArena; }

  private log(m: string) { this.host.log?.(m); }

  private applySettings(): void {
    const s = RyonaConfig.instance.Encounter;
    this.arenaPitch = s.ArenaPitch;
    this.wavesPerArena = s.WavesPerArena;
    this.arenaCount = s.ArenaCount;
    // 波数はアリーナ数 × 各アリーナの波数に必ず追従させる。
    this.maxWaves = this.arenaCount * this.wavesPerArena;
    this.entryOffset = s.EntryOffset;
    this.waveGap = s.WaveGap;
    this.minSpawnGap = s.MinSpawnGap;
    this.bodyDropDelay = s.BodyDropDelay;
    this.bodyDropVolume = s.BodyDropVolume;
  }

  /** 比較用: -screenspan=7 でアリーナ間隔、-maxwaves=N で波数（0 は無限）を差し替える。検証用の条件では記録を更新しない。 */
  private applyLaunchOptions(o: LaunchOptions): void {
    if (['-maxwaves', '-screenspan', '-hold', '-encountertest', '-grappletest'].some(p => o.hasPrefix(p))) this.recordEligible = false;
    const span = o.tryFloat('-screenspan');
    if (span !== undefined && span > 1) { this.arenaPitch = span; this.log(`[Encounter] ArenaPitch=${span.toFixed(1)}（-screenspan から）`); }
    const waves = o.tryInt('-maxwaves');
    if (waves !== undefined && waves >= 0) { this.maxWaves = waves; this.log(`[Encounter] MaxWaves=${waves}（0 は無限）`); }
  }

  /** 敵を登録して最初のアリーナをロックし、第一波を入れる（Start 相当）。敵が居なければ何もしない。 */
  start(enemies: readonly EnemyBrain[]): void {
    if (this.started) return;
    this.started = true;
    this.enemies = enemies.filter(e => !!e);
    this.alive = this.countAlive();
    this.assignRoles();
    this.log(`[Encounter] 敵 ${this.enemies.length} 体を登録 arena=${this.arenaCount} × ${this.wavesPerArena} 波 pitch=${this.arenaPitch.toFixed(1)}m`);

    const stored = this.host.storage?.getItem(bestTimeKeyFor(this.enemies.length));
    const best = stored ? parseFloat(stored) : 0;
    this.bestClearSeconds = Number.isFinite(best) ? best : 0;

    if (this.enemies.length > 0) {
      this.currentArena = 0;
      this.host.screenLock?.lockAt(this.plan.centerOf(0), true);
      this.enterWave(0);
    }
  }

  /** 背丈（同点は名前）で掴み役・道具役・打撃役を決める。canPin は掴み役から導く。 */
  private assignRoles(): void {
    const candidates: RoleCandidate[] = this.enemies.map(b => ({ name: b.name, height: this.host.heightOf?.(b) ?? 0, authoredGrappler: b.canPin }));
    for (let i = 0; i < this.enemies.length; i++) {
      const role = EnemyRoleRules.roleOf(candidates, i);
      this.enemies[i].role = role;
      this.enemies[i].canPin = role === EnemyRole.Grappler;
      this.log(`[Encounter] role ${this.enemies[i].name}=${EnemyRole[role]} height=${candidates[i].height.toFixed(2)}`);
    }
  }

  /** 敵が倒れたとき（EnemyWorld.onDied から呼ぶ）。 */
  onDied(brain: EnemyBrain | null): void {
    this.kills++;
    this.alive = this.countAlive();
    // 倒れた瞬間に鳴らすと軽いので、少し遅らせる
    this.pendingDrops.push(brain ? brain.position.clone() : new THREE.Vector3());
    this.pendingTimer = this.bodyDropDelay;
    this.log(`[Encounter] 撃破 ${this.kills} 残り ${this.alive}`);
    if (this.alive <= 0) {
      this.nextWaveAt = this.host.now() + this.waveGap;
      if (this.plan.arenaOf(this.wave + 1) !== this.currentArena) this.host.screenLock?.release();
      this.log(`[Encounter] 全滅 wave=${this.wave} arena=${this.currentArena}`);
    }
  }

  private countAlive(): number { return this.enemies.filter(b => b.isAlive).length; }
  private playerX(): number { return this.host.player ? this.host.player.position.x : (this.host.camera?.currentX ?? 0); }

  /** 毎フレーム。 */
  update(dt: number): void {
    if (!this.started) return;
    if (!this.stageCleared) this.runSeconds += dt;

    // 着地音
    if (this.pendingDrops.length > 0) {
      this.pendingTimer -= dt;
      if (this.pendingTimer <= 0) {
        for (const p of this.pendingDrops) this.host.playBodyDrop?.(p, this.bodyDropVolume);
        this.pendingDrops = [];
      }
    }

    // 片付いていないあいだは次の波を出さない
    if (this.alive > 0 || this.stageCleared) return;

    // 決められた数の波を片付けたら終わり（0 なら無限）
    if (this.maxWaves > 0 && this.wave >= this.maxWaves) {
      this.stageCleared = true;
      this.clearTimeSeconds = this.runSeconds;
      if (this.recordEligible && (this.bestClearSeconds <= 0 || this.clearTimeSeconds < this.bestClearSeconds)) {
        this.bestClearSeconds = this.clearTimeSeconds;
        try { this.host.storage?.setItem(bestTimeKeyFor(this.enemies.length), String(this.clearTimeSeconds)); } catch { /* 保存できなくても進める */ }
      }
      this.host.playClear?.();
      this.host.screenLock?.release();
      this.log(`[Encounter] STAGE CLEAR ${this.wave} 波 / 撃破 ${this.kills} time=${this.clearTimeSeconds.toFixed(1)}s best=${this.bestClearSeconds.toFixed(1)}s`);
      return;
    }

    const plan = this.plan;
    const nextArena = plan.arenaOf(this.wave + 1);
    const lock = this.host.screenLock;
    const sameArena = nextArena === this.currentArena && (lock == null || lock.isLocked);
    if (sameArena) {
      // 同じアリーナに波が残っていれば、歩かせず waveGap で次を出す。
      if (this.host.now() < this.nextWaveAt) return;
    } else {
      // 最後の波を片付けたらロックは外れている。次のアリーナの入場地点まで歩かせる。
      const entryX = plan.centerOf(nextArena) - this.entryOffset;
      if (this.playerX() < entryX) return;
      lock?.lockAt(plan.centerOf(nextArena));
      this.currentArena = nextArena;
    }
    this.enterWave(nextArena);
  }

  /** アリーナ右端の外に一団を並べて、歩いて入ってこさせる。 */
  private enterWave(arena: number): void {
    const playerX = this.playerX();
    const z = this.host.player ? this.host.player.position.z : 0;
    const half = this.host.camera ? this.host.camera.screenHalfWidth(z) : 5;
    // 入場地点は「いまのカメラの右端の外」。カメラが彼女に横追従して右へ動くと、アリーナ基準の右端
    // （entryX）は画面の中になり、敵が画面内に現れてしまう。
    const camX = this.host.camera ? this.host.camera.currentX : this.plan.centerOf(arena);
    const edge = Math.max(this.plan.entryX(arena, half, 1), camX + half + 1, playerX + Math.max(0, this.minSpawnGap));

    for (let i = 0; i < this.enemies.length; i++) {
      const brain = this.enemies[i];
      brain.place(new THREE.Vector3(edge + i * EntrySpacing, 0, z), -Math.PI / 2);
      brain.revive();
    }

    this.host.playEntry?.(new THREE.Vector3(edge, 0, 0), 0.7);
    this.alive = this.countAlive();
    this.wave++;
    this.lastEntryX = edge;
    this.log(`[Encounter] wave ${this.wave} arena ${arena} center=${this.plan.centerOf(arena).toFixed(1)} 敵 ${this.alive} 体が右端から入場 (x=${edge.toFixed(1)})`);
  }
}
