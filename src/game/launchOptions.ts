// LaunchOptions.cs（Unity: RyonaGame/Runtime）の移植。起動引数の読み取りを 1 か所にまとめる。
//
//   has('-flag')          … -flag が付いているか
//   value('-key')         … -key=value / -key value の値
//   tryFloat / tryInt     … 数値として読む（読めなければ undefined）
//
// Unity 版は Environment.GetCommandLineArgs() を読む。ブラウザには起動引数が無いので、
// URL のクエリ（?pintest&pinburstframes=200）を同じ形の引数（-pintest -pinburstframes=200）に読み替える。
// Electron などで本物の引数があるときは LaunchOptions.fromArgs(process.argv) で作る。

/** C# の float.TryParse(NumberStyles.Float, InvariantCulture) が受け付ける形（前後の空白・符号・小数点・指数）。 */
const FLOAT_PATTERN = /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*$/;
/** C# の int.TryParse(NumberStyles.Integer) が受け付ける形（前後の空白・符号・数字）。 */
const INT_PATTERN = /^\s*[+-]?\d+\s*$/;

/** 名前は大文字小文字を区別しない（Unity 版は StringComparer.OrdinalIgnoreCase）。先頭の '-' は付けても付けなくてもよい。 */
const key = (name: string) => (name.startsWith('-') ? name.slice(1) : name).toLowerCase();

/** 登録簿の 1 項目。意味と既定を書くだけで、読み取りの挙動は変えない。 */
export interface KnownLaunchFlag {
  /** 何を切り替えるか（1 行）。 */
  readonly summary: string;
  /** 値として読む型。値なしのスイッチは省略する。 */
  readonly value?: 'string' | 'float' | 'int';
  /** 値が付いていないときの既定。説明用で、コードは読まない。 */
  readonly defaultValue?: string;
}

/**
 * 知っている起動フラグの登録簿。キーは `key()` と同じ形（小文字・先頭の '-' なし）。
 * 末尾が `*` のキーは接頭辞（`hold*` は -holdmove などの仲間）。
 *
 * ここに無いフラグは構築時に警告する。追加したら、読む側（main.ts / gameMain.ts / gameSession.ts など）と
 * 既定値をこの項目にも書く。Unity 由来でこのビルドが読まないフラグ（-pintest など）は、効果が無いことを
 * 知らせるためにあえて登録しない。
 */
