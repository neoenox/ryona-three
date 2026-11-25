// 入口。既定はゲーム本体（gameMain）。壁の場面のモーション確認だけを見たいときは ?demo。
// ?game は以前の指定で、いまも同じ意味で受け付ける（撮影ツールは ?game を付けたまま）。
import { LaunchOptions } from './game/launchOptions';

const launch = LaunchOptions.current;
const wantsDemo = launch.has('demo') || launch.has('spike');

if (wantsDemo) void import('./main');
else void import('./gameMain');
