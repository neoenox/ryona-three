// Feel/ProceduralSfx.cs の波形合成（各 Build* と Finish / FadeEdges / Normalize）。
// 音声アセットなしで打撃音を合成する。出力は 44.1kHz の Float32Array（Web Audio の AudioBuffer に渡せる）。
import { Mathf } from '../../unity/math';
import { SfxId, SampleRate, ClipPeak } from './proceduralSfx';

/** 長さ（秒）→ サンプル数。 */
export function newBuffer(seconds: number): Float32Array {
  return new Float32Array(Math.max(1, Math.ceil(seconds * SampleRate)));
}

/** 前後のクリックを消す（C# の FadeEdges）。 */
export function fadeEdges(data: Float32Array, fadeSeconds: number): void {
  const n = Math.min(Math.max(1, Math.ceil(fadeSeconds * SampleRate)), Math.floor(data.length / 2));
  for (let i = 0; i < n; i++) {
    const k = i / n;
    data[i] *= k;
    data[data.length - 1 - i] *= k;
  }
}

/** ピークを揃える（C# の Normalize）。 */
export function normalize(data: Float32Array, peak = ClipPeak): void {
  let max = 0;
  for (let i = 0; i < data.length; i++) max = Math.max(max, Math.abs(data[i]));
  if (max < 1e-5) return;
  let scale = peak / max;
  if (scale > 8) scale = 8;
  for (let i = 0; i < data.length; i++) data[i] *= scale;
}

/** C# の Finish（FadeEdges → Normalize）。 */
export function finish(data: Float32Array, fadeSeconds: number): Float32Array {
  fadeEdges(data, fadeSeconds);
  normalize(data);
  return data;
}

/** 風切り音（ 노이즈 + 1 次ローパス、カットオフ 4200→700Hz）。 */
export function buildSwing(): Float32Array {
  const data = newBuffer(0.14);
  let low = 0;
  let seed = 1001;
  for (let i = 0; i < data.length; i++) {
    const t = i / data.length;
    const cutoff = Mathf.lerp(4200, 700, t);
    const a = 1 - Math.exp((-2 * Math.PI * cutoff) / SampleRate);
    const n = nextNoise(seed); seed = nextSeed(seed);
    low += a * (n - low);
    const band = n - low * 0.75;
    data[i] = band * Math.sin(t * Math.PI);
  }
  return finish(data, 0.004);
}

/** 打撃音（120→72Hz のサイン + 短いノイズバースト、急峻な減衰）。 */
export function buildImpact(): Float32Array {
  const data = newBuffer(0.16);
  let phase = 0, seed = 2002;
  for (let i = 0; i < data.length; i++) {
    const seconds = i / SampleRate;
    const freq = Mathf.lerp(120, 72, Mathf.clamp01(seconds / 0.05));
    phase += (2 * Math.PI * freq) / SampleRate;
    const n = nextNoise(seed); seed = nextSeed(seed);
    const env = Math.exp(-seconds * 30);
    data[i] = (Math.sin(phase) * 0.9 + n * Math.exp(-seconds * 90) * 0.7) * env;
  }
  return finish(data, 0.003);
}

/** 壁に叩きつける音（62Hz + 41Hz サブ + パネル + クラック）。 */
export function buildWallSlam(): Float32Array {
  const data = newBuffer(0.44);
  let seed = 2014;
  for (let i = 0; i < data.length; i++) {
    const t = i / SampleRate;
    const thud = Math.sin(2 * Math.PI * (62 * t - 70 * t * t)) * Math.exp(-16 * t);
    const sub = Math.sin(2 * Math.PI * 41 * t) * Math.exp(-9 * t) * 0.55;
    const panel = (0.26 * Math.sin(2 * Math.PI * 118 * t) + 0.14 * Math.sin(2 * Math.PI * 197 * t)) * Math.exp(-13 * t);
    const n = nextNoise(seed); seed = nextSeed(seed);
    data[i] = thud + sub + panel + 0.75 * n * Math.exp(-90 * t);
  }
  return finish(data, 0.002);
}