export const KnownLaunchFlags: Readonly<Record<string, KnownLaunchFlag>> = {
  animpose: { summary: 'VRM をアニメのポーズのまま表示する（スキン確認）' },
  attackinterval: { summary: '攻撃を押しっぱなしにしたときの間隔（秒）', value: 'float', defaultValue: '入力側の既定（0.05 以下は無視）' },
  cam: { summary: 'カメラの見え方の番号', value: 'int', defaultValue: '0（0〜3 に丸める）' },
  camlog: { summary: 'カメラのログを出す（計測用。タイトルは出さない）' },
  demo: { summary: '壁 1 場面のモーション確認モード（main.ts）' },
  downlaunch: { summary: 'ダウンの飛距離の倍率（撮り比べ用）', value: 'float', defaultValue: '1（0 以下は無視）' },
  encountertest: { summary: '遭遇のテスト（記録対象から外す）' },
  game: { summary: 'ゲーム本体（既定。撮影ツールが明示的に付ける）' },
  gamelog: { summary: 'ゲーム進行のログを出す' },
  grappletest: { summary: '組み付きのテスト（記録対象から外す）' },
  handoffkind: { summary: '手渡しの種類を固定する', value: 'string' },
  'hold*': { summary: 'holdmove / holdright / holdlight / holdattack / holdmash の押しっぱなし入力を強制する' },
  hudshot: { summary: 'HUD の撮影用（タイトルは出さない）' },
  jointlog: { summary: '関節の可動域ログを出す' },
  kind: { summary: 'サンドボックスの初期攻撃の種類（sandbox.ts が直接読む）', value: 'int' },
  lab: { summary: '実験用の表示（main.ts）' },
  leftpunch: { summary: '左パンチを押しっぱなしにする' },
  loop: { summary: '録画用に繰り返す（main.ts）' },
  maxwaves: { summary: '出す波の数（0 は無限）', value: 'int' },
  motiondebug: { summary: 'モーションのデバッグ表示とログ' },
  nosway: { summary: 'カメラの揺れを止める' },
  nowallpin: { summary: '壁拘束を使わない' },
  occlog: { summary: '遮蔽のログを出す（計測用。タイトルは出さない）' },
  paused: { summary: '一時停止した状態で始める' },
  pinballtest: { summary: 'ピンボール拘束のテスト' },
  sandbox: { summary: 'サンドボックス（ゲームロジックを止めてモーションだけ見る）' },
  screenspan: { summary: 'アリーナ間隔（画面幅の代わり）', value: 'float' },
  sfxaudition: { summary: '効果音の試聴（タイトルは出さない）' },
  sfxlog: { summary: '効果音のログを出す' },
  spike: { summary: 'demo と同じ（壁 1 場面のモーション確認）' },
  speed: { summary: 'ゲームの速さ', value: 'float', defaultValue: '1（0.05〜4 に丸める）' },
  state: { summary: 'サンドボックスの初期状態（sandbox.ts が直接読む）', value: 'string' },
  statlog: { summary: '体力・状態のログを出す' },
  title: { summary: '起動時にタイトルを出す' },
  titleshot: { summary: 'タイトル画面の撮影（このビルドでは未対応。警告して無視する）', value: 'string' },
  vrmlog: { summary: 'VRM の読み込みログを出す（タイトルは出さない）' },
  walladapter: { summary: 'WallDirector を差し替え実装にする' },
  wallhandgap: { summary: '壁拘束で手を置く隙間', value: 'float', defaultValue: '0.075（0.03〜0.15 に丸める）' },
  walllog: { summary: '壁拘束のログを出す' },
  wristlocktest: { summary: '手首拘束のテスト' },
  wristpullcounter: { summary: '手首を引く回数のテスト' },
  wristpulltest: { summary: '手首を引くテスト' },
};

/** 登録簿にあるか（名前の正規化は `has()` と同じ）。 */
export function isKnownLaunchFlag(name: string): boolean {
  const k = key(name);
  if (Object.hasOwn(KnownLaunchFlags, k)) return true;
  for (const known of Object.keys(KnownLaunchFlags)) if (known.endsWith('*') && k.startsWith(known.slice(0, -1))) return true;
  return false;
}

