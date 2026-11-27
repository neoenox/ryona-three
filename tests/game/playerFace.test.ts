import { describe, it, expect } from 'vitest';
import {
  PlayerFace, VoiceEnvelope, Vowel, FaceAnimState, DefaultFacePain, DefaultBellyPain, lerpPain, hurtFaceSheet,
  type FaceSink, type FaceGrapple, type FaceAnim, type FaceMount, type PlayerFaceEnv,
} from '../../src/game/playerFace';
import { HitResult, StaggerTier, GrappleKind } from '../../src/core';
import { SfxId } from '../../src/game/feel/proceduralSfx';

class FakeSink implements FaceSink {
  exp: Record<string, number> = {};
  eyeAngry = 0; browAngry = 0; brow = 0;
  constructor(readonly hasWorriedBrow = true) {}
  setExpression(k: string, w: number) { this.exp[k] = w; }
  setEyeAngry(w: number) { this.eyeAngry = w; }
  setBrowAngry(w: number) { this.browAngry = w; }
  setWorriedBrow(w: number) { this.brow = w; }
  worriedBrow() { return this.brow; }
}

const grappleOf = (o: Partial<FaceGrapple> = {}): FaceGrapple => ({
  isGrappled: true, isHandingOff: false, kind: GrappleKind.Back, isBearHugContact: false, isWallPin: false,
  frontEscapePoseWeight: 0, frontEscapeEffort: 0, wallEntranceSurprise: 0, kneeResetLift: 0, ...o,
});
const animOf = (o: Partial<FaceAnim> = {}): FaceAnim => ({
  state: FaceAnimState.Other, stateTime: 0, stateDuration: 1, heldFacePunchImpulse: 0, heldFacePunchBrace: 0, heldComboDangle: 0,
  isHeldBellyPunch: false, isHeldFacePunch: false, heldBellyPunchFold: 0, heldBellyPunchAge: 0, heldBellyPunchFatigue: 0,
  heldBellyCaptorLift: 0, heldFacePunchFatigue: 0, dreadLook: 0, finisherHoistWeight: 0, ...o,
});

function setup(opts: { sink?: FakeSink | null } = {}) {
  const state = {
    now: 100, dead: false,
    grapple: null as FaceGrapple | null, anim: null as FaceAnim | null, mount: null as FaceMount | null,
  };
  const env: PlayerFaceEnv = {
    now: () => state.now, random: () => 0.5,
    get isDead() { return state.dead; },
    grapple: () => state.grapple, anim: () => state.anim, mount: () => state.mount,
  };
  const sink = opts.sink === undefined ? new FakeSink() : opts.sink;
  const face = new PlayerFace(env, sink);
  const step = (dt = 1 / 60, n = 1) => { for (let i = 0; i < n; i++) { state.now += dt; face.update(dt); } };
  return { face, sink, state, step };
}
const hit = (tier: StaggerTier, damage = 10) => new HitResult(damage, tier);
const FACE = { belly: false, attackerIsCaptor: false };
const BELLY = { belly: true, attackerIsCaptor: false };

describe('PainShape', () => {
  it('既定の配合と lerp', () => {
    // 2026-11-27: 苦痛に耐える顔へ変更（眉を下げて寄せ、口を結び、歯を食いしばる）。
    expect(DefaultFacePain).toEqual({ angry: 0.95, sad: 0.18, mouth: 0.10, grit: 1.00, blink: 1 });
    expect(DefaultBellyPain).toEqual({ angry: 0.93, sad: 0.24, mouth: 0.52, grit: 0.40, blink: 1 });
    const m = lerpPain(DefaultFacePain, DefaultBellyPain, 0.5);
    expect(m.angry).toBeCloseTo(0.94, 6);
    expect(m.mouth).toBeCloseTo(0.31, 6);
    expect(lerpPain(DefaultFacePain, DefaultBellyPain, 5)).toEqual(DefaultBellyPain);
  });
  it('表情シートは 8 種で、閉じるだけ以外は目に力が入る', () => {
    const sheet = hurtFaceSheet();
    expect(sheet).toHaveLength(8);
    expect(sheet[0][1].Fcl_EYE_Angry).toBe(0);
    expect(sheet[1][1].Fcl_EYE_Angry).toBe(0.8);
    expect(sheet[6][1].Fcl_BRW_Angry).toBeCloseTo(0.35, 6);
  });
});

