// 入口。既定はゲーム本体（gameMain）。
// ?sandbox … モーションだけを見るサンドボックス（ゲームロジックを止める）
// ?demo / ?spike … 壁1場面のモーション確認モード
// ?game … 以前の指定。いまもゲームの意味で受け付ける（撮影ツールが付けている）
import { LaunchOptions } from './game/launchOptions';

const launch = LaunchOptions.current;

if (launch.has('sandbox')) void import('./sandbox');
else if (launch.has('demo') || launch.has('spike')) void import('./main');
else void import('./gameMain');
