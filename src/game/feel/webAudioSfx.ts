// Feel/ProceduralSfx.cs の再生側の移植。AudioClip / AudioSource の代わりに Web Audio API（AudioContext）を使う。
// 波形そのものは sfxWaveforms.ts（合成）と proceduralSfx.ts（音量・ピッチ揺らぎの表）。ここは「声のプール・音量の掛け方・3D 音源・検証用の測定」。
// AudioContext は注入する（テストは最小の偽物、ブラウザは new AudioContext()）。
import { Signal } from '../signal';
import { SampleRate, SfxId, SpatialVoices, Voices, gain, pitchJitter } from './proceduralSfx';
import { buildAllWaveforms } from './sfxWaveforms';

/** 使う Web Audio の部分だけの口（AudioContext がこの形を満たす）。 */
export interface SfxAudioBuffer { readonly length: number; readonly duration: number; getChannelData(channel: number): Float32Array }
export interface SfxParam { value: number }
/**
 * 接続先（Web Audio のノード）。ここでは中身を使わないが、`unknown` を返す口は
 * 「何でも返し得る」型として検査に引っかかるので、名前のある型にしておく。
 */
export interface SfxNode { /** 目印（テストの偽物が名前を持つ）。 */ readonly name?: string; connect(destination: SfxNode): SfxNode }
export interface SfxSource extends SfxNode { buffer: SfxAudioBuffer | null; playbackRate: SfxParam; start(when?: number): void }
export interface SfxGain extends SfxNode { gain: SfxParam }
export interface SfxPanner extends SfxNode {
  panningModel: string; distanceModel: string; refDistance: number; maxDistance: number; rolloffFactor: number;
  positionX: SfxParam; positionY: SfxParam; positionZ: SfxParam;
}
/** AudioListener（3D 再生の基準位置）。AudioParam を持つ新しい API と旧 setPosition の両方に対応する。 */
export interface SfxAudioListener {
  positionX?: SfxParam; positionY?: SfxParam; positionZ?: SfxParam;
  setPosition?(x: number, y: number, z: number): void;
}
export interface SfxAudioContext {
  /** AudioContext.state。suspended / interrupted は再生前に resume が要る（テストの偽物では省略可）。 */
  readonly state?: string;
  readonly resume?: () => Promise<void>;
  /** 3D 再生の基準位置。省略可（テストの偽物では不要）。 */
  readonly listener?: SfxAudioListener;
  /** 声（wav）のデコード。テストの偽物では省略可。 */
  decodeAudioData?(data: ArrayBuffer): Promise<AudioBuffer>;
  readonly sampleRate: number;
  readonly destination: SfxNode;
  createBuffer(channels: number, length: number, sampleRate: number): SfxAudioBuffer;
  createBufferSource(): SfxSource;
  createGain(): SfxGain;
  createPanner(): SfxPanner;
}

/** 位置を持たせた音源（AudioSource の spatialBlend = 1）。使い回す。 */
export interface SpatialVoice { readonly name: string; position: { x: number; y: number; z: number } }

/** 検証用の測定結果（TryMeasure）。 */
export interface SfxMeasure { seconds: number; peak: number; brightness: number; rms: number }

const hurtIds = new Set([SfxId.HurtSmall, SfxId.HurtLarge, SfxId.HurtBelly]);

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);

export class WebAudioSfx {
  /** マスタ音量。最終的な音量は「音ごとの基準音量 × volume × MasterVolume」。 */
  masterVolume = 0.4;
  /** 鳴らした音をログに出す（-sfxlog）。二重再生や音量の確認用。 */
  logPlays = false;
  log: ((message: string) => void) | null = null;

  /** 被弾の声を鳴らした瞬間（声の種類・素材・高さ）。表情が口の形と開きを声に合わせるのに使う。 */
  readonly hurtVoicePlayed = new Signal<{ id: SfxId; clip: SfxAudioBuffer; pitch: number }>();

  private readonly clips = new Map<SfxId, SfxAudioBuffer>();
  private readonly pool: number[] = new Array(Voices).fill(0);
  private nextVoice = 0;
  private spatial: SpatialVoice[] | null = null;
  private nextSpatial = 0;
  private readonly spatialPanners: SfxPanner[] = [];
  /** 直近に鳴らした声の番号（テストと診断用）。 */
  readonly playCounts = new Map<SfxId, number>();
  /** AudioContext.resume を実際に呼んだ回数（診断用）。 */
  resumeCount = 0;
  /** 進行中の resume。再生とキー入力から同時に呼ばれても 1 回にまとめる。 */
  private resuming: Promise<void> | null = null;

  constructor(readonly ctx: SfxAudioContext, private readonly random: () => number = Math.random) {
    this.buildClips();
  }

  private buildClips(): void {
    for (const [id, data] of buildAllWaveforms()) {
      const buf = this.ctx.createBuffer(1, data.length, SampleRate);
      buf.getChannelData(0).set(data);
      this.clips.set(id, buf);
    }
  }