describe('VoiceEnvelope', () => {
  it('波形から音量の推移・声の始まりと終わり・2 つ目の山を求める', () => {
    const rate = 1000; // 20ms = 20 サンプル
    const s = new Float32Array(400); // 0.4 秒
    const fill = (from: number, to: number, v: number) => { for (let i = from * rate; i < to * rate; i++) s[i] = v; };
    fill(0.04, 0.12, 0.8); // 1 つ目の山
    fill(0.24, 0.32, 0.8); // 2 つ目の山（0.12-0.24 は無音）
    const env = VoiceEnvelope.fromSamples(s, rate, 0.4);
    expect(env.soundStart).toBeCloseTo(0.04, 6);
    expect(env.soundEnd).toBeCloseTo(0.32, 6);
    expect(env.secondPeak).toBeCloseTo(0.24, 6);
    expect(env.at(0.06)).toBeGreaterThan(0.9);
    expect(env.at(0.18)).toBe(0);
    expect(env.at(-1)).toBe(0);
    expect(env.at(99)).toBe(0);
  });
  it('1 つの山だけなら secondPeak は負。読めなければ半開き 0.6 で代用', () => {
    const s = new Float32Array(200).fill(0.5);
    expect(VoiceEnvelope.fromSamples(s, 1000, 0.2).secondPeak).toBeLessThan(0);
    const e = VoiceEnvelope.fromSamples(null, 1000, 0.7);
    expect(e.at(0.01)).toBeCloseTo(0.6, 6);
    expect(e.soundEnd).toBe(0.7);
  });
});

describe('PlayerFace 被弾', () => {
  it('段ごとの濃さ: 小 0.66 / 中 0.88 / 大 1 に raise 0.05 秒で近づく。強い方を残す', () => {
    const t = setup();
    t.face.onHitReceived(hit(StaggerTier.Medium), FACE);
    t.step(0.05);
    expect(t.face.painNow).toBeCloseTo(0.88, 3);
    t.face.onHitReceived(hit(StaggerTier.Small), FACE); // 弱い一撃で上書きしない
    t.step(0.05);
    expect(t.face.painNow).toBeCloseTo(0.88, 3);
  });

  it('腹パンは濃さ +0.10 で、配合が腹パン側へ寄る', () => {
    const t = setup();
    t.face.onHitReceived(hit(StaggerTier.Small), BELLY);
    t.step(0.05);
    expect(t.face.painNow).toBeCloseTo(0.76, 3);
    expect(t.face.bellyBlend).toBeGreaterThan(0.9);
    t.step(1 / 60, 120); // 戻る
    expect(t.face.painNow).toBe(0);
  });

  it('目を閉じる時間（1.2 秒）が過ぎるとゆっくり戻る', () => {
    const t = setup();
    const r = hit(StaggerTier.Large);
    t.face.onHitReceived(r, FACE);
    t.step(0.05);
    expect(t.face.painNow).toBe(1);
    t.step(1 / 60, 30); // +0.5 秒、まだ 1.2 秒に達していない
    expect(t.face.painNow).toBe(1);
    t.step(1 / 60, 45); // 合計 1.25 秒、保持が切れる
    expect(t.face.painNow).toBeLessThan(1);
    t.step(1 / 60, 30); // +0.5 秒で戻りきる
    expect(t.face.painNow).toBe(0);
  });

  it('殴られると反射で目を強く閉じる（squeeze 1）。拘束中は 0.32 秒、通常は 0.45 秒', () => {
    const t = setup();
    t.face.onHitReceived(hit(StaggerTier.Small), FACE);
    t.step(0.05, 2);
    expect(t.face.squeeze).toBe(1);
    t.step(0.2, 2); // 0.5 秒後
    expect(t.face.squeeze).toBeLessThan(1);

    const h = setup();
    h.state.grapple = grappleOf();
    h.face.onHitReceived(hit(StaggerTier.Small), FACE);
    h.step(0.1, 3); // 0.3 秒後はまだ閉じている
    expect(h.face.squeeze).toBe(1);
    h.step(0.1, 3);
    expect(h.face.squeeze).toBeLessThan(1);
  });

  it('ダメージ 0 の被弾では目を閉じない。死亡中も閉じない', () => {
    const t = setup();
    t.face.onHitReceived(hit(StaggerTier.None, 0), FACE);
    t.step(0.05, 2);
    expect(t.face.squeeze).toBe(0);
    const d = setup();
    d.face.onHitReceived(hit(StaggerTier.Small), FACE);
    d.state.dead = true;
    d.step(0.05, 3);
    expect(d.face.squeeze).toBe(0);
  });

  it('締め付けの密着は攻撃者が拘束役のとき表情を作らない', () => {
    const t = setup();
    t.state.grapple = grappleOf({ kind: GrappleKind.BearHug, isBearHugContact: true });
    t.face.onHitReceived(hit(StaggerTier.Large), { belly: false, attackerIsCaptor: true });
    t.step(0.05, 2);
    expect(t.face.painNow).toBe(0);
    expect(t.face.squeeze).toBe(0);
  });
});

