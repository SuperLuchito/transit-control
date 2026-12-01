# Подключение Marshrut к локальному BACK

API работает на `http://127.0.0.1:8081/api/v1`. WEB можно запускать на `http://127.0.0.1:3000`. BACK по умолчанию разрешает запросы с `localhost:3000` и `127.0.0.1:3000`. Для другого адреса передайте точный origin в `TRANSIT_WEB_ORIGIN`.

## Совместный запуск

На Windows откройте `Запуск Marshrut.cmd` из корня. Мониторинг откроется на порту 3000, NestJS слушает порт 8081. Скрипт подготавливает зависимости и проверяет доступность API и WEB. [Ручной запуск](../../frontend/marshrut/README.md)

Текущий WEB из PR #112 использует маршруты `/api/sim/*` через прокси Next.js. NestJS запускает существующий Python-расчёт SIM v2 → MATH и сохраняет неизменяемый пакет. WEB воспроизводит его по модельной шкале, учитывает времена доставки GPS и публикации оценок.

| Запрос WEB | Результат |
| --- | --- |
| `GET /api/sim/catalog` | Направления, остановки, диапазоны параметров и альтернативные участки |
| `POST /api/sim/run` | Принимает `preset`, `settings` или `import`. С `Prefer: respond-async` и `X-Marshrut-Job: <UUID>` ответ `202` содержит ID задачи. Повтор с тем же ID и телом возвращает состояние той же задачи |
| `GET /api/sim/run?job=<UUID>` | `202` во время расчёта, затем пакет с GPS и результатами MATH |
| `GET /api/sim/run?key=<run_id>` | Читает сохранённый пакет по ключу, в том числе после перезапуска NestJS |
| `DELETE /api/sim/run?job=<UUID>` | Отменяет расчёт |
| `GET /api/sim/qa?key=<run_id>` | Читает отдельный эталон QA для симуляции |

Пакет прогона может содержать `trips[].route_choices` с дорожными вариантами из конфигурации рейса. В них передаётся геометрия с подъездом и выездом по плану. Клиент выбирает вариант по доставленным GPS-точкам. Для точек за порогом `math.outside_plan` хранит ближайшую точку плана в той же проекции, которую использовал MATH. Подтверждённый сход содержит геометрию границ, максимум с его GPS-точкой, длительность и идентификатор участка.

Операции ниже относятся к API экспериментов `/api/v1`. Оно обслуживает поток внешней телеметрии, SSE и серверные команды.

## Команды и отчёты

Выполните из корня BACK в отдельном PowerShell. Команда `start` с учебным config включает fixtures. Для реального прогона отправляйте полный `SimulationInput` v1 и задавайте опубликованные версии метода и правил.

```powershell
$api = 'http://127.0.0.1:8081/api/v1'
function Send-ExperimentCommand($value) {
  Invoke-RestMethod "$api/experiments" -Method Post -ContentType 'application/json' -Body ($value | ConvertTo-Json -Depth 100 -Compress)
}

$fixture = Get-Content -Raw -Encoding UTF8 contracts/examples/experiment-config.json | ConvertFrom-Json -DateKind String
$demo = Send-ExperimentCommand @{command='start'; config=$fixture}

$input = Get-Content -Raw -Encoding UTF8 data/simulation/surgut-input.json | ConvertFrom-Json -DateKind String
$input.config.inputs.simulator = 'sim-engine-2'
$input.config.inputs.analyzer = 'route-progress-1'
$input.config.inputs.assessment_rules = 'baseline-all-stops-1'
$run = Invoke-RestMethod "$api/experiments/sim" -Method Post -ContentType 'application/json' -Body ($input | ConvertTo-Json -Depth 100 -Compress)
$id = $run.experiment_id
$key = $run.replay_key
Send-ExperimentCommand @{command='pause'; experiment_id=$id}
Send-ExperimentCommand @{command='set_rate'; experiment_id=$id; playback_rate=100}
Send-ExperimentCommand @{command='resume'; experiment_id=$id}
Send-ExperimentCommand @{command='seek'; experiment_id=$id; model_at=$input.config.model_start_at}
$snapshot = Invoke-RestMethod "$api/experiments/$id/snapshot"
curl.exe -fsSN "$api/experiments/$id/updates?after=$($snapshot.cursor)"
```

После получения живого снимка установите его как исходное состояние и применяйте только события с большим курсором. По обрыву получите свежий снимок и замените клиентское состояние. Наблюдения обновляются по `(experiment_id, observation_id)`. События различаются по `event_id` внутри версии анализа, а версия целиком заменяет предыдущую по `(experiment_id, trip_id)`. `seek` переключает представление клиента на историю. При возврате в live запросите новый снимок. Исторический срез включает доставленные GPS и опубликованные на выбранный момент версии. Эталон остаётся в QA-хранилище.

После завершения остановите curl через Ctrl+C в его терминале и прочитайте сохранённые ответы.

