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
    const hasEquals = new Set(raw.split('&').filter(p => p.includes('=')).map(p => decodeURIComponent(p.split('=')[0])));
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