describe('PlayerFace 声と口', () => {
  const clip = (len = 400) => {
    const s = new Float32Array(len).fill(0.5);
    return { length: len, duration: len / 1000, getChannelData: () => s };
  };

  it('声が鳴ると、その母音に口を置き換える（小=う / 大=あ / 腹=お）', () => {
    const cases: [SfxId, Vowel][] = [[SfxId.HurtSmall, Vowel.U], [SfxId.HurtLarge, Vowel.A], [SfxId.HurtBelly, Vowel.O]];
    for (const [id, vowel] of cases) {
      const t = setup();
      t.face.onHurtVoice(id, clip(), 1);
      t.step(0.05, 4);
      expect(t.face.voiceVowel).toBe(vowel);
      expect(t.face.voiceOpen).toBeGreaterThan(0.5);
    }
  });

  it('声が終わると口が戻り、母音は None', () => {
    const t = setup();
    t.face.onHurtVoice(SfxId.HurtLarge, clip(100), 1);
    t.step(0.05, 3);
    expect(t.face.voiceVowel).toBe(Vowel.A);
    t.step(0.1, 10);
    expect(t.face.voiceVowel).toBe(Vowel.None);
    expect(t.face.voiceOpen).toBe(0);
  });

  it('声の間は表情の口を置き換える（Angry/Sad を 0 にして ou を書く）', () => {
    const t = setup();
    t.face.onHitReceived(hit(StaggerTier.Large), FACE);
    t.face.onHurtVoice(SfxId.HurtSmall, clip(), 1);
    t.step(0.05, 6);
    expect((t.sink as FakeSink).exp.ou).toBeGreaterThan(0.5);
    expect((t.sink as FakeSink).exp.angry).toBeLessThan(0.05);
  });

  it('拘束中の声は目を閉じる時間を延ばさず、通常は声の長さまで延ばす', () => {
    const a = setup();
    a.face.onHurtVoice(SfxId.HurtSmall, clip(1000), 1); // 1 秒の声
    a.step(0.1, 10);
    expect(a.face.squeeze).toBe(1);
    const h = setup();
    h.state.grapple = grappleOf();
    h.face.onHurtVoice(SfxId.HurtSmall, clip(1000), 1);
    h.step(0.1, 10);
    expect(h.face.squeeze).toBe(0);
  });

  it('死亡中・声が無ければ何もしない', () => {
    const t = setup();
    t.state.dead = true;
    t.face.onHurtVoice(SfxId.HurtSmall, clip(), 1);
    t.face.onHurtVoice(SfxId.HurtSmall, null, 1);
    t.step(0.05, 3);
    expect(t.face.voiceVowel).toBe(Vowel.None);
  });
});