/** 誤字の候補を出すための編集距離（挿入・削除・置換・隣同士の入れ替え）。 */
function editDistance(a: string, b: string): number {
  const d: number[][] = [];
  for (let i = 0; i <= a.length; i++) d.push([i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** 未知の名前によく似た登録済みの名前（無ければ null）。 */
function nearestKnownFlag(name: string): string | null {
  const limit = name.length >= 4 ? 2 : 1;
  let best: string | null = null;
  let bestDistance = limit + 1;
  for (const known of Object.keys(KnownLaunchFlags)) {
    const candidate = known.endsWith('*') ? known.slice(0, -1) : known;
    const distance = editDistance(name, candidate);
    if (distance < bestDistance) { bestDistance = distance; best = candidate; }
  }
  return best;
}

export class LaunchOptions {
  private readonly values = new Map<string, string>();
  private readonly switches = new Set<string>();

  /** 生の引数。特殊な形式を自前で見たいときだけ使う。 */
  readonly args: readonly string[];

  constructor(args: readonly string[]) {
    this.args = args;
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a.length < 2 || a[0] !== '-') continue;

      const equals = a.indexOf('=');
      if (equals >= 0) {
        const name = key(a.slice(1, equals));
        this.switches.add(name);
        this.values.set(name, a.slice(equals + 1));
        continue;
      }

      const flag = key(a.slice(1));
      this.switches.add(flag);
      // `-key value` 形式。次のトークンが別のフラグでなければ値を拾う。
      const next = args[i + 1];
      if (next !== undefined && (next.length === 0 || next[0] !== '-')) this.values.set(flag, next);
    }
    this.warnUnknownFlags();
  }

  /**
   * 登録簿（KnownLaunchFlags）に無いフラグを 1 回だけ警告する。読み取りは今までどおり続ける
   * （挙動は変えず、?gaem のような誤字や、このビルドが読まない古い名前を見つけられるようにする）。
   */
  private warnUnknownFlags(): void {
    for (const name of this.switches) {
      if (isKnownLaunchFlag(name)) continue;
      const suggestion = nearestKnownFlag(name);
      console.warn(`[LaunchOptions] 未知の起動フラグ "-${name}" は効果がありません${suggestion ? `（"-${suggestion}" の誤字？）` : ''}`);
    }
  }

  static fromArgs(args: readonly string[]): LaunchOptions {
    return new LaunchOptions(args);
  }

  /** URL のクエリから作る。`?a&b=1` → `-a -b=1`。値の無い `?a=` は空文字の値として持つ。 */
  static fromQuery(search: string): LaunchOptions {
    const params = new URLSearchParams(search);
    const args: string[] = [];
    const raw = search.startsWith('?') ? search.slice(1) : search;
    // URLSearchParams は `?a` と `?a=` を区別しないので、元の文字列で `=` の有無を見る。
    // キーの復号も URLSearchParams に任せる（decodeURIComponent は不正な % で URIError を投げる）。
    const hasEquals = new Set<string>();
    for (const pair of raw.split('&')) {
      const equals = pair.indexOf('=');
      if (equals < 0) continue;
      hasEquals.add(new URLSearchParams(pair.slice(0, equals)).keys().next().value ?? '');
    }
    for (const [name, value] of params) {
      if (!name) continue;
      args.push(hasEquals.has(name) ? `-${name}=${value}` : `-${name}`);
    }
    return new LaunchOptions(args);
  }

  /** -flag（値なし）が付いているか。-key=value の形でも true。 */
  has(flag: string): boolean {
    return this.switches.has(key(flag));
  }

  /** 指定した接頭辞で始まる引数があるか（例: hasPrefix('-hold') は -holdright でも true）。 */
  hasPrefix(prefix: string): boolean {
    const p = key(prefix);
    for (const name of this.switches) if (name.startsWith(p)) return true;
    return false;
  }

  /** -key=value または -key value の値。無ければ null。 */
  value(name: string): string | null {
    return this.values.get(key(name)) ?? null;
  }

  /** 値を数値（float）として読む。付いていない・読めないときは undefined。 */
  tryFloat(name: string): number | undefined {
    const text = this.value(name);
    if (text == null || !FLOAT_PATTERN.test(text)) return undefined;
    return Number.parseFloat(text);
  }

  /** 値を整数（int32）として読む。付いていない・読めない・範囲外のときは undefined。 */
  tryInt(name: string): number | undefined {
    const text = this.value(name);
    if (text == null || !INT_PATTERN.test(text)) return undefined;
    const n = Number.parseInt(text, 10);
    return n >= -2147483648 && n <= 2147483647 ? n : undefined;
  }

  private static _current: LaunchOptions | null = null;

  /**
   * いまの起動オプション（最初に触られたとき 1 回だけ作る）。
   * ブラウザでは location.search、それ以外（テスト・Node）では空。
   */
  static get current(): LaunchOptions {
    if (!LaunchOptions._current) {
      const search = typeof location !== 'undefined' ? location.search : '';
      LaunchOptions._current = LaunchOptions.fromQuery(search);
    }
    return LaunchOptions._current;
  }
}
