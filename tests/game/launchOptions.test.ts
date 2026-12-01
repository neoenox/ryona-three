// LaunchOptions の移植のテスト（Unity 側には単体テストが無いので、LaunchOptions.cs の仕様から書いた）。
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { KnownLaunchFlags, LaunchOptions, isKnownLaunchFlag } from '../../src/game/launchOptions';

describe('LaunchOptions: 引数の形', () => {
  // このテストの引数は Unity の撮影用で、このビルドの登録簿には無い（警告されるのが正しい）。
  // ここで見たいのは解析の結果だけなので、構築時の警告は黙らせる。警告そのものは下の describe で確かめる。
  beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); });

  // 実際の撮影で使う形（AGENTS.md）
  const opts = (() => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      return LaunchOptions.fromArgs([
        'Ryona.exe', '-grappletest', '-pinburst=C:\\shots\\pin.png', '-pinburstframes=200',
        '-pinburstinterval', '0.05', '-holdright', '-projectPath', 'C:\\proj',
      ]);
    } finally {
      warn.mockRestore();
    }
  })();

  test('-flag が付いているか', () => {
    expect(opts.has('-grappletest')).toBe(true);
    expect(opts.has('grappletest'), '先頭の - は省いてよい').toBe(true);
    expect(opts.has('-pintest')).toBe(false);
    expect(opts.has('-pinburst'), '-key=value の形でも付いている扱い').toBe(true);
  });

  test('-key=value と -key value の値', () => {
    expect(opts.value('-pinburst')).toBe('C:\\shots\\pin.png');
    expect(opts.value('-pinburstinterval')).toBe('0.05');
    expect(opts.value('-projectPath')).toBe('C:\\proj');
    expect(opts.value('-grappletest'), '次が別のフラグなら値は無い').toBeNull();
    expect(opts.value('-missing')).toBeNull();
  });

  test('数値として読む', () => {
    expect(opts.tryInt('-pinburstframes')).toBe(200);
    expect(opts.tryFloat('-pinburstinterval')).toBe(0.05);
    expect(opts.tryFloat('-pinburstframes')).toBe(200);
    expect(opts.tryInt('-pinburstinterval'), '小数は整数として読めない').toBeUndefined();
    expect(opts.tryFloat('-pinburst'), '数値でない値は読めない').toBeUndefined();
    expect(opts.tryFloat('-missing')).toBeUndefined();
  });

  test('接頭辞で探す', () => {
    expect(opts.hasPrefix('-hold')).toBe(true);
    expect(opts.hasPrefix('-pinburst')).toBe(true);
    expect(opts.hasPrefix('-nothing')).toBe(false);
  });

  test('名前は大文字小文字を区別しない', () => {
    expect(opts.has('-GrappleTest')).toBe(true);
    expect(opts.value('-projectpath')).toBe('C:\\proj');
  });

  test('- だけ・空の引数は無視する', () => {
    const o = LaunchOptions.fromArgs(['-', '', 'plain', '-a']);
    expect(o.has('-a')).toBe(true);
    expect(o.has('-')).toBe(false);
  });

  test('C# の TryParse と同じく、数値の前後の空白・符号・指数を受け付け、それ以外は読まない', () => {
    const o = LaunchOptions.fromArgs(['-a= 1.5 ', '-b=-2e-1', '-c=1.2.3', '-d=0x10', '-e=+7', '-f=99999999999', '-g=']);
    expect(o.tryFloat('a')).toBe(1.5);
    expect(o.tryFloat('b')).toBe(-0.2);
    expect(o.tryFloat('c')).toBeUndefined();
    expect(o.tryInt('d')).toBeUndefined();
    expect(o.tryInt('e')).toBe(7);
    expect(o.tryInt('f'), 'int32 の範囲外').toBeUndefined();
    expect(o.value('g')).toBe('');
    expect(o.tryFloat('g')).toBeUndefined();
  });
});