describe('PlayerFace 平常・倒れている間', () => {
  it('まばたき: 2 秒後に始まり、閉じて開く。間隔は乱数で決まる', () => {
    const t = setup();
    t.step(1 / 60, 125); // 約 2.08 秒
    let max = 0;
    for (let i = 0; i < 20; i++) { t.step(0.01); max = Math.max(max, t.face.blinkAmount()); }
    expect(max).toBe(1);
    t.step(0.05, 5);
    expect(t.face.blinkAmount()).toBe(0);
  });
  it('まばたきを無効にできる', () => {
    const t = setup();
    t.face.blinkEnabled = false;
    t.step(1 / 60, 600);
    expect(t.face.blinkAmount()).toBe(0);
  });

  it('ダウン中は濃さ 0.80 を保ち、倒れきる手前（進み 0.38 超）で半目になる（閉じきらない）', () => {
    // 以前は倒れている間ずっと目を閉じていて、顔が読めなかった（2026-11-27）。
    const t = setup();
    t.state.anim = animOf({ state: FaceAnimState.Down, stateTime: 0.2, stateDuration: 1 });
    t.step(0.05, 20);
    expect(t.face.painNow).toBeCloseTo(0.8, 3);
    expect(t.face.eyeCloseWeight).toBe(0);
    t.state.anim = animOf({ state: FaceAnimState.Down, stateTime: 0.5, stateDuration: 1 });
    t.step(0.05, 6);
    expect(t.face.eyeCloseWeight).toBeCloseTo(t.face.downEyeLid, 6);
    expect(t.face.downEyeLid).toBeLessThan(0.5);
    // 実際にまぶたへ書き込まれる値も閉じきらない（苦痛の表情の「目を閉じる」も半目で止める）。
    const sink = t.sink as FakeSink;
    const lid = Math.max(sink.exp.blink ?? 0, sink.exp.blinkLeft ?? 0, sink.exp.blinkRight ?? 0);
    expect(lid).toBeLessThan(0.6);
  });

  it('立ち上がり: 濃さ 0.45、進み 0.55 未満は半目、過ぎたら開ける', () => {
    const t = setup();
    t.state.anim = animOf({ state: FaceAnimState.GetUp, stateTime: 0.3, stateDuration: 1 });
    t.step(0.05, 10);
    expect(t.face.painNow).toBeCloseTo(0.45, 3);
    expect(t.face.eyeCloseWeight).toBeCloseTo(t.face.downEyeLid, 6);
    t.state.anim = animOf({ state: FaceAnimState.GetUp, stateTime: 0.7, stateDuration: 1 });
    t.step(0.05, 8);
    expect(t.face.eyeCloseWeight).toBe(0);
  });

  it('グロッキー（dangle > 0.5）や抱え上げでは目を閉じる', () => {
    const t = setup();
    t.state.anim = animOf({ heldComboDangle: 0.6 });
    t.step(0.05, 8);
    expect(t.face.eyeCloseWeight).toBe(1);
  });

  it('previewAmount で濃さを固定し、previewBelly で配合を寄せる', () => {
    const t = setup();
    t.face.previewAmount = 0.5;
    t.face.previewBelly = 1;
    t.step(0.05);
    expect((t.sink as FakeSink).exp.angry).toBeCloseTo(0.93 * 0.5, 6);
    expect((t.sink as FakeSink).exp.aa).toBeCloseTo(0.52 * 0.5, 6);
  });

  it('VRM が無くても配合・目の squeeze は進む', () => {
    const t = setup({ sink: null });
    t.face.onHitReceived(hit(StaggerTier.Small), BELLY);
    t.step(0.05, 3);
    expect(t.face.bellyBlend).toBe(1);
    expect(t.face.squeeze).toBe(1);
  });
});

describe('PlayerFace 書き込み', () => {
  it('強く閉じた目は blink に最大値で載り、目と眉に力が入る（Eye 0.8 / 眉 0.7 / 困り眉 0.45）', () => {
    const t = setup();
    t.face.onHitReceived(hit(StaggerTier.Large), FACE);
    t.step(0.05, 3);
    const s = t.sink as FakeSink;
    expect(s.exp.blink).toBe(1);
    expect(s.eyeAngry).toBeCloseTo(80, 6);
    expect(s.browAngry).toBeCloseTo(70, 6);
    expect(s.brow).toBeGreaterThanOrEqual(45);
  });

  it('苦悶が強いあいだはまばたきを混ぜない（blinkScale = 1 - 2×痛み）', () => {
    const t = setup();
    t.face.previewAmount = -1;
    t.face.onHitReceived(hit(StaggerTier.Large), FACE);
    t.step(0.05, 2);
    expect((t.sink as FakeSink).exp.blink).toBe(1);
  });
});

