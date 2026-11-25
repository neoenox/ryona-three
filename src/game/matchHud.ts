// MatchHud.cs の移植（表示内容を決める部分）。体力・ダウン／腹ダメージの蓄積・拘束中の案内・画面ロックの案内・手首ロック・ステージ終了の表示。
// uGUI（Canvas / Image / Text）の組み立ては DOM 側の仕事なので、ここは「スナップショット（そのフレームの数値）→ 表示内容（文言・色・ゲージ・出す/隠す）」の変換だけを持つ。
// 画面の中央には常にキャラクターが立つので、HUD は左下と左上の隅に寄せる（配置は DOM 側）。
import { AttackLibrary, CombatConstants, GrappleKind } from '../core';
import { EnemyPhase } from './enemyBrain';
import { WallStage } from './grappleSession';
import { MountBeat } from './feel/groundMount';
import { Mathf } from '../unity/math';

export interface Rgba { r: number; g: number; b: number; a: number }
const rgba = (r: number, g: number, b: number, a = 1): Rgba => ({ r, g, b, a });
const lerpColor = (a: Rgba, b: Rgba, t: number): Rgba => {
  const k = Mathf.clamp01(t);
  return rgba(Mathf.lerp(a.r, b.r, k), Mathf.lerp(a.g, b.g, k), Mathf.lerp(a.b, b.b, k), Mathf.lerp(a.a, b.a, k));
};

export const HudColors = {
  hp: rgba(0.78, 0.28, 0.28),
  down: rgba(0.76, 0.65, 1),
  belly: rgba(1, 0.63, 0.33),
  back: rgba(0, 0, 0, 0.32),
  text: rgba(1, 1, 1, 0.80),
} as const;

const LightFlinch = AttackLibrary.light().flinchValue;
const HeavyFlinch = AttackLibrary.heavy().flinchValue;

// ---------------------------------------------------------------- 入力（スナップショット）
export interface HudPlayer {
  hp: number; maxHp: number; flinch: number;
  heldBellyDamage: number; hasHeldBellyDown: boolean;
  isDown: boolean; isDead: boolean; godMode: boolean; isStunned: boolean;
}
export interface HudEnemy { hp: number; maxHp: number; phase: EnemyPhase }

export interface HudMount {
  /** 起き上がりを塞いでいる間。 */
  blocksGetUp: boolean;
  stage: MountBeat;
  escapeProgress: number;
  /** 引きずり起こし（GroundHaul）。無ければ null。 */
  haul: { blocksGetUp: boolean; escapeProgress: number } | null;
}

export interface HudGrapple {
  isGrappled: boolean;
  isHandingOff: boolean;
  kind: GrappleKind;
  isWallPin: boolean;
  progress: number;
  requiredInputs: number;
  inputCount: number;
  isStruggleSuppressed: boolean;
  isWallTransition: boolean;
  wallPhase: WallStage;
  frontEscapeRemaining: number;
  isPreparingPinHandOff: boolean;
  isWallGangActive: boolean;
  wallGangHits: number;
  wallGangTotal: number;
  isWallSplitActive: boolean;
  wallSplitHits: number;
  wallPauseRemaining: number;
  isWallSequenceActive: boolean;
  hasTimeLimit: boolean;
  remaining: number;
}

export interface HudBellyPunch {
  isCameraActive: boolean;
  isThrowIncoming: boolean;
  isFinisherActive: boolean;
  isFaceSequence: boolean;
  isPerforming: boolean;
  isFaceCombo: boolean;
  comboHitsLanded: number;
  comboHitsTotal: number;
  nextThrowRemaining: number;
}

export interface HudEncounter {
  kills: number; alive: number; wave: number;
  cleared: boolean; arenaMovingNext: boolean; nextWaveRemaining: number;
  stageCleared: boolean; clearTimeSeconds: number; bestClearSeconds: number;
}

export interface HudSnapshot {
  player: HudPlayer | null;
  enemy: HudEnemy | null;
  grapple: HudGrapple | null;
  mount: HudMount | null;
  bellyPunch: HudBellyPunch | null;
  encounter: HudEncounter | null;
  /** 画面ロックが掛かっているか。 */
  screenLocked: boolean;
  /** 右の端までの残り（ForwardLimitX − 彼女の X）。モーターが無ければ null。 */
  lockRoom: number | null;
  wrist: { isLocked: boolean; inputs: number; inputsToBreak: number; remaining: number } | null;
  /** unscaled の経過秒（点滅用）。 */
  unscaledTime: number;
}

