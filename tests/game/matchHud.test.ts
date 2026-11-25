import { describe, it, expect } from 'vitest';
import { MatchHud, clock, type HudSnapshot, type HudGrapple, type HudBellyPunch, type HudPlayer } from '../../src/game/matchHud';
import { AttackLibrary, CombatConstants, GrappleKind } from '../../src/core';
import { EnemyPhase } from '../../src/game/enemyBrain';
import { WallStage } from '../../src/game/grappleSession';
import { MountBeat } from '../../src/game/feel/groundMount';

const player = (o: Partial<HudPlayer> = {}): HudPlayer => ({
  hp: 100, maxHp: 100, flinch: 0, heldBellyDamage: 0, hasHeldBellyDown: false,
  isDown: false, isDead: false, godMode: false, isStunned: false, ...o,
});
const grapple = (o: Partial<HudGrapple> = {}): HudGrapple => ({
  isGrappled: true, isHandingOff: false, kind: GrappleKind.Back, isWallPin: false, progress: 0, requiredInputs: 12.2, inputCount: 3,
  isStruggleSuppressed: false, isWallTransition: false, wallPhase: WallStage.None, frontEscapeRemaining: 0,
  isPreparingPinHandOff: false, isWallGangActive: false, wallGangHits: 0, wallGangTotal: 3, isWallSplitActive: false, wallSplitHits: 0,
  wallPauseRemaining: 0, isWallSequenceActive: false, hasTimeLimit: false, remaining: 0, ...o,
});
const belly = (o: Partial<HudBellyPunch> = {}): HudBellyPunch => ({
  isCameraActive: false, isThrowIncoming: false, isFinisherActive: false, isFaceSequence: false, isPerforming: false,
  isFaceCombo: false, comboHitsLanded: 0, comboHitsTotal: 0, nextThrowRemaining: 0, ...o,
});
const snap = (o: Partial<HudSnapshot> = {}): HudSnapshot => ({
  player: player(), enemy: null, grapple: null, mount: null, bellyPunch: null, encounter: null,
  screenLocked: false, lockRoom: null, wrist: null, unscaledTime: 0, ...o,
});
const text = (g: Partial<HudGrapple>, bp: HudBellyPunch | null = null, p: Partial<HudPlayer> = {}) =>
  new MatchHud().update(snap({ player: player(p), grapple: grapple(g), bellyPunch: bp }), 0.016).grappleText;

describe('MatchHud 基本', () => {
  it('プレイヤーが無ければ空の表示', () => {
    const v = new MatchHud().update(snap({ player: null }), 0.016);
    expect(v.hpFill).toBe(0);
    expect(v.statusText).toBe('');
  });

  it('体力ゲージと、敵の予備動作の表示', () => {
    const hud = new MatchHud();
    const v = hud.update(snap({ player: player({ hp: 40 }), enemy: { hp: 30, maxHp: 60, phase: EnemyPhase.Windup } }), 0.016);
    expect(v.hpFill).toBeCloseTo(0.4, 6);
    expect(v.enemyHpFill).toBeCloseTo(0.5, 6);
    expect(v.enemyText).toBe('▲ 来るぞ');
    expect(v.enemyColor.g).toBeCloseTo(0.55, 6);
    const v2 = hud.update(snap({ enemy: { hp: 60, maxHp: 60, phase: EnemyPhase.Chase } }), 0.016);
    expect(v2.enemyText).toBe('敵');
  });

  it('状態文言: 倒れた（R で復帰を要求）/ GOD MODE / 怯み中 / 通常は空', () => {
    const hud = new MatchHud();
    expect(hud.update(snap({ player: player({ isDead: true }) }), 0.016, true).statusText).toBe('倒れた ─ R で復帰');
    expect(hud.update(snap({ player: player({ isDead: true }) }), 0.016, true).restoreRequested).toBe(true);
    expect(hud.update(snap({ player: player({ isDead: true }) }), 0.016, false).restoreRequested).toBe(false);
    expect(hud.update(snap({ player: player({ godMode: true }) }), 0.016).statusText).toBe('GOD MODE ─ 体力自動回復');
    expect(hud.update(snap({ player: player({ isStunned: true }) }), 0.016).statusText).toBe('怯み中');
    expect(hud.update(snap(), 0.016).statusText).toBe('');
  });

  it('倒れている間は R が押されても、生きているときは復帰を要求しない', () => {
    expect(new MatchHud().update(snap(), 0.016, true).restoreRequested).toBe(false);
  });
});

