# 止まっているサービスを起こす（DEV-154）。使われなくなったら止める環境（idle_stop.tf）にだけ置く。
#
# 画面の「起動する」→ web の proxy（アクセストークンを付ける）→ API Gateway の POST /api/wake → Lambda（sub の検証）→ Step Functions → ECS の UpdateService
#                                                                                                                                      └ Aurora（Data API）
#
# - タスクが止まっていても届くよう、API Gateway が Lambda 経由で Step Functions を起動する。quiz-service を通らない
# - **許可した利用者だけが起こせる（DEV-229）。** アクセストークンは API Gateway が確かめ（JWT の認可。web とモバイルの両方）、
#   Lambda が JWT の `sub` を `var.wake_allowed_subs` と比べる。許可一覧になければ起こさずに 403 を返し、画面は待たずに「起動できませんでした」と出す
# - 何度呼ばれても、タスクは 1 つより増えない。止まっているときだけ起こす
# - 流量の上限は、ほかの API より低くする（api.tf の route_settings）。叩き続けても、費用はタスク 1 つ分を超えない
# - 電話から起こすとき（DEV-152）も、同じステートマシンを直接呼ぶ
# - **Aurora も一緒に起こす**（DEV-181。wake_database）。アプリは起動のときに DB へつながないため、
#   起こさないと、タスクが使えるようになってからの最初の要求で、Aurora の復帰（15〜20 秒）を待つ

resource "aws_apigatewayv2_authorizer" "cognito" {
  count = local.idle_stop ? 1 : 0

  api_id           = aws_apigatewayv2_api.this.id
  name             = "cognito"
  authorizer_type  = "JWT"
  identity_sources = ["$request.header.Authorization"]

  # Cognito のアクセストークンには aud がない。API Gateway は aud がなければ client_id を audience と比べる
  jwt_configuration {
    issuer   = var.auth_issuer
    audience = compact([var.auth_client_id, var.auth_mobile_client_id])
  }
}

resource "aws_apigatewayv2_integration" "wake" {
  count = local.idle_stop ? 1 : 0

  api_id                 = aws_apigatewayv2_api.this.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.wake_api[0].invoke_arn
  payload_format_version = "2.0"

  # 統合の種類を変える作り直し時に、ルートが古い統合を参照したままだと削除が 409 で失敗するため先に新しく作る
  lifecycle {
    create_before_destroy = true
  }
}

# ANY /api/{proxy+} より先に当たる。ほかのメソッドの /api/wake は quiz-service に届き、404 になる
resource "aws_apigatewayv2_route" "wake" {
  count = local.idle_stop ? 1 : 0

  api_id             = aws_apigatewayv2_api.this.id
  route_key          = local.wake_route_key
  target             = "integrations/${aws_apigatewayv2_integration.wake[0].id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito[0].id
}

# ---- API の受付（JWT の sub を確かめる極小の Lambda） ----

data "archive_file" "wake_api" {
  count = local.idle_stop ? 1 : 0

  type        = "zip"
  source_dir  = "${path.module}/wake_api"
  excludes    = ["wake.test.mjs"]
  output_path = "${path.root}/.terraform/${var.name}-quiz-service-wake-api.zip"
}

resource "aws_cloudwatch_log_group" "wake_api" {
  count = local.idle_stop ? 1 : 0

  name              = "/aws/lambda/${var.name}-quiz-service-wake-api"
  retention_in_days = var.log_retention_days
}

resource "aws_lambda_function" "wake_api" {
  count = local.idle_stop ? 1 : 0

  function_name    = "${var.name}-quiz-service-wake-api"
  role             = aws_iam_role.wake_api[0].arn
  runtime          = "nodejs22.x"
  architectures    = ["arm64"]
  handler          = "index.handler"
  filename         = data.archive_file.wake_api[0].output_path
  source_code_hash = data.archive_file.wake_api[0].output_base64sha256
  memory_size      = 128
  timeout          = 30

  environment {
    variables = {
      ALLOWED_SUBS      = join(",", var.wake_allowed_subs)
      STATE_MACHINE_ARN = aws_sfn_state_machine.wake[0].arn
    }
  }

  depends_on = [aws_cloudwatch_log_group.wake_api, aws_iam_role_policy.wake_api]
}

resource "aws_lambda_permission" "wake_api" {
  count = local.idle_stop ? 1 : 0

  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.wake_api[0].function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.this.execution_arn}/*/*/api/wake"
}

locals {
  wake_route_key = "POST /api/wake"

  wake_start_service = {
    Type      = "Task"
    Resource  = "arn:aws:states:::aws-sdk:ecs:updateService"
    Arguments = { Cluster = aws_ecs_cluster.this.name, Service = aws_ecs_service.app.name, DesiredCount = var.desired_count }
  }

  wake_database_branches = [for db in(var.wake_database == null ? [] : [var.wake_database]) : {
    StartAt = "WakeDatabase"
    States = {
      WakeDatabase = {
        Type           = "Task"
        Resource       = "arn:aws:states:::aws-sdk:rdsdata:executeStatement"
        Arguments      = { ResourceArn = db.cluster_arn, SecretArn = db.secret_arn, Database = var.db_name, Sql = "SELECT 1" }
        TimeoutSeconds = 60
        # 一時停止中は DatabaseResumingException が返るが、復帰は始まる。
        # ほかの失敗でも、タスクを起こすことは止めない（最初の要求で Aurora が起きる）。理由はログに残る
        Catch = [{ ErrorEquals = ["States.ALL"], Next = "Resuming" }]
        End   = true
      }
      Resuming = { Type = "Succeed" }
    }
  }]
}

