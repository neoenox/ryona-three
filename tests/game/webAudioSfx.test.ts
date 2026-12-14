// WebAudioSfx（ProceduralSfx の再生側）の移植のテスト。AudioContext は最小の偽物で受ける。期待値は ProceduralSfx.cs の式・定数から出した。
import { describe, expect, test } from 'vitest';
import { SfxId, SpatialVoices, Voices, gain } from '../../src/game/feel/proceduralSfx';
import { SfxAudioBuffer, SfxAudioContext, SfxGain, SfxNode, SfxPanner, SfxSource, WebAudioSfx } from '../../src/game/feel/webAudioSfx';

interface Started { buffer: SfxAudioBuffer | null; rate: number; gain: number; panner: SfxPanner | null }

function fakeContext() {
  const started: Started[] = [];
  // 接続先は名前付きの型（SfxNode）なので、自分自身を返す connect を持たせる。
  const destination: SfxNode = { name: 'destination', connect: () => destination };
  const listener = { positionX: { value: 0 }, positionY: { value: 0 }, positionZ: { value: 0 } };
  const ctx: SfxAudioContext = {
    listener,
    sampleRate: 44100,
    destination,
    createBuffer(_ch, length, sr) {
      const data = new Float32Array(length);
      return { length, duration: length / sr, getChannelData: () => data };
    },
    createBufferSource() {
      const src = {
        buffer: null as SfxAudioBuffer | null,
        playbackRate: { value: 1 },
        gainNode: null as SfxGain | null,
        connect(node: unknown) { (src as { gainNode: unknown }).gainNode = node; return node; },
        start() {
          const gn = (src as { gainNode: SfxGain & { out?: SfxPanner | null } }).gainNode;
          started.push({ buffer: src.buffer, rate: src.playbackRate.value, gain: gn.gain.value, panner: (gn as { panner?: SfxPanner | null }).panner ?? null });
        },
      };
      return src as unknown as SfxSource;
    },
    createGain() {
      const g = { gain: { value: 1 }, panner: null as SfxPanner | null, connect(node: unknown) { if (node && (node as SfxPanner).positionX) g.panner = node as SfxPanner; return node; } };
      return g as unknown as SfxGain;
    },
    createPanner() {
      const p = {
        panningModel: '', distanceModel: '', refDistance: 0, maxDistance: 0, rolloffFactor: 0,
        positionX: { value: 0 }, positionY: { value: 0 }, positionZ: { value: 0 },
        connect(node: unknown) { return node; },
      };
      return p as unknown as SfxPanner;
    },
  };
  return { ctx, started };
}

const fixed = (v: number) => () => v;