describe('MatchHud ダウン・腹ダメージ', () => {
  it('弱あと / 強あと は上限までの残りを攻撃のひるみ量で割って切り上げる', () => {
    const light = AttackLibrary.light().flinchValue;
    const heavy = AttackLibrary.heavy().flinchValue;
    const v = new MatchHud().update(snap({ player: player({ flinch: 30 }) }), 0.016);
    expect(light).toBeGreaterThan(0); // 0 のままだと「あと∞発」になる（実機で見つけた不具合）
    expect(heavy).toBeGreaterThan(0);
    const left = CombatConstants.MaxFlinch - 30;
    expect(v.downFill).toBeCloseTo(0.3, 6);
    expect(v.downHitsText).toBe(`弱あと${Math.ceil(left / light)}発 / 強あと${Math.ceil(left / heavy)}発`);
  });

  it('上限到達・ダウン中', () => {
    const hud = new MatchHud();
    expect(hud.update(snap({ player: player({ flinch: CombatConstants.MaxFlinch }) }), 0.016).downHitsText).toBe('上限到達');
    expect(hud.update(snap({ player: player({ flinch: 50, isDown: true }) }), 0.016).downHitsText).toBe('ダウン中');
  });

  it('腹パンあと / 膝あと と、腹ダウンの上限到達', () => {
    const v = new MatchHud().update(snap({ player: player({ heldBellyDamage: 50 }) }), 0.016);
    expect(v.bellyFill).toBeCloseTo(0.5, 6);
    expect(v.bellyHitsText).toBe(`腹パンあと${Math.ceil(50 / CombatConstants.HeldBellyPunchDamage)}発 / 膝あと${Math.ceil(50 / CombatConstants.HeldKneeBellyDamage)}発`);
    expect(new MatchHud().update(snap({ player: player({ hasHeldBellyDown: true }) }), 0.016).bellyHitsText).toBe('上限到達');
  });
});

