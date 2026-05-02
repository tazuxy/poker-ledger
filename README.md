# Poker Ledger

ポーカーのトナメ・キャッシュゲーム記録アプリ。

## ローカル開発

```bash
npm install
npm run dev
```

ブラウザで http://localhost:5173 を開く。

## Vercelデプロイ

1. このディレクトリをGitHubリポジトリにpush
2. https://vercel.com にGitHubアカウントでログイン
3. "Add New Project" → リポジトリを選択 → そのまま "Deploy"
4. 完了後、URLが発行される(例: `https://poker-ledger-xxx.vercel.app`)

ビルド設定は自動検出されます(Vite)。

## データ保存

- ブラウザのlocalStorageに保存(端末ごと、ブラウザごと)
- 端末を変えると引き継がれません → 定期的に **Export** ボタンでCSVバックアップを取ってください
- 別端末で使う場合は、新端末で **Import** で復元

## iPhoneホーム画面に追加

1. SafariでデプロイURLを開く
2. 共有ボタン → 「ホーム画面に追加」
3. アプリのように起動できる(PWA対応済み)