describe('再生（Play）', () => {
  test('音量は 音ごとの基準 × volume × MasterVolume（0.4）。volume は 0..1 に丸める', () => {
    const { ctx, started } = fakeContext();
    const sfx = new WebAudioSfx(ctx, fixed(0.5));
    sfx.play(SfxId.Impact, 0.5);
    expect(started[0].gain).toBeCloseTo(0.95 * 0.5 * 0.4, 6);
    sfx.play(SfxId.Impact, 9);
    expect(started[1].gain).toBeCloseTo(0.95 * 1 * 0.4, 6);
    sfx.masterVolume = 2;
    sfx.play(SfxId.Swing, 1);
    expect(started[2].gain).toBeCloseTo(0.38, 6);
    sfx.masterVolume = 0;
    sfx.play(SfxId.Swing, 1);
    expect(started[3].gain).toBe(0);
  });

  test('ピッチ: 揺らぎが無い音は原音（1）、揺らぐ音は ±幅（Impact は ±5%）。0.5〜1.6 に丸める', () => {
    const { ctx, started } = fakeContext();
    const lo = new WebAudioSfx(ctx, fixed(0)), hi = new WebAudioSfx(ctx, fixed(1)), mid = new WebAudioSfx(ctx, fixed(0.5));
    mid.play(SfxId.Impact);
    expect(started[0].rate).toBeCloseTo(1, 6);
    lo.play(SfxId.Impact);
    expect(started[1].rate).toBeCloseTo(0.95, 6);
    hi.play(SfxId.Impact);
    expect(started[2].rate).toBeCloseTo(1.05, 6);
    hi.play(SfxId.Step);
    expect(started[3].rate).toBeCloseTo(1.09, 6);
    mid.play(SfxId.Clear); // 揺らぎ 0
    expect(started[4].rate).toBe(1);
    mid.play(SfxId.Clear, 1, 9);
    expect(started[5].rate).toBe(1.6);
    mid.play(SfxId.Clear, 1, 0.1);
    expect(started[6].rate).toBe(0.5);
  });

  test('波形が無い声（録音素材の読み込み前）は鳴らさない。loadVoice で渡すと鳴る', () => {
    const { ctx, started } = fakeContext();
    const sfx = new WebAudioSfx(ctx, fixed(0.5));
    expect(sfx.hasClip(SfxId.HurtSmall)).toBe(false);
    sfx.play(SfxId.HurtSmall);
    expect(started.length).toBe(0);
    const voice = ctx.createBuffer(1, 4410, 44100);
    sfx.loadVoice(SfxId.HurtSmall, voice);
    sfx.play(SfxId.HurtSmall, 1);
    expect(started.length).toBe(1);
    expect(started[0].buffer).toBe(voice);
    expect(started[0].gain).toBeCloseTo(0.70 * 0.4, 6);
  });

  test('suspended な AudioContext は resume を 1 回だけ呼び、再開後に鳴らす（競合しても同じ Promise）', async () => {
    const { ctx: base, started } = fakeContext();
    let state = 'suspended';
    let release: (() => void) | undefined;
    const ctx = {
      ...base,
      get state() { return state; },
      resume: () => {
        let resolve!: () => void;
        const promise = new Promise<void>(r => { resolve = r; });
        release = () => { state = 'running'; resolve(); };
        return promise;
      },
    } as SfxAudioContext;
    const sfx = new WebAudioSfx(ctx, fixed(0.5));
    sfx.play(SfxId.Swing);
    sfx.play(SfxId.Impact);
    expect(sfx.resumeCount).toBe(1);
    expect(started.length).toBe(0); // 再開前は鳴らさない
    const first = sfx.resume();
    expect(first).toBe(sfx.resume());
    expect(sfx.resumeCount).toBe(1);
    release?.();
    await first;
    expect(started.length).toBe(2);
  });

  test('被弾の声を鳴らすと、声の種類・素材・高さが通知される（表情が口を合わせるのに使う）。他の音では通知しない', () => {
    const { ctx } = fakeContext();
    const sfx = new WebAudioSfx(ctx, fixed(0.5));
    const voice = ctx.createBuffer(1, 4410, 44100);
    sfx.loadVoice(SfxId.HurtBelly, voice);
    const got: { id: SfxId; pitch: number }[] = [];
    sfx.hurtVoicePlayed.on(e => got.push({ id: e.id, pitch: e.pitch }));
    sfx.play(SfxId.Impact);
    expect(got.length).toBe(0);
    sfx.play(SfxId.HurtBelly);
    expect(got.length).toBe(1);
    expect(got[0].id).toBe(SfxId.HurtBelly);
    expect(got[0].pitch).toBeCloseTo(1, 6);
  });

  test('鳴らした回数を数える。ログが有効なら音量とピッチを出す', () => {
    const { ctx } = fakeContext();
    const sfx = new WebAudioSfx(ctx, fixed(0.5));
    const lines: string[] = [];
    sfx.log = m => lines.push(m);
    sfx.play(SfxId.Swing);
    expect(lines.length).toBe(0);
    sfx.logPlays = true;
    sfx.play(SfxId.Swing);
    sfx.play(SfxId.Swing);
    expect(sfx.playCounts.get(SfxId.Swing)).toBe(3);
    expect(lines.length).toBe(2);
    expect(lines[0]).toContain('Swing');
  });

  test('定数: 声は 2D 6 本・3D 4 本。基準音量の表は C# どおり', () => {
    expect(Voices).toBe(6);
    expect(SpatialVoices).toBe(4);
    expect([SfxId.Swing, SfxId.Impact, SfxId.Stagger].map(gain)).toEqual([0.38, 0.95, 1.00]);
  });
  test('AudioListener を彼女の位置へ動かす（後半のアリーナでも 3D 音が減衰しない）', () => {
    const { ctx, sfx } = (() => { const h = fakeContext(); return { ...h, sfx: new WebAudioSfx(h.ctx, fixed(0.5)) }; })();
    sfx.setListener({ x: -34, y: 1.2, z: 0.5 });
    expect(ctx.listener?.positionX?.value).toBe(-34);
    expect(ctx.listener?.positionY?.value).toBe(1.2);
    expect(ctx.listener?.positionZ?.value).toBe(0.5);
  });
});