describe('MatchHud 拘束の案内', () => {
  it('掴まれていなければ出さない', () => {
    expect(new MatchHud().update(snap({ grapple: grapple({ isGrappled: false }) }), 0.016).grappleVisible).toBe(false);
    expect(new MatchHud().update(snap({ player: player({ isDead: true }), grapple: grapple() }), 0.016).grappleVisible).toBe(false);
  });

  it('後ろ拘束: 連打の進み・必要数は切り上げ・位置は 232', () => {
    const v = new MatchHud().update(snap({ grapple: grapple({ progress: 0.25 }) }), 0.016);
    expect(v.grappleVisible).toBe(true);
    expect(v.grappleY).toBe(232);
    expect(v.grappleFill).toBeCloseTo(0.25, 6);
    expect(v.grappleText).toBe('拘束中（後ろから）　連打で逃げる\nJ / K / L を連打して脱出　3/13');
  });

  it('掴み方ごとの括弧書き', () => {
    expect(text({ kind: GrappleKind.Pin })).toContain('（押さえつけ）');
    expect(text({ kind: GrappleKind.Pin, isWallPin: true })).toContain('（壁に押さえつけ）');
    expect(text({ kind: GrappleKind.BearHug })).toContain('（ベアハッグ）');
    expect(text({ kind: GrappleKind.AnkleGrab })).toContain('（足を掴まれている）');
  });

  it('連打が一時停止中の文言', () => {
    expect(text({ isStruggleSuppressed: true })).toContain('連打は一時停止中');
  });

  it('壁の遷移段階ごとの文言（危険色）', () => {
    const cases: [WallStage, string][] = [
      [WallStage.Grab, '掴まれた'], [WallStage.Rise, '壁がせり上がる'], [WallStage.Throw, '壁へ投げられる'],
      [WallStage.Slam, '壁に叩きつけられた'], [WallStage.Lean, '壁をずり落ちる'], [WallStage.Regrip, '両腕を掴まれる'],
      [WallStage.Restrain, '引き起こされる'], [WallStage.TossWindup, 'レーンへ投げられる'], [WallStage.TossAir, 'レーンへ投げられる'],
      [WallStage.TossLand, '着地'], [WallStage.Held, '両手首を押さえられる'],
    ];
    for (const [phase, label] of cases) expect(text({ isWallTransition: true, wallPhase: phase })).toContain(label);
    const v = new MatchHud().update(snap({ grapple: grapple({ isWallTransition: true, wallPhase: WallStage.Slam }) }), 0.016);
    expect(v.grappleColor.g).toBeCloseTo(0.40, 6);
  });

  it('正面拘束の膝蹴り / 締め付けまでの残り。0.5 秒以下で危険色', () => {
    expect(text({ kind: GrappleKind.Pin, frontEscapeRemaining: 1.34 })).toContain('膝蹴りまで 1.3s');
    expect(text({ kind: GrappleKind.BearHug, frontEscapeRemaining: 2 })).toContain('締め付けまで 2.0s');
    const calm = new MatchHud().update(snap({ grapple: grapple({ frontEscapeRemaining: 1 }) }), 0.016);
    const danger = new MatchHud().update(snap({ grapple: grapple({ frontEscapeRemaining: 0.4 }) }), 0.016);
    expect(calm.grappleColor.g).toBeGreaterThan(0.5);
    expect(danger.grappleColor.g).toBeCloseTo(0.40, 6);
  });

  it('壁の人数・猶予・連打', () => {
    expect(text({ isPreparingPinHandOff: true })).toContain('背後から敵が来る');
    expect(text({ isWallGangActive: true, wallGangHits: 2, wallGangTotal: 3 })).toContain('3人がかり 2/3');
    expect(text({ isWallSplitActive: true, wallSplitHits: 4 })).toContain(`2人がかり 4/${CombatConstants.WallSplitPunchCount}`);
    expect(text({ wallPauseRemaining: 0.8 })).toContain('次の攻撃まで 0.8s');
    expect(text({ isWallSequenceActive: true })).toContain('連打で逃げる');
  });

  it('時間切れ: 解放 / 足取りは転ぶ。危険色にはしない', () => {
    expect(text({ hasTimeLimit: true, remaining: 3.25 })).toContain('あと 3.3s で解放');
    expect(text({ kind: GrappleKind.AnkleGrab, hasTimeLimit: true, remaining: 1 })).toContain('あと 1.0s で転ぶ');
    const v = new MatchHud().update(snap({ grapple: grapple({ hasTimeLimit: true, remaining: 0.2 }) }), 0.016);
    expect(v.grappleColor.g).toBeGreaterThan(0.5);
  });

  it('腹パン・顔パンの連撃・トドメ・投げ', () => {
    expect(text({}, belly({ isFinisherActive: true, isFaceSequence: true }))).toContain('顔面トドメ！');
    expect(text({}, belly({ isFinisherActive: true }))).toContain('腹へのトドメ！');
    expect(text({}, belly({ isPerforming: true, comboHitsLanded: 2, comboHitsTotal: 5 }))).toContain('腹パン！ 2/5');
    expect(text({}, belly({ isPerforming: true, isFaceCombo: true, comboHitsLanded: 1, comboHitsTotal: 3 }))).toContain('顔面！ 1/3');
    expect(text({}, belly({ isThrowIncoming: true }))).toContain('正面から投げが来る！');
    expect(text({}, belly({ nextThrowRemaining: 2.46 }))).toContain('投げまで 2.5s');
    expect(text({}, belly())).toContain('連打で逃げる');
  });

  it('連撃中・投げが来る間は帯を中央下（26）へ退ける', () => {
    const v = new MatchHud().update(snap({ grapple: grapple(), bellyPunch: belly({ isCameraActive: true }) }), 0.016);
    expect(v.grappleY).toBe(26);
    const v2 = new MatchHud().update(snap({ grapple: grapple(), bellyPunch: belly({ isThrowIncoming: true }) }), 0.016);
    expect(v2.grappleY).toBe(26);
  });

  it('受け渡し中は文言だけ出してゲージは 0', () => {
    const v = new MatchHud().update(snap({ grapple: grapple({ isHandingOff: true, progress: 0.7 }) }), 0.016);
    expect(v.grappleText).toBe('受け渡し中');
    expect(v.grappleFill).toBe(0);
  });

  it('進みが増えると色が赤から緑へ寄る', () => {
    const lo = new MatchHud().update(snap({ grapple: grapple({ progress: 0 }) }), 0.016);
    const hi = new MatchHud().update(snap({ grapple: grapple({ progress: 1 }) }), 0.016);
    expect(hi.grappleFillColor.r).toBeLessThan(lo.grappleFillColor.r);
    expect(hi.grappleFillColor.g).toBeGreaterThan(lo.grappleFillColor.g);
  });

  it('馬乗り: 段階ごとの文言・位置 96・引きずり起こしの進み', () => {
    const mount = (stage: MountBeat, haul: { blocksGetUp: boolean; escapeProgress: number } | null = null) =>
      ({ blocksGetUp: true, stage, escapeProgress: 0.4, haul });
    const view = (m: ReturnType<typeof mount>) => new MatchHud().update(snap({ mount: m }), 0.016);
    expect(view(mount(MountBeat.Strike)).grappleText).toBe('マウント ─ 連打で脱出');
    expect(view(mount(MountBeat.Roll)).grappleText).toBe('仰向けに返される');
    expect(view(mount(MountBeat.Dismount)).grappleText).toBe('押さえ込みが解ける');
    expect(view(mount(MountBeat.Strike)).grappleY).toBe(96);
    expect(view(mount(MountBeat.Strike)).grappleFill).toBeCloseTo(0.4, 6);
    const h = view(mount(MountBeat.Strike, { blocksGetUp: true, escapeProgress: 0.9 }));
    expect(h.grappleText).toBe('引きずり起こされる ─ 連打で振りほどく');
    expect(h.grappleFill).toBeCloseTo(0.9, 6);
  });

  it('時間切れで解放された直後は 1.5 秒だけ文言を出す（足取りは転んだ）', () => {
    const hud = new MatchHud();
    hud.onGrappleReleased(GrappleKind.AnkleGrab);
    const g = grapple({ isGrappled: false });
    let v = hud.update(snap({ grapple: g }), 1.0);
    expect(v.grappleVisible).toBe(true);
    expect(v.grappleText).toBe('足を取られて転んだ');
    v = hud.update(snap({ grapple: g }), 0.4);
    expect(v.grappleVisible).toBe(true);
    v = hud.update(snap({ grapple: g }), 0.2);
    expect(v.grappleVisible).toBe(false);

    hud.onGrappleReleased(GrappleKind.Pin);
    expect(hud.update(snap({ grapple: g }), 0.016).grappleText).toBe('押さえつけから解放された');
  });
});