  /** 被弾の声は録音素材（decodeAudioData した結果）を渡す。無ければ鳴らさない。 */
  loadVoice(id: SfxId, clip: SfxAudioBuffer): void {
    this.clips.set(id, clip);
    this.log?.(`[Sfx] voice ${SfxId[id]} (${clip.duration.toFixed(2)}s)`);
  }

  hasClip(id: SfxId): boolean { return this.clips.has(id); }

  /**
   * suspended / interrupted の AudioContext を再開する。再生側からも呼ぶので、
   * 同時に来た resume は同じ Promise にまとめ、失敗してもログに残す（黙って消えないように）。
   */
  resume(): Promise<void> {
    const state = this.ctx.state;
    if (state !== 'suspended' && state !== 'interrupted') return Promise.resolve();
    if (!this.ctx.resume) return Promise.resolve();
    if (this.resuming) return this.resuming;
    this.resumeCount++;
    let invoked: Promise<void>;
    try {
      invoked = this.ctx.resume();
    } catch (err) {
      this.log?.(`[Sfx] resume failed: ${String(err)}`);
      return Promise.resolve();
    }
    const p = invoked
      .catch(err => { this.log?.(`[Sfx] resume failed: ${String(err)}`); })
      .finally(() => { if (this.resuming === p) this.resuming = null; });
    this.resuming = p;
    return p;
  }
  /** AudioListener を彼女の位置（Unity 空間）へ合わせる。原点のままだと後半のアリーナで距離減衰して消える。 */
  setListener(position: { x: number; y: number; z: number }): void {
    const listener = this.ctx.listener;
    if (!listener) return;
    if (listener.positionX && listener.positionY && listener.positionZ) {
      listener.positionX.value = position.x;
      listener.positionY.value = position.y;
      listener.positionZ.value = position.z;
    } else {
      listener.setPosition?.(position.x, position.y, position.z);
    }
  }

  private jitteredPitch(id: SfxId, pitch = 1): number {
    const j = pitchJitter(id);
    return j > 0 ? pitch * (1 + (this.random() * 2 - 1) * j) : pitch;
  }

  private finalGain(id: SfxId, volume: number): number { return clamp01(volume) * gain(id) * clamp01(this.masterVolume); }

  /** 効果音を鳴らす。volume は 0..1 の倍率。pitch は 1 が原音。 */
  play(id: SfxId, volume = 1, pitch = 1): void {
    const clip = this.clips.get(id);
    if (!clip) return;

    const p = clamp(this.jitteredPitch(id, pitch), 0.5, 1.6);
    const g = this.finalGain(id, volume);
    if (this.logPlays) this.log?.(`[Sfx] play ${SfxId[id]} vol=${g.toFixed(2)} pitch=${p.toFixed(2)}`);

    // 声を順に使う（AudioSource.pitch は音源ごとの値なので、1 本だと「今鳴っている音の高さ」まで変わる）。
    const voice = this.nextVoice;
    this.nextVoice = (this.nextVoice + 1) % Voices;
    this.pool[voice]++;
    this.startOneShot(clip, g, p, null);
    this.playCounts.set(id, (this.playCounts.get(id) ?? 0) + 1);

    if (hurtIds.has(id)) this.hurtVoicePlayed.emit({ id, clip, pitch: p });
  }

  /** 指定した位置から鳴らす（足元で倒れる音など、場所が分かった方が良い音）。位置を持たせた音源を使い回す。 */
  playAt(position: { x: number; y: number; z: number }, id: SfxId, volume = 1): void {
    const clip = this.clips.get(id);
    if (!clip) return;

    if (!this.spatial) this.createSpatialVoices();
    const p = clamp(this.jitteredPitch(id), 0.5, 1.6);
    const g = this.finalGain(id, volume);

    const i = this.nextSpatial;
    this.nextSpatial = (this.nextSpatial + 1) % SpatialVoices;
    const voice = this.spatial![i];
    voice.position.x = position.x; voice.position.y = position.y; voice.position.z = position.z;
    this.startOneShot(clip, g, p, i);
    if (this.logPlays) this.log?.(`[Sfx] play ${SfxId[id]} vol=${g.toFixed(2)} at=(${position.x.toFixed(2)}, ${position.y.toFixed(2)}, ${position.z.toFixed(2)})`);
    this.playCounts.set(id, (this.playCounts.get(id) ?? 0) + 1);
  }

  /** 指定した音源で鳴らす。位置を持たせた音源に渡すと、どの方向から鳴ったかが分かる。 */
  playOn(source: SpatialVoice | null, id: SfxId, volume = 1): void {
    if (!source) return;
    const clip = this.clips.get(id);
    if (!clip) return;
    const p = clamp(this.jitteredPitch(id), 0.5, 1.6);
    const g = this.finalGain(id, volume);
    if (this.logPlays) this.log?.(`[Sfx] play ${SfxId[id]} vol=${g.toFixed(2)} pitch=${p.toFixed(2)} 3D=${source.name}`);
    const panner = this.ctx.createPanner();
    this.configurePanner(panner, 1.6, 22);
    panner.positionX.value = source.position.x;
    panner.positionY.value = source.position.y;
    panner.positionZ.value = source.position.z;
    this.startOneShot(clip, g, p, null, panner);
    this.playCounts.set(id, (this.playCounts.get(id) ?? 0) + 1);
  }