describe('3D（PlayAt / PlayOn）', () => {
  test('位置から鳴らす: 線形減衰（2〜24m）で、位置が音源に入る。音源は 4 本を順に使い回す', () => {
    const { ctx, started } = fakeContext();
    const sfx = new WebAudioSfx(ctx, fixed(0.5));
    sfx.playAt({ x: 3, y: 1, z: -2 }, SfxId.BodyDrop, 0.8);
    expect(started.length).toBe(1);
    const p = started[0].panner!;
    expect(p.distanceModel).toBe('linear');
    expect(p.refDistance).toBe(2);
    expect(p.maxDistance).toBe(24);
    expect([p.positionX.value, p.positionY.value, p.positionZ.value]).toEqual([3, 1, -2]);
    expect(started[0].gain).toBeCloseTo(0.85 * 0.8 * 0.4, 6);
    for (let i = 1; i < 6; i++) sfx.playAt({ x: i, y: 0, z: 0 }, SfxId.BodyDrop);
    expect(started.length).toBe(6);
    expect(started[5].panner!.positionX.value).toBe(5);
  });

  test('指定した音源（位置つき）で鳴らす。距離は 1.6〜22m。音源が無ければ何もしない', () => {
    const { ctx, started } = fakeContext();
    const sfx = new WebAudioSfx(ctx, fixed(0.5));
    sfx.playOn(null, SfxId.Tell);
    expect(started.length).toBe(0);
    sfx.playOn({ name: 'Voice', position: { x: -4, y: 1.15, z: 1 } }, SfxId.Tell, 0.55);
    expect(started.length).toBe(1);
    const p = started[0].panner!;
    expect(p.refDistance).toBe(1.6);
    expect(p.maxDistance).toBe(22);
    expect(p.positionX.value).toBe(-4);
    expect(started[0].gain).toBeCloseTo(0.40 * 0.55 * 0.4, 6);
  });
});

describe('検証用の測定（TryMeasure / TryMeasureMix）', () => {
  test('生成した波形の長さ・ピーク・明るさ・RMS を返す。波形が無い声は null', () => {
    const { ctx } = fakeContext();
    const sfx = new WebAudioSfx(ctx);
    const m = sfx.tryMeasure(SfxId.Impact)!;
    expect(m.seconds).toBeGreaterThan(0.1);
    expect(m.peak).toBeGreaterThan(0.8);
    expect(m.peak).toBeLessThanOrEqual(0.9 + 1e-6);
    expect(m.rms).toBeGreaterThan(0.01);
    expect(m.brightness).toBeGreaterThan(0);
    expect(sfx.tryMeasure(SfxId.HurtSmall)).toBeNull();
    // 風切り音は広帯域ノイズ: 打撃より明るい（ゼロ交差が多い）
    expect(sfx.tryMeasure(SfxId.Swing)!.brightness).toBeGreaterThan(m.brightness);
  });

  test('2 つの音の合成: 1.0 を超えない（音割れしない）重ね合わせ。音量 0 なら片方だけの値と一致', () => {
    const { ctx } = fakeContext();
    const sfx = new WebAudioSfx(ctx);
    const mix = sfx.tryMeasureMix(SfxId.Impact, 1, SfxId.Guard, 1)!;
    expect(mix.peak).toBeLessThan(1.0);
    expect(mix.rms).toBeGreaterThan(0);
    const solo = sfx.tryMeasureMix(SfxId.Impact, 1, SfxId.Guard, 0)!;
    const alone = sfx.tryMeasure(SfxId.Impact)!;
    expect(solo.peak).toBeCloseTo(alone.peak * 0.95 * 0.4, 5);
    expect(sfx.tryMeasureMix(SfxId.Impact, 1, SfxId.HurtSmall, 1)).toBeNull();
  });
});
