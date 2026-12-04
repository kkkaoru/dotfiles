# Amazon Bedrock 利用料金急増に関する AWS Support お問い合わせ（日本語）

- アカウントID: `303771181707`
- IAM ユーザー: `kkkaoru`
- リージョン: `ap-northeast-1`（東京）
- 対象モデル: `global.amazon.ergo-1.0`（Global クロスリージョン推論プロファイル、Bedrock Converse API 経由）
- 起案日: 2026-12-04

---

## 1. 件名

```
Amazon Bedrock（Ergo 1.0 / Global クロスリージョン推論）の利用料金急増に関する確認と請求内訳のご依頼
```

## 2. 問い合わせ種別

| 項目 | 値 |
| --- | --- |
| 種別 | Account and billing support（アカウントと請求） |
| 重要度 | Normal（請求系では重要度は使われません） |
| 連絡方法 | Web（メール回答） |
| 使用言語 | 日本語 |

請求に関する問い合わせは、サポートプランの有無にかかわらず無償で起票できます（パーソナライズされた技術サポートのみ有料プランが必要）。
AWS CLI から起票する場合は Support API（`us-east-1` 固定）を使いますが、API 利用には有償サポートプランが必要な場合があるため、まずはコンソールからの起票を推奨します。

## 3. 本文

```
お世話になっております。Amazon Bedrock の利用料金が急増したため、請求内容の内訳と適用単価をご確認いただきたく、ご連絡いたしました。

■ アカウント情報
・アカウントID: 303771181707
・IAM ユーザー: kkkaoru
・主な利用リージョン: ap-northeast-1（東京）
・対象サービス: Amazon Bedrock
・対象モデル: Ergo 1.0（モデルID: global.amazon.ergo-1.0、Global クロスリージョン推論プロファイル）
・呼び出し方法: Bedrock Converse API（bedrock-runtime）

■ 事象
直近の Amazon Bedrock の利用料金が、それ以前と比較して大きく増加しました。
・急増を確認した期間: 2026-11-27 〜 2026-12-04（UTC）
・当該期間の Bedrock 請求額: 【実測値を記入】USD
・直前の同期間の請求額: 【実測値を記入】USD
・増加率: 【実測値を記入】

■ こちらで把握している単価（100万トークンあたり、USD）
・入力トークン: 1.00
・出力トークン: 3.00
・プロンプトキャッシュ読取: 0.03
・プロンプトキャッシュ書込: 1.25

■ ご確認いただきたい事項

1. 上記期間の Amazon Bedrock の請求内訳を、line_item_usage_type 単位（モデル別・リージョン別・トークン種別〔入力／出力／キャッシュ読取／キャッシュ書込〕別・サービスティア別・クロスリージョン推論の有無別）でご提示ください。Cost Explorer および CUR 2.0 で確認できる範囲で構いません。

2. 各 usage type に実際に適用された単価をご教示ください。特に、以下について確認をお願いいたします。
   ・入力・出力・キャッシュ読取・キャッシュ書込の 4 種類のトークンが、想定どおりの単価で課金されているか
   ・キャッシュ書込トークン（入力単価より高く設定されていると理解しています）が、今回の増加にどの程度寄与しているか
   ・Global クロスリージョン推論（usage type の末尾が -cross-region-global）に適用される単価

3. 今回の増加の主因をご特定ください。単価の変更によるものか、トークン消費量の増加によるものか、キャッシュ書込の課金区分によるものかを切り分けたいと考えております。

4. 想定外の請求分について、調整（クレジット適用）のご検討が可能かご回答ください。

5. コスト最適化の観点で推奨事項があればご教示ください。Provisioned Throughput の適用可否（推論プロファイルでは未対応と理解しています）、プロンプトキャッシュの設定、サービスティアの選択などを想定しています。

■ 補足
・クロスリージョン推論には追加のルーティング費用が発生せず、呼び出し元リージョンの料金が適用されると理解しています。今回の請求がこの理解と一致しているかも併せてご確認いただけますと幸いです。リクエストが実際に処理されたリージョンは、CloudTrail の additionalEventData.inferenceRegion で確認できると理解しており、必要であればこちらで抽出してご提供します。
・429（ThrottlingException）対策として、クライアント側に指数バックオフ付きリトライ（AWS SDK の adaptive モード、最大 8 回）を実装しています。リトライに伴う重複課金が発生していないかもご確認いただけますと幸いです。
・スロットリング対策として、Amazon Bedrock の TPM クォータ引き上げを申請中です（ap-northeast-1: L-A0973153 / ケース 179630550600628、us-east-1: L-6DEC8A2E / ケース 179630548500261）。本件とは別件として扱っていただいて構いません。

以上、よろしくお願いいたします。
```

## 4. 実コストの参照方法

### 4.1 前提

`aws login --profile personal` のセッションが失効しているため、実測値はまだ取得できていません。
以下のコマンドは、ログイン後にそのまま実行できます（Cost Explorer の API は `us-east-1` 固定）。

### 4.2 サービス全体の日次推移