# ---- 起こす手順 ----

resource "aws_sfn_state_machine" "wake" {
  count = local.idle_stop ? 1 : 0

  name     = "${var.name}-quiz-service-wake"
  type     = "EXPRESS"
  role_arn = aws_iam_role.wake[0].arn

  definition = jsonencode({
    Comment       = "止まっている quiz-service を起こす。動いていれば何もしない"
    QueryLanguage = "JSONata"
    StartAt       = "DescribeService"
    States = {
      DescribeService = {
        Type      = "Task"
        Resource  = "arn:aws:states:::aws-sdk:ecs:describeServices"
        Arguments = { Cluster = aws_ecs_cluster.this.name, Services = [aws_ecs_service.app.name] }
        Output    = { desiredCount = "{% $states.result.Services[0].DesiredCount %}" }
        Next      = "IsStopped"
      }
      IsStopped = {
        Type    = "Choice"
        Choices = [{ Condition = "{% $states.input.desiredCount = 0 %}", Next = "Start" }]
        Default = "AlreadyRunning"
      }
      # 動いていなければ、タスクと Aurora を同時に起こす
      Start = {
        Type     = "Parallel"
        Branches = concat([{ StartAt = "StartService", States = { StartService = merge(local.wake_start_service, { End = true }) } }], local.wake_database_branches)
        Output   = { started = true }
        End      = true
      }
      AlreadyRunning = { Type = "Succeed", Output = { started = false } }
    }
  })

  # Express は実行の履歴を残さない。起こしたかどうかを、ログで追えるようにする
  logging_configuration {
    log_destination        = "${aws_cloudwatch_log_group.wake[0].arn}:*"
    include_execution_data = true
    level                  = "ALL"
  }
}

resource "aws_cloudwatch_log_group" "wake" {
  count = local.idle_stop ? 1 : 0

  name              = "/aws/vendedlogs/states/${var.name}-quiz-service-wake"
  retention_in_days = var.log_retention_days
}

# ---- ロール ----

# Step Functions: このサービスを調べて、タスク数を変えることと、Aurora に決まった SQL を送ることだけを許す。ロールの信頼は止めるほうと同じ
resource "aws_iam_role" "wake" {
  count = local.idle_stop ? 1 : 0

  name               = "${var.name}-quiz-service-wake"
  assume_role_policy = data.aws_iam_policy_document.idle_stop_assume.json
}

data "aws_iam_policy_document" "wake" {
  statement {
    actions   = ["ecs:DescribeServices", "ecs:UpdateService"]
    resources = [aws_ecs_service.app.id]
  }

  # Data API はマスターのシークレットで接続する。送る SQL（SELECT 1）は定義に固定してあり、外から渡せない
  dynamic "statement" {
    for_each = var.wake_database == null ? [] : [var.wake_database]

    content {
      actions   = ["rds-data:ExecuteStatement"]
      resources = [statement.value.cluster_arn]
    }
  }

  dynamic "statement" {
    for_each = var.wake_database == null ? [] : [var.wake_database]

    content {
      actions   = ["secretsmanager:GetSecretValue"]
      resources = [statement.value.secret_arn]
    }
  }

  # ログの配信の設定は、ロググループを指定できない（Step Functions の仕様）
  statement {
    actions = [
      "logs:CreateLogDelivery",
      "logs:GetLogDelivery",
      "logs:UpdateLogDelivery",
      "logs:DeleteLogDelivery",
      "logs:ListLogDeliveries",
      "logs:PutResourcePolicy",
      "logs:DescribeResourcePolicies",
      "logs:DescribeLogGroups",
    ]
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "wake" {
  count = local.idle_stop ? 1 : 0

  name   = "wake-service"
  role   = aws_iam_role.wake[0].id
  policy = data.aws_iam_policy_document.wake.json
}

# Lambda（wake_api）: ログの書き込みと、このステートマシンを同期起動することだけを許す
data "aws_iam_policy_document" "wake_api_assume" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "wake_api" {
  count = local.idle_stop ? 1 : 0

  name               = "${var.name}-quiz-service-wake-api"
  assume_role_policy = data.aws_iam_policy_document.wake_api_assume.json
}

resource "aws_iam_role_policy" "wake_api" {
  count = local.idle_stop ? 1 : 0

  name = "start-wake"
  role = aws_iam_role.wake_api[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.wake_api[0].arn}:*"
      },
      {
        Effect   = "Allow"
        Action   = "states:StartSyncExecution"
        Resource = aws_sfn_state_machine.wake[0].arn
      },
    ]
  })
}
