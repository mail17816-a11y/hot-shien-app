# Palette Link

TOIROの物件定期巡回管理サービス。TypeScript / React / Vite / Supabaseを使用。

## システム構成

| 役割 | 現在の構成 |
| --- | --- |
| ソースコード | [mail17816-a11y/hot-shien-app](https://github.com/mail17816-a11y/hot-shien-app) の `main` |
| 本番Web | Vercelの `kirakira-toiro/hot-shien-app`。 `main` から本番へ自動デプロイします。[本番サイト](https://hot-shien-app-mocha.vercel.app) |
| 本番データベース・認証・写真 | Supabaseの `hot-shien-app`（プロジェクトID `xwylniixzitobywshjar`）。写真は非公開の `report-photos` バケットに保存 |
| ローカル台帳 | Patch-work。氏名・住所の管理、正式請求書の発行、全体割引を担当 |

### Patch-workとのデータ連携

- **Patch-workからWebへ**　物件CSVと作業予定CSVを、管理画面の「物件管理」で取り込みます。先にWebで顧客アカウントを登録しておきます。[物件CSVの取り込み](docs/property-csv-import.md) · [作業予定の取り込み](docs/customer-contract-billing.md#契約と共通料金)
- **WebからPatch-workへ**　対象月の提供予定、公開済みの実施報告、共通料金、選択した実費をもとに、Webで請求下書きを作ります。料金案内は割引前の金額で顧客に公開できます。請求CSVは顧客別または対象月分を一括で出力できます。[請求CSVの仕様](docs/customer-contract-billing.md#patch-work-向け請求csv)

## Codex Cloudで開発する

引き継ぎ用の `AGENTS.md` と [クラウド設定手順](docs/codex-cloud.md) を用意しています。Node.js 24系で `bash scripts/codex-cloud-setup.sh` を実行し、`npm test` と `npm run build` を確認してください。ローカルテストには本番DBや秘密キーは不要です。

## ローカル起動

Node.js 24系で、`npm ci` を実行します。`.env.example` を `.env.local` にコピーし、接続するSupabaseのURLと公開キーを設定して `npm run dev` を実行します。本番用ビルドは `npm run build` です。

## Supabase初期設定

1. 新規環境では `supabase/migrations/` のSQLをファイル名順に適用します。既存環境は適用履歴と接続先を照合し、未適用のSQLだけを扱います。本番では `20261210032150_patch_work_recurring_schedule.sql` までの適用を2026年12月12日に確認済みです。003の詳細は [番号管理への移行手順](docs/identifier-migration.md) を参照してください。
2. Authenticationの公開サインアップを無効化します。最初の管理者はSupabaseで作成し、通常のユーザー登録にはWebの管理画面を使います。
3. 初期管理者の内部メールを `admin@example.com` として発行した場合は、次のSQLで管理者権限を設定します。別のログインIDで作成した場合は、メールアドレスを置き換えてください。顧客番号は顧客のログインIDの大文字表記です。

```sql
update public.profiles set role='admin', customer_number=null
where id=(select id from auth.users where email='admin@example.com');
```

4. 管理者としてログインし、顧客番号を選び、物件番号を入力して登録します。顧客番号・指定した物件番号をローカル台帳へ控えます。氏名・住所はアプリやAuthのメタデータへ入力しません。
5. 作業者から写真付き報告を登録。顧客で閲覧・追加作業依頼、作業者で受付状況変更を確認します。

## Vercel

[Vercelの本番プロジェクト](https://vercel.com/kirakira-toiro/hot-shien-app) はViteとして設定されています。Productionの環境変数は以下の2つです。

```dotenv
VITE_SUPABASE_URL=https://xwylniixzitobywshjar.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=your-publishable-key
```

公開キーは接続先のSupabaseで取得します。秘密キーはサーバー側で管理します。DB変更を含むリリースでは、対象のマイグレーションやEdge Functionを先に適用し、対応するWeb版を続けて公開します。

## 実装範囲と制限

### 管理者からのユーザー管理

登録・役割変更・停止／再開・パスワード再設定・履歴を保持する削除を追加しています。本番では管理用マイグレーションと `admin-users` Edge Functionを適用済みです。新しい環境の公開前にも適用してください。[設定と操作手順](docs/admin-user-management.md)を参照してください。Supabaseの秘密キーはサーバー関数内だけで使用します。

### コミュニケーションと受付

本番環境にはメッセージ機能と番号管理のマイグレーションを適用済みです。

物件のコミュニケーション画面は、報告・作業依頼・お問い合わせ・その他メッセージを登録日時順（最新が一番下）に表示します。報告の作業日は別途表示されます。投稿先の物件を選ぶと、顧客はお問い合わせ・その他メッセージ・作業依頼、作業者と管理者はその他メッセージを送信できます。依頼の状態は作業者・管理者が同じ画面で変更できます。

相手の新しい投稿を取得するには「更新」を押してください。

作業者・管理者は「顧客メッセージ管理」で、物件ごとの作業依頼・メッセージと、物件指定なしのお問い合わせを確認し、対応状況を更新できます。

`npm test` で投稿の並び順とPostgreSQLのアクセス制限を検証します（テスト実行はNode.js 24以上）。ローカルテストはSupabaseの認証IDとStorageスキーマを模したPostgreSQLを使用し、実プロジェクトへの設定適用は別途必要です。

- ログインID＋パスワード認証（内部メールはexample.com）、役割別画面、管理者による物件登録とアカウント停止。
- 巡回／維持作業／郵便物対応の報告、非公開の写真保存、顧客のタイムライン。
- 顧客による追加作業依頼、作業者による状態変更。
- [作業報告の実費記録](docs/report-expenses.md) と [共通料金・月次請求・請求CSV](docs/customer-contract-billing.md) を実装済みです。決済・返金・入金管理はWebアプリの範囲外です。
- 作業者は事業所内すべての物件を閲覧可能。顧客は自分に紐付く物件のみ。顧客・作業者の役割や物件の紐付けはデータベースの権限でも制限。
- 写真リンクは1時間有効。期限切れは画面の更新で再取得。停止前に発行した写真リンクは有効期限まで使えます。
- 報告は下書きを保存してから写真をアップロードします。送信に失敗した場合は下書きを開き直して再試行できます。[巡回点検報告](docs/patrol-inspections.md)

## 公開前に確認すること

別々の顧客2名を作成し、互いの物件・報告・依頼・写真を取得できないことを確認してください。ログアウト状態でデータを取得できないこと、停止したアカウントで報告や依頼を操作できないことも確認します。SQLと実ユーザーでの動作確認が済むまで、実際の顧客データを登録しないでください。