```powershell
curl.exe -i "$api/experiments/$id/trips/surgut-01/report"
curl.exe -fsS "$api/experiments/$id/trips/surgut-01/comparison"
Send-ExperimentCommand @{command='replay'; replay_key=$key}
Invoke-RestMethod "$api/experiments/replays/$key/rerun" -Method Post
curl.exe -fsS "$api/experiments/$id/exports/tracks?format=csv&trip_id=surgut-01" -o tracks.csv
curl.exe -fsS "$api/experiments/$id/exports/events?format=json&trip_id=surgut-01" -o events.json
```

Отчёт возвращает `202` с `status: pending` до публикации. После завершения пакетного MATH метод возвращает `200` с `status: ready`, `published_at`, `revision` и `result` формата `AnalysisResult`. Кадр SSE `analysis` содержит ту же версию. Промежуточный вердикт во время рейса пока не публикуется. MATH может завершиться после SIM. В этом случае время модели остановлено на границе сценария, а курсор SSE фиксирует фактическое появление результата.

Пример запроса с ошибкой — `GET /experiments/{id}/trips/unknown/report` возвращает `404 trip_not_found`. Неизвестный курсор даёт `409`, перемотка за текущую модельную отметку — `422`. Отключённый анализ выдаёт `409 math_disabled`, недоступная связка метода и правил — `409 math_version_unavailable`. Ошибка процесса и некорректный stdout дают `502`, отсутствующий Python — `503`, таймаут — `504`. Клиент показывает состояние анализа отдельным сообщением, сохраняя GPS и состояние SIM.

Для QA маршрут `comparison` повторно подаёт тот же сохранённый `AnalysisInput` в MATH, сверяет baseline с архивом и возвращает `experiment_id`, `trip_id`, `analysis_revision` и `input_sha256`. Готовое сравнение сохраняется в SQLite по версии отчёта. Реальный baseline сравнивается с учебным профилем правил `qa-strict-deviation-1` на тех же фактах. Независимые ML-методы и их артефакты в этот локальный маршрут пока не подключены.

## Импорт без SIM

Пример использует сохранённый трек QA с объездом. Запрос создаёт отдельный импортный эксперимент, возвращает ключ архива и результаты сопоставления строк. Затем доступны снимок, отчёт, сравнение и выгрузки.

```powershell
$qa = Get-Content -Raw -Encoding UTF8 backend/analysis/examples/verdict-detour.json | ConvertFrom-Json -DateKind String
$importInput = Get-Content -Raw -Encoding UTF8 data/simulation/surgut-input.json | ConvertFrom-Json -DateKind String
$importInput.plans = @($qa.plan)
$importInput.config.vehicle_count = 1
$importInput.config.scenario = @()
$importInput.config.model_start_at = $qa.plan.stops[0].arrival_at
$importInput.config.inputs.simulator = 'import'
$importInput.config.inputs.analyzer = 'route-progress-1'
$importInput.config.inputs.assessment_rules = 'baseline-all-stops-1'

$body = @{
  input = $importInput
  assignments = @(@{trip_id=$qa.plan.trip_id; vehicle_id=$qa.observations[0].vehicle_id})
  format = 'json'
  content = ConvertTo-Json -InputObject @($qa.observations) -Depth 100 -Compress
}
$uploaded = Invoke-RestMethod "$api/experiments/import" -Method Post -ContentType 'application/json' -Body ($body | ConvertTo-Json -Depth 100 -Compress)
curl.exe -i "$api/experiments/$($uploaded.experiment_id)/trips/$($qa.plan.trip_id)/report"

$body.format = 'csv'
$body.content = ($qa.observations | ForEach-Object {
  [pscustomobject]@{observation_id=$_.observation_id; vehicle_id=$_.vehicle_id; trip_id=$_.trip_id;
    measured_at=$_.measured_at; longitude=$_.position[0]; latitude=$_.position[1];
    speed_kmh=$_.speed_kmh; heading_deg=$_.heading_deg; accuracy_m=$_.accuracy_m}
} | ConvertTo-Csv -NoTypeInformation | Out-String)
$uploadedCsv = Invoke-RestMethod "$api/experiments/import" -Method Post -ContentType 'application/json' -Body ($body | ConvertTo-Json -Depth 100 -Compress)
```

Для точки без `trip_id` укажите все дневные назначения в `assignments`. В неоднозначном окне передайте отдельный факт, например `{"trip_id":"first","active_from":"2025-09-19T08:00:00+05:00","completed_at":"2025-09-19T08:39:00+05:00"}`. Вместо `completed_at` можно передать подтверждённое `active_through`. Без факта в пересекающихся окнах API возвращает `ambiguous`. В контрольном случае точка 08:41 относится к первому рейсу при подтверждённой активности и ко второму после фактического завершения первого.

## Точка подключения WEB

В `frontend/marshrut/components/session.tsx` компонент `SessionProvider` загружает пакет `/api/sim/run` и передаёт его карте и отчётам через `sim-adapter.ts`. Карта и отчёт используют измерения в порядке их модельной доставки. Пауза, темп и перемотка меняют позицию воспроизведения веб-клиента. Сохранённый результат открывается по `run_id`.

Внешний NDJSON проверяется отдельно на `GET /api/v1/experiments/{id}/telemetry?follow=1`. Для серверного сценария без MATH установите `TRANSIT_DISABLE_MATH=1`. Живой NDJSON и SSE относятся к экспериментам `/api/v1`.