// ---------------------------------------------------------------- 出力（表示内容）
export interface HudView {
  hpFill: number;
  enemyHpFill: number;
  enemyText: string;
  enemyColor: Rgba;
  statusText: string;
  statusColor: Rgba;
  downFill: number;
  bellyFill: number;
  downHitsText: string;
  bellyHitsText: string;
  encounterText: string;
  encounterColor: Rgba;
  lockVisible: boolean;
  lockColor: Rgba;
  wristVisible: boolean;
  wristText: string;
  grappleVisible: boolean;
  /** 掴まれ表示の高さ（画面下からの px、Unity の anchoredPosition.y）。 */
  grappleY: number;
  grappleText: string;
  grappleColor: Rgba;
  grappleFill: number;
  grappleFillColor: Rgba;
  bannerVisible: boolean;
  bannerTitle: string;
  bannerDetail: string;
  bannerColor: Rgba;
  /** 倒れているときに R が押されたら、彼女を全回復させる（呼び出し側がやる）。 */
  restoreRequested: boolean;
}

/** 秒を 0:00.0 の形にする（クリアタイム表示用）。0 以下は "--:--"。 */
export function clock(seconds: number): string {
  if (!(seconds > 0)) return '--:--';
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${(seconds - minutes * 60).toFixed(1).padStart(4, '0')}`;
}

const GRAPPLE_RED = rgba(1, 0.62, 0.48, 0.98);
const GRAPPLE_GREEN = rgba(0.72, 1, 0.70, 0.98);
const FILL_RED = rgba(0.95, 0.45, 0.35, 0.95);
const FILL_GREEN = rgba(0.55, 0.95, 0.55, 0.95);
const DANGER = rgba(1, 0.40, 0.32, 0.98);

export class MatchHud {
  /** 押さえつけが時間切れで解放された直後、そのことを 1.5 秒だけ出す残り秒。 */
  private releasedRemaining = 0;
  /** 直前に解放された拘束の種類（解放メッセージの文言に使う）。 */
  private releasedKind: GrappleKind = GrappleKind.Back;

  /** 押さえつけが時間切れで解放された（PlayerGrapple.Failed）。 */
  onGrappleReleased(kind: GrappleKind): void {
    this.releasedRemaining = 1.5;
    this.releasedKind = kind;
  }

  /** 毎フレーム。unscaledDt は止まっていても進む経過秒。restartPressed は R が押されたフレームか。 */
  update(snap: HudSnapshot, unscaledDt: number, restartPressed = false): HudView {
    const view = this.emptyView();
    const player = snap.player;
    if (!player) return view;

    view.hpFill = fill(player.hp / player.maxHp);
    this.downGauges(player, view);

    const enemy = snap.enemy;
    if (enemy) {
      view.enemyHpFill = fill(enemy.hp / enemy.maxHp);
      const windup = enemy.phase === EnemyPhase.Windup;
      view.enemyText = windup ? '▲ 来るぞ' : '敵';
      view.enemyColor = windup ? rgba(1, 0.55, 0.35, 0.95) : HudColors.text;
    }

    if (player.isDead) {
      view.statusText = '倒れた ─ R で復帰';
      view.statusColor = rgba(1, 0.45, 0.45, 0.95);
      view.restoreRequested = restartPressed;
    } else if (player.godMode) {
      view.statusText = 'GOD MODE ─ 体力自動回復';
      view.statusColor = rgba(1, 0.92, 0.55, 0.98);
    } else if (player.isStunned) {
      view.statusText = '怯み中';
      view.statusColor = rgba(1, 0.85, 0.45, 0.95);
    }

    this.encounter(snap.encounter, view);
    this.lockHint(snap, view);
    this.grapple(snap, player, unscaledDt, view);
    this.wristLock(snap, view);
    return view;
  }

  private emptyView(): HudView {
    return {
      hpFill: 0, enemyHpFill: 0, enemyText: '敵', enemyColor: HudColors.text,
      statusText: '', statusColor: HudColors.text,
      downFill: 0, bellyFill: 0, downHitsText: '', bellyHitsText: '',
      encounterText: '', encounterColor: HudColors.text,
      lockVisible: false, lockColor: rgba(1, 0.85, 0.45, 1),
      wristVisible: false, wristText: '',
      grappleVisible: false, grappleY: 232, grappleText: '', grappleColor: HudColors.text, grappleFill: 0, grappleFillColor: FILL_RED,
      bannerVisible: false, bannerTitle: '', bannerDetail: '', bannerColor: rgba(1, 0.92, 0.60, 1),
      restoreRequested: false,
    };
  }

  private downGauges(p: HudPlayer, view: HudView): void {
    view.downFill = fill(p.flinch / CombatConstants.MaxFlinch);
    view.bellyFill = fill(p.heldBellyDamage / CombatConstants.MaxHeldBellyDamage);

    const downLeft = Math.max(0, CombatConstants.MaxFlinch - p.flinch);
    const lightHits = Math.ceil(downLeft / LightFlinch);
    const heavyHits = Math.ceil(downLeft / HeavyFlinch);
    view.downHitsText = p.isDown ? 'ダウン中' : downLeft <= 0 ? '上限到達' : `弱あと${lightHits}発 / 強あと${heavyHits}発`;

    const bellyLeft = Math.max(0, CombatConstants.MaxHeldBellyDamage - p.heldBellyDamage);
    const punchHits = Math.ceil(bellyLeft / CombatConstants.HeldBellyPunchDamage);
    const kneeHits = Math.ceil(bellyLeft / CombatConstants.HeldKneeBellyDamage);
    view.bellyHitsText = p.hasHeldBellyDown ? '上限到達' : `腹パンあと${punchHits}発 / 膝あと${kneeHits}発`;
  }

  private encounter(e: HudEncounter | null, view: HudView): void {
    if (!e) return;
    if (e.cleared) {
      view.encounterText = e.arenaMovingNext ? '右へ進め → 次のエリア' : `次の一団まで ${e.nextWaveRemaining.toFixed(1)}s`;
      view.encounterColor = rgba(1, 0.85, 0.45, 0.95);
    } else {
      view.encounterText = `撃破 ${e.kills}　残り ${e.alive}`;
      view.encounterColor = HudColors.text;
    }

    // ステージ終了（決められた数の一団を片付けた）
    if (e.stageCleared) {
      view.bannerVisible = true;
      view.bannerTitle = 'STAGE CLEAR';
      view.bannerDetail = `タイム ${clock(e.clearTimeSeconds)}　ベスト ${clock(e.bestClearSeconds)}`;
      view.encounterText = `撃破 ${e.kills}　全 ${e.wave} 波`;
      view.encounterColor = rgba(1, 0.92, 0.60, 0.95);
    }
  }

  /** 画面ロック中の案内。ロックの間は右端に薄く出し、右の端に近づいたら明るく点滅させる。 */
  private lockHint(snap: HudSnapshot, view: HudView): void {
    const locked = snap.screenLocked && snap.lockRoom !== null && !(snap.encounter?.stageCleared ?? false);
    view.lockVisible = locked;
    if (!locked) return;
    const room = snap.lockRoom as number;
    const near = Mathf.clamp01(1 - room / 1.5);
    const pulse = room < 0.35 ? 0.65 + 0.35 * Math.sin(snap.unscaledTime * 8) : 1;
    view.lockColor = rgba(1, 0.85, 0.45, Mathf.lerp(0.45, 1, near) * pulse);
  }

  private wristLock(snap: HudSnapshot, view: HudView): void {
    const w = snap.wrist;
    view.wristVisible = !!w && w.isLocked;
    if (w && w.isLocked) view.wristText = `手首ロック — J/K/L で割る ${w.inputs}/${w.inputsToBreak}　${w.remaining.toFixed(1)}s`;
  }

  /** 掴まれている間だけ、画面下中央に「連打しろ」とバーを出す。数値は PlayerGrapple が持っているので、ここは見た目だけ。 */
  private grapple(snap: HudSnapshot, player: HudPlayer, unscaledDt: number, view: HudView): void {
    if (this.releasedRemaining > 0) this.releasedRemaining = Math.max(0, this.releasedRemaining - unscaledDt);

    const g = snap.grapple;
    const mount = snap.mount;
    const bp = snap.bellyPunch;
    const grappled = !!g && g.isGrappled && !player.isDead;
    const mounted = !!mount && mount.blocksGetUp && !player.isDead;
    const hauled = !!mount && !!mount.haul && mount.haul.blocksGetUp;
    const show = grappled || mounted || this.releasedRemaining > 0;

    // 腹パン・顔パンの連撃〜トドメ中は中央下へ退けないと腹や拳に文字帯が重なる。
    const combo = !!bp && (bp.isCameraActive || bp.isThrowIncoming);
    view.grappleY = combo ? 26 : mounted ? 96 : 232;
    view.grappleVisible = show;
    if (!show) return;

    if (mounted && mount) {
      view.grappleText = hauled ? '引きずり起こされる ─ 連打で振りほどく'
        : mount.stage === MountBeat.Roll ? '仰向けに返される'
          : mount.stage === MountBeat.Dismount ? '押さえ込みが解ける'
            : 'マウント ─ 連打で脱出';
      view.grappleColor = rgba(1, 0.62, 0.48, 0.98);
      view.grappleFill = hauled && mount.haul ? mount.haul.escapeProgress : mount.escapeProgress;
      view.grappleFillColor = FILL_RED;
      return;
    }

    if (!grappled || !g) {
      // 時間切れで解放された直後
      view.grappleText = this.releasedKind === GrappleKind.AnkleGrab ? '足を取られて転んだ' : '押さえつけから解放された';
      view.grappleColor = GRAPPLE_GREEN;
      view.grappleFill = 0;
      view.grappleFillColor = FILL_RED;
      return;
    }

    if (g.isHandingOff) {
      view.grappleText = '受け渡し中';
      view.grappleColor = HudColors.text;
      view.grappleFill = 0;
      return;
    }

    const progress = Mathf.clamp01(g.progress);
    const need = Math.ceil(g.requiredInputs);

    // 後ろから掴まれたときは振りほどきにくい。見た目は同じ掴みなので、せめて文字で分かるようにする。
    const where = g.kind === GrappleKind.Back ? '（後ろから）'
      : g.kind === GrappleKind.Pin ? (g.isWallPin ? '（壁に押さえつけ）' : '（押さえつけ）')
        : g.kind === GrappleKind.BearHug ? '（ベアハッグ）'
          : g.kind === GrappleKind.AnkleGrab ? '（足を掴まれている）' : '';

    const { tail, danger } = this.grappleTail(g, bp);
    const escapeHint = g.isStruggleSuppressed ? '連打は一時停止中' : 'J / K / L を連打して脱出';
    view.grappleText = `拘束中${where}　${tail}\n${escapeHint}　${g.inputCount}/${need}`;
    view.grappleColor = danger ? DANGER : lerpColor(GRAPPLE_RED, GRAPPLE_GREEN, progress);
    view.grappleFill = progress;
    view.grappleFillColor = lerpColor(FILL_RED, FILL_GREEN, progress);
  }

  private grappleTail(g: HudGrapple, bp: HudBellyPunch | null): { tail: string; danger: boolean } {
    if (g.isWallTransition) {
      let tail: string;
      switch (g.wallPhase) {
        case WallStage.Grab: tail = '掴まれた'; break;
        case WallStage.Rise: tail = '壁がせり上がる'; break;
        case WallStage.Throw: tail = '壁へ投げられる'; break;
        case WallStage.Slam: tail = '壁に叩きつけられた'; break;
        case WallStage.Lean: tail = '壁をずり落ちる'; break;
        case WallStage.Regrip: tail = '両腕を掴まれる'; break;
        case WallStage.Restrain: tail = '引き起こされる'; break;
        case WallStage.TossWindup: case WallStage.TossAir: tail = 'レーンへ投げられる'; break;
        case WallStage.TossLand: tail = '着地'; break;
        default: tail = '両手首を押さえられる';
      }
      return { tail, danger: true };
    }
    if (g.frontEscapeRemaining > 0) {
      const attack = g.kind === GrappleKind.BearHug ? '締め付け' : '膝蹴り';
      return { tail: `${attack}まで ${g.frontEscapeRemaining.toFixed(1)}s`, danger: g.frontEscapeRemaining <= 0.5 };
    }
    if (g.isPreparingPinHandOff) return { tail: '背後から敵が来る', danger: true };
    if (g.isWallGangActive) return { tail: `3人がかり ${g.wallGangHits}/${g.wallGangTotal}`, danger: true };
    if (g.isWallSplitActive) return { tail: `2人がかり ${g.wallSplitHits}/${CombatConstants.WallSplitPunchCount}`, danger: true };
    if (g.wallPauseRemaining > 0) return { tail: `次の攻撃まで ${g.wallPauseRemaining.toFixed(1)}s`, danger: g.wallPauseRemaining <= 0.5 };
    if (g.isWallSequenceActive) return { tail: '連打で逃げる', danger: true };
    if (g.hasTimeLimit) {
      // 足取りは時間切れで「解放」ではなく前へ転ぶので、文言を分ける。時間切れは危険色にはしない。
      return { tail: g.kind === GrappleKind.AnkleGrab ? `あと ${g.remaining.toFixed(1)}s で転ぶ` : `あと ${g.remaining.toFixed(1)}s で解放`, danger: false };
    }
    if (!bp) return { tail: '連打で逃げる', danger: false };
    if (bp.isFinisherActive) return { tail: bp.isFaceSequence ? '顔面トドメ！' : '腹へのトドメ！', danger: true };
    if (bp.isPerforming) return { tail: `${bp.isFaceCombo ? '顔面！' : '腹パン！'} ${bp.comboHitsLanded}/${bp.comboHitsTotal}`, danger: true };
    if (bp.isThrowIncoming) return { tail: '正面から投げが来る！', danger: true };
    if (bp.nextThrowRemaining > 0) return { tail: `投げまで ${bp.nextThrowRemaining.toFixed(1)}s`, danger: bp.nextThrowRemaining <= 0.5 };
    // 撃ち終えて次の予約も無い（敵がいない等）。抜ける手段は連打だけ。
    return { tail: '連打で逃げる', danger: false };
  }
}

const fill = (n: number) => Mathf.clamp01(n);
