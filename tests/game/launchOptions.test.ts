// LaunchOptions の移植のテスト（Unity 側には単体テストが無いので、LaunchOptions.cs の仕様から書いた）。
import { describe, expect, test } from 'vitest';
import { LaunchOptions } from '../../src/game/launchOptions';

describe('LaunchOptions: 引数の形', () => {
  // 実際の撮影で使う形（AGENTS.md）
  const opts = LaunchOptions.fromArgs([
    'Ryona.exe', '-grappletest', '-pinburst=C:\\shots\\pin.png', '-pinburstframes=200',
    '-pinburstinterval', '0.05', '-holdright', '-projectPath', 'C:\\proj',
  ]);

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

  test('?walladapter は WallDirector 差し替えのフラグとして読める', () => {
    expect(LaunchOptions.fromQuery('?walladapter').has('walladapter')).toBe(true);
    expect(LaunchOptions.fromQuery('?animpose&walladapter').has('walladapter')).toBe(true);
    expect(LaunchOptions.fromQuery('?animpose').has('walladapter')).toBe(false);
  });
});