/** 素手のガード音（1.1kHz ローパス + 150Hz）。 */
export function buildGuard(): Float32Array {
  const data = newBuffer(0.11);
  let low = 0, seed = 3003;
  const filter = 1 - Math.exp((-2 * Math.PI * 1100) / SampleRate);
  for (let i = 0; i < data.length; i++) {
    const seconds = i / SampleRate;
    const n = nextNoise(seed); seed = nextSeed(seed);
    low += filter * (n - low);
    const body = Math.sin(2 * Math.PI * 150 * seconds);
    data[i] = (low * 0.65 + body * 0.35) * Math.exp(-seconds * 38);
  }
  return finish(data, 0.002);
}

/** 怯み音（650Hz ローパス、少し長め）。 */
export function buildStagger(): Float32Array {
  const data = newBuffer(0.22);
  let low = 0, seed = 4004;
  const a = 1 - Math.exp((-2 * Math.PI * 650) / SampleRate);
  for (let i = 0; i < data.length; i++) {
    const seconds = i / SampleRate;
    const n = nextNoise(seed); seed = nextSeed(seed);
    low += a * (n - low);
    const env = Mathf.clamp01(seconds / 0.012) * Math.exp(-seconds * 13);
    data[i] = low * env;
  }
  return finish(data, 0.004);
}

/** 崩し音（90→48Hz + ノイズ、一番長く低い）。 */
export function buildBreak(): Float32Array {
  const data = newBuffer(0.25);
  let phase = 0, seed = 5005;
  for (let i = 0; i < data.length; i++) {
    const seconds = i / SampleRate;
    const freq = Mathf.lerp(90, 48, Mathf.clamp01(seconds / 0.12));
    phase += (2 * Math.PI * freq) / SampleRate;
    const n = nextNoise(seed); seed = nextSeed(seed);
    const env = Mathf.clamp01(seconds / 0.004) * Math.exp(-seconds * 11);
    data[i] = (Math.sin(phase) + n * 0.5) * env;
  }
  return finish(data, 0.003);
}

/** 鉄パイプ（非整数倍音 486/1147/1723/2419/3187Hz + カキン + 胴鳴り）。 */
export function buildPipe(): Float32Array {
  const data = newBuffer(0.42);
  const freq = [486, 1147, 1723, 2419, 3187];
  const gains = [0.55, 0.55, 0.45, 0.33, 0.22];
  const decays = [8, 9, 11, 13, 16];
  let lowPhase = 0, prevNoise = 0, seed = 7007;
  for (let i = 0; i < data.length; i++) {
    const seconds = i / SampleRate;
    let metal = 0;
    for (let p = 0; p < freq.length; p++) {
      metal += Math.sin(2 * Math.PI * freq[p] * seconds) * gains[p] * Math.exp(-seconds * decays[p]);
    }
    const n = nextNoise(seed); seed = nextSeed(seed);
    const tick = (n - prevNoise) * Math.exp(-seconds * 150) * 0.5;
    prevNoise = n;
    const freqLow = Mathf.lerp(105, 78, Mathf.clamp01(seconds / 0.06));
    lowPhase += (2 * Math.PI * freqLow) / SampleRate;
    const body = Math.sin(lowPhase) * Math.exp(-seconds * 30) * 0.55;
    data[i] = metal * 0.9 + tick + body;
  }
  return finish(data, 0.004);
}

/** 足音（靴底、60ms、胴鳴りなし）。 */
export function buildStep(): Float32Array {
  const data = newBuffer(0.07);
  let low = 0, seed = 8008;
  for (let i = 0; i < data.length; i++) {
    const seconds = i / SampleRate;
    const n = nextNoise(seed); seed = nextSeed(seed);
    low += 0.35 * (n - low);
    const env = Mathf.clamp01(seconds / 0.002) * Math.exp(-seconds * 60);
    const thump = Math.sin(2 * Math.PI * 105 * seconds) * 0.35;
    data[i] = (n * 0.55 + low * 0.6 + thump) * env;
  }
  return finish(data, 0.003);
}

