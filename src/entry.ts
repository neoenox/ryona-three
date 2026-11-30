// 入口。既定はゲーム本体（gameMain）。
// ?sandbox … モーションだけを見るサンドボックス（ゲームロジックを止める）
// ?demo / ?spike … 壁1場面のモーション確認モード
// ?game … 以前の指定。いまもゲームの意味で受け付ける（撮影ツールが付けている）
import { LaunchOptions } from './game/launchOptions';

/** 起動（動的 import）に失敗したとき、読み込み中の表示に短いエラーと再読み込み導線を出す。 */
function showStartupError(error: unknown): void {
  console.error('起動に失敗しました', error);
  const loading = document.getElementById('loading');
  if (!loading) return;
  loading.textContent = '';
  const message = document.createElement('p');
  message.textContent = '起動に失敗しました。URL のクエリを確認してください。';
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.textContent = '再読み込み';
  retry.addEventListener('click', () => location.reload());
  loading.append(message, retry);
}

const start = (load: Promise<unknown>) => {
  void load.catch(showStartupError);
};

const launch = LaunchOptions.current;

if (launch.has('sandbox')) start(import('./sandbox'));
else if (launch.has('demo') || launch.has('spike')) start(import('./main'));
else start(import('./gameMain'));