describe('MatchHud 波・ロック・手首', () => {
  const enc = (o = {}) => ({ kills: 4, alive: 2, wave: 2, cleared: false, arenaMovingNext: false, nextWaveRemaining: 0.84, stageCleared: false, clearTimeSeconds: 0, bestClearSeconds: 0, ...o });

  it('戦闘中は 撃破 / 残り', () => {
    expect(new MatchHud().update(snap({ encounter: enc() }), 0.016).encounterText).toBe('撃破 4　残り 2');
  });
  it('片付いたら次の案内（同じアリーナは残り秒、別アリーナは右へ進め）', () => {
    expect(new MatchHud().update(snap({ encounter: enc({ cleared: true }) }), 0.016).encounterText).toBe('次の一団まで 0.8s');
    expect(new MatchHud().update(snap({ encounter: enc({ cleared: true, arenaMovingNext: true }) }), 0.016).encounterText).toBe('右へ進め → 次のエリア');
  });
  it('ステージクリアのバナーとタイム', () => {
    const v = new MatchHud().update(snap({ encounter: enc({ cleared: true, stageCleared: true, clearTimeSeconds: 83.4, bestClearSeconds: 0, wave: 10, kills: 30 }) }), 0.016);
    expect(v.bannerVisible).toBe(true);
    expect(v.bannerTitle).toBe('STAGE CLEAR');
    expect(v.bannerDetail).toBe('タイム 1:23.4　ベスト --:--');
    expect(v.encounterText).toBe('撃破 30　全 10 波');
  });
  it('秒の書式', () => {
    expect(clock(0)).toBe('--:--');
    expect(clock(5.04)).toBe('0:05.0');
    expect(clock(125.55)).toBe('2:05.5');
  });

  it('画面ロックの案内: ロック中だけ。右端が近いほど明るく、0.35m 未満で点滅。クリア後は消える', () => {
    const view = (room: number, t = 0, e = null as ReturnType<typeof enc> | null) =>
      new MatchHud().update(snap({ screenLocked: true, lockRoom: room, unscaledTime: t, encounter: e }), 0.016);
    expect(new MatchHud().update(snap({ screenLocked: false, lockRoom: 3 }), 0.016).lockVisible).toBe(false);
    expect(new MatchHud().update(snap({ screenLocked: true, lockRoom: null }), 0.016).lockVisible).toBe(false);
    expect(view(3).lockColor.a).toBeCloseTo(0.45, 6);
    expect(view(0.75).lockColor.a).toBeCloseTo(0.725, 6);
    const pulsing = view(0.1, Math.PI / 16); // sin(π/2) = 1
    expect(pulsing.lockColor.a).toBeCloseTo(Math.min(1, 0.45 + 0.55 * (1 - 0.1 / 1.5)), 6);
    expect(view(0.1, -Math.PI / 16).lockColor.a).toBeLessThan(pulsing.lockColor.a);
    expect(view(1, 0, enc({ stageCleared: true })).lockVisible).toBe(false);
  });

  it('手首ロックの案内', () => {
    const v = new MatchHud().update(snap({ wrist: { isLocked: true, inputs: 3, inputsToBreak: 8, remaining: 2.46 } }), 0.016);
    expect(v.wristVisible).toBe(true);
    expect(v.wristText).toBe('手首ロック — J/K/L で割る 3/8　2.5s');
    expect(new MatchHud().update(snap({ wrist: { isLocked: false, inputs: 0, inputsToBreak: 8, remaining: 0 } }), 0.016).wristVisible).toBe(false);
  });
});