/** 倒れる音（88→42Hz + こもったノイズ、0.45 秒）。 */
export function buildBodyDrop(): Float32Array {
  const data = newBuffer(0.45);
  let low = 0, phase = 0, seed = 9009;
  for (let i = 0; i < data.length; i++) {
    const seconds = i / SampleRate;
    const n = nextNoise(seed); seed = nextSeed(seed);
    low += 0.045 * (n - low);
    const freq = Mathf.lerp(88, 42, Mathf.clamp01(seconds / 0.10));
    phase += (2 * Math.PI * freq) / SampleRate;
    const env = Mathf.clamp01(seconds / 0.006) * Math.exp(-seconds * 8);
    data[i] = (Math.sin(phase) * 0.8 + low * 1.6) * env;
  }
  return finish(data, 0.004);
}

/** 予備動作の合図（帯域を上へ掃引 + 踏み込み）。 */
export function buildTell(seconds: number, fromCutoff: number, toCutoff: number,
  thumpHz: number, thumpGain: number, seedValue: number): Float32Array {
  const data = newBuffer(seconds);
  let low = 0, band = 0, phase = 0, seed = seedValue;
  for (let i = 0; i < data.length; i++) {
    const t = i / data.length;
    const time = i / SampleRate;
    const cutoff = Mathf.lerp(fromCutoff, toCutoff, t * t);
    const aHigh = 1 - Math.exp((-2 * Math.PI * cutoff) / SampleRate);
    const aLow = 1 - Math.exp((-2 * Math.PI * (cutoff * 0.35)) / SampleRate);
    const n = nextNoise(seed); seed = nextSeed(seed);
    low += aHigh * (n - low);
    band += aLow * (low - band);
    const hiss = (low - band) * Math.sin(Math.pow(t, 1.7) * Math.PI);
    phase += (2 * Math.PI * thumpHz) / SampleRate;
    data[i] = hiss + Math.sin(phase) * Math.exp(-time * 20) * thumpGain;
  }
  return finish(data, 0.006);
}

/** クリア音（ドミソを少しずつ重ねる 3 音）。 */
export function buildClear(): Float32Array {
  const data = newBuffer(0.95);
  const notes = [523.25, 659.25, 783.99];
  const noteSeconds = 0.95 / 3;
  let phase = 0;
  for (let i = 0; i < data.length; i++) {
    const time = i / SampleRate;
    const index = Mathf.clamp(Math.floor(time / noteSeconds), 0, notes.length - 1);
    const local = time - index * noteSeconds;
    phase += (2 * Math.PI * notes[index]) / SampleRate;
    const env = Mathf.clamp01(local * 300) * Math.exp(-local * 3.2);
    const tone = Math.sin(phase) * 0.62 + Math.sin(phase * 2) * 0.20;
    data[i] = tone * env * (index === notes.length - 1 ? 1 : 0.72);
  }
  return finish(data, 0.02);
}

/** C# の BuildClips 相当: 15 種の波形をすべて作る（声は録音素材なのでここでは無音）。 */
export function buildAllWaveforms(): Map<SfxId, Float32Array> {
  const clips = new Map<SfxId, Float32Array>();
  clips.set(SfxId.Swing, buildSwing());
  clips.set(SfxId.Impact, buildImpact());
  clips.set(SfxId.WallSlam, buildWallSlam());
  clips.set(SfxId.Guard, buildGuard());
  clips.set(SfxId.Stagger, buildStagger());
  clips.set(SfxId.Break, buildBreak());
  clips.set(SfxId.Pipe, buildPipe());
  clips.set(SfxId.Step, buildStep());
  clips.set(SfxId.BodyDrop, buildBodyDrop());
  clips.set(SfxId.Tell, buildTell(0.34, 900, 3400, 72, 0.30, 11011));
  clips.set(SfxId.TellHeavy, buildTell(0.52, 420, 1800, 48, 0.55, 12012));
  clips.set(SfxId.Clear, buildClear());
  // Hurt* は録音素材（hurt_small / large / belly）なので波形合成しない
  return clips;
}

/** 決定論的なノイズ（C# の System.Random(seed).NextDouble()*2-1 相当）。 */
function nextNoise(seed: number): number {
  return (((Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967295) * 2 - 1;
}
function nextSeed(seed: number): number { return (Math.imul(seed, 1664525) + 1013904223) >>> 0; }