```
aws ce get-cost-and-usage \
  --time-period Start=2026-11-20,End=2026-12-05 \
  --granularity DAILY \
  --metrics UnblendedCost UsageQuantity \
  --filter '{"Dimensions":{"Key":"SERVICE","Values":["Amazon Bedrock"]}}' \
  --profile personal --region us-east-1
```

### 4.3 usage type 別の内訳（本件の中心）

```
aws ce get-cost-and-usage \
  --time-period Start=2026-11-27,End=2026-12-05 \
  --granularity DAILY \
  --metrics UnblendedCost UsageQuantity \
  --filter '{"Dimensions":{"Key":"SERVICE","Values":["Amazon Bedrock"]}}' \
  --group-by Type=DIMENSION,Key=USAGE_TYPE \
  --profile personal --region us-east-1
```

usage type の読み方（AWS ドキュメントの記載に準拠）:

| 種別 | usage type の形式 |
| --- | --- |
| 通常（bedrock-runtime / standard） | `{region}-{model}-{token-type}` |
| priority / flex ティア | `{region}-{model}-{token-type}-{tier}` |
| クロスリージョン | `{region}-{model}-{token-type}-cross-region-global` |
| キャッシュ読取 | `*-cache-read-input-token-count` |
| キャッシュ書込 | `*-cache-write-input-token-count` |

### 4.4 異常検出（コストアノマリー）

```
aws ce get-anomalies \
  --date-interval Start=2026-11-27,End=2026-12-05 \
  --profile personal --region us-east-1
```

### 4.5 記入待ちの実測値

| 項目 | 値 |
| --- | --- |
| 対象期間の Bedrock 請求額 | 未取得 |
| 直前 7 日間の請求額 | 未取得 |
| 増加率 | 未取得 |
| 請求額上位の usage type | 未取得 |
| キャッシュ書込トークンの課金額 | 未取得 |

## 5. 保留中のクォータ確認

TPM 引き上げ申請 2 件の状態確認も、同じセッション失効により未完了です。ログイン後に以下で確認します。

```
aws service-quotas list-requested-service-quota-change-history \
  --service-code bedrock --region ap-northeast-1 --profile personal

aws service-quotas get-service-quota \
  --service-code bedrock --quota-code L-A0973153 \
  --region ap-northeast-1 --profile personal

aws service-quotas get-service-quota \
  --service-code bedrock --quota-code L-6DEC8A2E \
  --region us-east-1 --profile personal
```

最後に成功した読み取りは 2026-12-04 09:13（job 129）で、両件とも `CASE_OPENED`、実効値は 10,000,000 TPM でした。

## 6. 提出方法

### 6.1 コンソール（推奨）

1. https://console.aws.amazon.com/support/home#/case/create を開く
2. **Account and billing support** を選択
3. 件名・本文を上記から貼り付け、`【実測値を記入】` を実測値で置換
4. Contact options で **Web** を選択して送信

### 6.2 AWS CLI

```
cat > /tmp/bedrock-case-body.txt <<'EOF'
（上記「3. 本文」の中身を貼り付け、【実測値を記入】を置換）
EOF

aws support create-case \
  --subject "Amazon Bedrock（Ergo 1.0 / Global クロスリージョン推論）の利用料金急増に関する確認と請求内訳のご依頼" \
  --service-code amazon-bedrock \
  --category-code billing \
  --severity-code normal \
  --issue-type billing-question \
  --language-code ja \
  --communication-body "$(cat /tmp/bedrock-case-body.txt)" \
  --profile personal \
  --region us-east-1
```

`service-code` / `category-code` / `issue-type` はコンソール表記と一致しない場合があります。起票前に実際の値を確認する場合:

```
aws support describe-services --service-code-list amazon-bedrock \
  --language ja --profile personal --region us-east-1
```

## 7. 根拠にした AWS ドキュメント

- クロスリージョン推論の料金: 追加のルーティング費用はなく、呼び出し元リージョンの料金が適用される。Global プロファイルは標準より約 10% 安価。処理リージョンは CloudTrail の `additionalEventData.inferenceRegion` で確認可能。
  https://docs.aws.amazon.com/bedrock/latest/userguide/cross-region-inference.html
- Bedrock の CUR データ: 入力・出力・キャッシュ読取・キャッシュ書込の 4 種類で単価が異なり、キャッシュ書込は入力より高い。入力と出力だけを合計すると請求額と一致しない（照合差の最大要因）。usage type の命名規則も同ページに記載。
  https://docs.aws.amazon.com/bedrock/latest/userguide/cost-mgmt-understanding-cur-data.html
- 請求に関する問い合わせ: Account and billing support は全アカウント所有者が無償で利用可能。技術サポートのみ有料プランが必要。
  https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/billing-get-answers.html
- Support API の CreateCase: 有効な有償サポートプランが必要。サービス／カテゴリコードは `DescribeServices` で取得する。
  https://docs.aws.amazon.com/awssupport/latest/APIReference/API_CreateCase.html
