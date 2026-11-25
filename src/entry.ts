// 入口。?game でゲーム本体（gameMain）、それ以外は壁の場面の検証（main）。
import { LaunchOptions } from './game/launchOptions';

if (LaunchOptions.current.has('game')) void import('./gameMain');
else void import('./main');