  private createSpatialVoices(): void {
    this.spatial = [];
    for (let i = 0; i < SpatialVoices; i++) {
      this.spatial.push({ name: `Spatial Voice ${i + 1}`, position: { x: 0, y: 0, z: 0 } });
      const panner = this.ctx.createPanner();
      // 3D。音程が動かないようにする（ドップラー無し）。距離は線形に減衰。
      this.configurePanner(panner, 2, 24);
      this.spatialPanners.push(panner);
    }
  }

  private configurePanner(panner: SfxPanner, minDistance: number, maxDistance: number): void {
    panner.panningModel = 'equalpower';
    panner.distanceModel = 'linear';
    panner.refDistance = minDistance;
    panner.maxDistance = maxDistance;
    panner.rolloffFactor = 1;
  }

  /** PlayOneShot 相当: 重ねて鳴らせる 1 回きりの再生。 */
  private startOneShot(clip: SfxAudioBuffer, g: number, pitch: number, spatialIndex: number | null, panner: SfxPanner | null = null): void {
    const src = this.ctx.createBufferSource();
    src.buffer = clip;
    src.playbackRate.value = pitch;
    const gn = this.ctx.createGain();
    gn.gain.value = g;
    src.connect(gn);
    let out: SfxNode = gn;
    const p = panner ?? (spatialIndex !== null ? this.spatialPanners[spatialIndex] : null);
    if (p) {
      if (spatialIndex !== null && this.spatial) {
        const pos = this.spatial[spatialIndex].position;
        p.positionX.value = pos.x; p.positionY.value = pos.y; p.positionZ.value = pos.z;
      }
      gn.connect(p);
      out = p;
    }
    out.connect(this.ctx.destination);
    // 止まっている context に鳴らすと、再開されるまで音が出ない（消えたように聞こえる）。
    // resume を待ってから start する。失敗しても一度は start を試み、ログに残す。
    const start = () => {
      try { src.start(); } catch (err) { this.log?.(`[Sfx] start failed: ${String(err)}`); }
    };
    const state = this.ctx.state;
    if (state === 'suspended' || state === 'interrupted') void this.resume().then(start); else start();
  }

  // ------------------------------------------------------------------ 検証用の測定（TryMeasure / TryMeasureMix）
  /** 生成した波形の長さ・ピーク・明るさ（ゼロ交差率）・実効値（RMS）。無音や、狙った音色になっているかを数値で確かめる。 */
  tryMeasure(id: SfxId): SfxMeasure | null {
    const clip = this.clips.get(id);
    if (!clip) return null;
    const data = clip.getChannelData(0);
    const n = Math.max(1, clip.length);
    let peak = 0, crossings = 0, sumSq = 0;
    for (let i = 0; i < n; i++) {
      const v = data[i] ?? 0;
      peak = Math.max(peak, Math.abs(v));
      sumSq += v * v;
      if (i > 0 && ((data[i - 1] ?? 0) <= 0) !== (v <= 0)) crossings++;
    }
    return { seconds: clip.duration, peak, brightness: n > 1 ? crossings / (n - 1) : 0, rms: Math.sqrt(sumSq / n) };
  }

  /** 2 つの音を同時に鳴らしたときの合成ピークと合成 RMS。別々の音源から鳴るので出力では足し算になる。1.0 を超えると音割れする。 */
  tryMeasureMix(a: SfxId, volA: number, b: SfxId, volB: number): { peak: number; rms: number } | null {
    const ca = this.clips.get(a), cb = this.clips.get(b);
    if (!ca || !cb) return null;
    const da = ca.getChannelData(0), db = cb.getChannelData(0);
    const ga = gain(a) * clamp01(volA) * clamp01(this.masterVolume);
    const gb = gain(b) * clamp01(volB) * clamp01(this.masterVolume);
    const n = Math.max(Math.max(1, ca.length), Math.max(1, cb.length));
    let peak = 0, sumSq = 0;
    for (let i = 0; i < n; i++) {
      let v = 0;
      if (i < ca.length) v += da[i] * ga;
      if (i < cb.length) v += db[i] * gb;
      peak = Math.max(peak, Math.abs(v));
      sumSq += v * v;
    }
    return { peak, rms: Math.sqrt(sumSq / n) };
  }
}

/** ブラウザの AudioContext から作る（ユーザー操作のあとに呼ぶ。autoplay ポリシーで suspended のままなら resume が要る）。 */
export function createBrowserSfx(): WebAudioSfx | null {
  const Ctor = (globalThis as { AudioContext?: new () => SfxAudioContext }).AudioContext;
  if (!Ctor) return null;
  return new WebAudioSfx(new Ctor());
}