describe('PlayerFace 拘束中', () => {
  it('通常の拘束: 困り眉（65 + 17×怯え）で目を開けて怯える', () => {
    const t = setup();
    t.state.grapple = grappleOf({ frontEscapePoseWeight: 1, frontEscapeEffort: 0 });
    t.state.anim = animOf();
    t.step(0.05, 3);
    expect((t.sink as FakeSink).brow).toBeCloseTo(82, 5);
    expect((t.sink as FakeSink).exp.blink).toBe(0);
  });

  it('膝の予備動作（正面の押さえつけ）は眉をはっきり上げる（≥76）', () => {
    const t = setup();
    t.state.grapple = grappleOf({ kind: GrappleKind.Pin, frontEscapePoseWeight: 0 });
    t.state.anim = animOf();
    t.step(0.05, 3);
    expect((t.sink as FakeSink).brow).toBeGreaterThanOrEqual(76);
  });

  it('顔面パンチの被弾瞬間: 目を強く瞑り歯を食いしばる（眉 92 / ih 0.88 / aa 0.58）', () => {
    const t = setup();
    t.state.grapple = grappleOf();
    t.state.anim = animOf({ isHeldFacePunch: true, heldFacePunchImpulse: 0.5 });
    t.step(0.05, 3);
    const s = t.sink as FakeSink;
    expect(s.brow).toBe(92);
    expect(s.exp.ih).toBeCloseTo(0.88 * 1, 1);
    expect(s.exp.blink).toBe(1);
  });

  it('壁の二人目登場の「えっ？」: 眉を上げ、目を丸くして surprised を出す', () => {
    const t = setup();
    t.state.grapple = grappleOf({ isWallPin: true, wallEntranceSurprise: 1 });
    t.state.anim = animOf();
    t.step(0.05, 3);
    const s = t.sink as FakeSink;
    expect(s.exp.surprised).toBeCloseTo(0.85, 6);
    expect(s.brow).toBeGreaterThanOrEqual(100);
    expect(s.exp.blink).toBe(0);
  });

  it('ダメージの直後 1.2 秒は、どの表情でも目を閉じたまま。surprised は 0', () => {
    const t = setup();
    t.state.grapple = grappleOf({ isWallPin: true, wallEntranceSurprise: 1 });
    t.state.anim = animOf();
    t.face.onHitReceived(hit(StaggerTier.Small), BELLY); // 拘束中の腹は短い反応
    t.step(0.05, 12); // 0.6 秒
    expect((t.sink as FakeSink).exp.blink).toBe(1);
    expect((t.sink as FakeSink).exp.surprised).toBe(0);
    t.step(0.1, 10); // 1.6 秒
    expect((t.sink as FakeSink).exp.surprised).toBeGreaterThan(0.5);
  });

  it('拘束が解けると surprised と困り眉を元に戻す', () => {
    const t = setup();
    t.state.grapple = grappleOf({ isWallPin: true, wallEntranceSurprise: 1 });
    t.state.anim = animOf();
    t.step(0.05, 3);
    t.state.grapple = null;
    t.step(0.05, 3);
    expect((t.sink as FakeSink).exp.surprised).toBe(0);
  });

  it('困り眉のメッシュが無ければ Sad の表情で代用する（sad > 0）', () => {
    const t = setup({ sink: new FakeSink(false) });
    t.state.grapple = grappleOf({ frontEscapePoseWeight: 1 });
    t.state.anim = animOf();
    t.step(0.05, 3);
    expect((t.sink as FakeSink).exp.sad).toBeGreaterThan(0.5);
  });
});

describe('PlayerFace 馬乗り', () => {
  it('跨られ・振りかぶりへの恐怖: 眉を上げて見上げる（目は開いたまま、疲れで少し細まる）', () => {
    const t = setup();
    t.state.mount = { fear: 1, headRecoil: 0, mountFatigue: 0, isMountKnockedOut: false };
    t.step(0.05, 3);
    const s = t.sink as FakeSink;
    expect(s.brow).toBeCloseTo(94, 5);
    expect(s.exp.surprised).toBeCloseTo(0.30, 5);
    expect(s.exp.blink).toBeLessThan(0.1);
  });

  it('被弾瞬間: 目を強く瞑る（impact = min(1, hit×1.6)）', () => {
    const t = setup();
    t.state.mount = { fear: 1, headRecoil: 0.5, mountFatigue: 0, isMountKnockedOut: false };
    t.step(0.05, 3);
    const s = t.sink as FakeSink;
    expect(s.brow).toBe(95);
    expect(s.exp.blink).toBeCloseTo(0.925, 3);
    expect(s.eyeAngry).toBeCloseTo(80 * 0.8, 3);
  });

  it('5 発目後の失神: 半目ではなく、目を閉じる設定なら全閉じ', () => {
    const t = setup();
    t.state.mount = { fear: 1, headRecoil: 0, mountFatigue: 1, isMountKnockedOut: true };
    t.step(0.05, 3);
    expect((t.sink as FakeSink).exp.blink).toBe(1);
    expect((t.sink as FakeSink).brow).toBe(68);
    t.face.closeEyesWhenHurt = false;
    t.step(0.05, 3);
    expect((t.sink as FakeSink).exp.blink).toBeCloseTo(0.78, 5);
  });

  it('馬乗りが終わると surprised を戻す', () => {
    const t = setup();
    t.state.mount = { fear: 1, headRecoil: 0, mountFatigue: 0, isMountKnockedOut: false };
    t.step(0.05, 3);
    t.state.mount = null;
    t.step(0.05, 3);
    expect((t.sink as FakeSink).exp.surprised).toBe(0);
  });
});