describe('LaunchOptions: URL のクエリ', () => {
  // ここでも Unity の名前（?pintest など）を解析の題材にするので、構築時の警告は黙らせる。
  beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); });

  test('?flag&key=value を -flag -key=value として読む', () => {
    const o = LaunchOptions.fromQuery('?pintest&pinburstframes=200&wallhandgap=0.09&nowallpin');
    expect(o.has('-pintest')).toBe(true);
    expect(o.has('-nowallpin')).toBe(true);
    expect(o.tryInt('-pinburstframes')).toBe(200);
    expect(o.tryFloat('-wallhandgap')).toBe(0.09);
    expect(o.value('-pintest'), '値なしのフラグは、次の項目を値として拾わない').toBeNull();
  });

  test('エンコードされた値を戻す', () => {
    const o = LaunchOptions.fromQuery('?pinburst=C%3A%5Cshots%5Cpin.png&name=a%20b');
    expect(o.value('pinburst')).toBe('C:\\shots\\pin.png');
    expect(o.value('name')).toBe('a b');
  });

  test('クエリが空なら何も付いていない', () => {
    const o = LaunchOptions.fromQuery('');
    expect(o.has('-pintest')).toBe(false);
    expect(LaunchOptions.current.has('-pintest'), 'Node（テスト）では current は空').toBe(false);
  });

  test('壊れた % を含むクエリでも例外を投げない（decodeURIComponent の URIError 対策）', () => {
    expect(() => LaunchOptions.fromQuery('?%=1')).not.toThrow();
    expect(() => LaunchOptions.fromQuery('?a%zz=1')).not.toThrow();
    const o = LaunchOptions.fromQuery('?game&%=1');
    expect(o.has('game')).toBe(true);
    expect(o.value('game'), '壊れたキーは game の値を奪わない').toBeNull();
  });

  test('?walladapter は WallDirector 差し替えのフラグとして読める', () => {
    expect(LaunchOptions.fromQuery('?walladapter').has('walladapter')).toBe(true);
    expect(LaunchOptions.fromQuery('?animpose&walladapter').has('walladapter')).toBe(true);
    expect(LaunchOptions.fromQuery('?animpose').has('walladapter')).toBe(false);
  });
});

describe('LaunchOptions: フラグの登録簿', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  test('登録済みのフラグは警告しない', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    new LaunchOptions(['-game', '-walladapter', '-wallhandgap=0.09', '-cam=2', '-holdmove', '-holdlight', '-title']);
    expect(warn).not.toHaveBeenCalled();
  });

  test('未知のフラグは構築時に警告し、近い既知の名前を出す（?gaem は ?game の誤字）', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    LaunchOptions.fromQuery('?gaem');
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0][0]);
    expect(message).toContain('-gaem');
    expect(message, '誤字の候補として -game を出す').toContain('-game');
  });

  test('このビルドが読まない Unity 由来のフラグも警告する', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    new LaunchOptions(['-pintest', '-pinburstinterval', '0.05', '-projectPath', 'C:\\proj']);
    const messages = warn.mock.calls.map(c => String(c[0]));
    expect(messages, '値（0.05 / C:\\proj）はフラグではないので数えない').toHaveLength(3);
    expect(messages[0]).toContain('"-pintest"');
    expect(messages[1]).toContain('"-pinburstinterval"');
    expect(messages[2]).toContain('"-projectpath"');
  });

  test('同じフラグを 2 回書いても警告は 1 回', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    new LaunchOptions(['-gaem', '-gaem=1']);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  test('接頭辞の登録（hold*）と名前の正規化は has() と同じ', () => {
    expect(isKnownLaunchFlag('holdmove')).toBe(true);
    expect(isKnownLaunchFlag('-HOLDMASH')).toBe(true);
    expect(isKnownLaunchFlag('hold')).toBe(true);
    expect(isKnownLaunchFlag('-WallAdapter')).toBe(true);
    expect(isKnownLaunchFlag('walladapterx')).toBe(false);
    expect(isKnownLaunchFlag('gaem')).toBe(false);
  });

  test('登録簿は読み取り側のフラグを網羅し、項目の形が揃っている', () => {
    const used = [
      'sandbox', 'demo', 'spike', 'game', 'animpose', 'walladapter', 'wallhandgap', 'speed', 'loop', 'walllog',
      'nosway', 'paused', 'cam', 'lab', 'gamelog', 'titleshot', 'motiondebug', 'jointlog', 'sfxlog',
      'wristlocktest', 'nowallpin', 'pinballtest', 'handoffkind', 'wristpulltest', 'wristpullcounter',
      'holdmove', 'holdright', 'holdlight', 'leftpunch', 'holdattack', 'holdmash', 'attackinterval',
      'downlaunch', 'statlog', 'title', 'sfxaudition', 'encountertest', 'grappletest', 'hudshot',
      'occlog', 'camlog', 'vrmlog', 'maxwaves', 'screenspan', 'state', 'kind',
    ];
    for (const name of used) expect(isKnownLaunchFlag(name), `${name} が登録簿に無い`).toBe(true);

    for (const [name, info] of Object.entries(KnownLaunchFlags)) {
      expect(name, 'キーは小文字').toBe(name.toLowerCase());
      expect(name.startsWith('-'), `${name} に - が付いている`).toBe(false);
      expect(info.summary.length, `${name} の summary が空`).toBeGreaterThan(0);
      if (info.value !== undefined) expect(['string', 'float', 'int']).toContain(info.value);
    }
  });
});
