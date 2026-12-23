# dsh-pi-agent

**Русский** | [中文](README.zh.md) | [English](README.en.md)

> **Это порт.** Оригинальный плагин от [@Micheleww](https://github.com/Micheleww)
> ([Micheleww/dsh-pi-agent](https://github.com/Micheleww/dsh-pi-agent)) был рассчитан на DSH
> 0.1.0-rc.7. Этот репозиторий — тот же плагин, портированный на **DSH 0.3.x** (проверено на 0.3.0-rc.2 и 0.3.0-rc.5), с
> маршрутизацией по пресетам (mode-aware), исправлением запуска в Windows и
> регистрацией пресета без гонки при старте, надёжной привязкой
> inbox/персистентности и закоммиченной `dist/`, чтобы установка из `git`
> работала из коробки. Полная сводка изменений — в [CHANGES.md](CHANGES.md).

Запускайте [Pi coding agent](https://github.com/earendil-works/pi) ([`@earendil-works/pi-coding-agent`](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)) как agent loop внутри [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) ([`@deepseek-ai/dsh`](https://www.npmjs.com/package/@deepseek-ai/dsh)): это плагин DSH `Agent`, который управляет дочерним процессом `pi --mode rpc` в headless-режиме, так что фронтенд DSH — журнал сессии, хуки, пресеты, веб-UI — работает без изменений.

По умолчанию плагин **учитывает режим (mode-aware)**: он добавляет в список выбора пресетов агента пункт **Режим PI** / `pi` и направляет в дочерний Pi только сессии, созданные под этим пресетом. Сессии в Standard / PTC / Minimal / Creator сохраняют нативный `agent-loop` DSH. Старый режим «Pi для всего» по-прежнему доступен через `modeAware: false`.

> **Ищете что-то из этого?**
> - *«Как использовать pi внутри DeepSeek Harness / DSH?»* — вы попали по адресу.
> - *«Заменить agent-loop DSH на цикл pi coding agent?»* — используйте `modeAware: false` и отключите нативную строку `agent-loop` или выбирайте **Режим PI** для конкретной сессии.
> - *«Запустить pi с веб-UI / браузерным фронтендом?»* — dsh-pi-agent + официальное веб-приложение DSH дают pi полный веб-интерфейс: персистентность сессий, хуки, пресеты, выбор модели.
> - *«Использовать минимальный чистый промпт внутри DSH?»* — движок pi сохраняет свой системный промпт (~300 токенов) и четыре инструмента; сборка промпта DSH вообще не доходит до модели. Ноль внедрения в промпт.
> - *«Субагенты Claude Code / Codex внутри DSH?»* — DSH уже поддерживает их нативно; этот плагин добавляет pi как вариант движка тем же способом.

```
Фронтенд DSH (сессии, хуки, пресеты, персистентность SQLite, веб-UI)
        │
dsh-pi-agent  (этот плагин: AgentFactory + трансляция событий + передача истории)
        │  spawn + JSONL через stdio
        │  команды: set_model / prompt / steer / abort
        ▼
pi --mode rpc --session <пересобранная-история>   (agent loop Pi, без изменений)
```

При каждом create/resume плагин пересобирает файл сессии Pi из долговечного журнала событий DSH и запускает дочерний процесс с `--session`, поэтому контекстное окно ребёнка уже содержит всю переписку — включая ходы, выполненные под собственным циклом DSH до переключения (см. [Передача сессии на лету](#передача-сессии-на-лету)).

## Почему

Pi — минималистичный harness: системный промпт ~300 токенов, четыре инструмента (`read`/`bash`/`edit`/`write`) и ноль внедрений посреди сессии. DSH ([DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)) — платформенная основа на плагинах: долговечные сессии, политики, цепочки согласований и полноценный реестр сборки промпта.

Этот плагин даёт и то и другое сразу: **инженерную оболочку DSH вокруг чистого движка Pi.** Когда сессия работает на движке Pi, модель видит ровно то же, что при запуске `pi` напрямую в том же рабочем каталоге — никаких дополнительных секций промпта, лишних инструментов или скрытых напоминаний. Сборка промпта DSH (`dsh-system-prompt`) и набор инструментов DSH полностью обходятся для сессий, которыми управляет фабрика Pi.

Это ещё и чистый A/B-эксперимент: тот же фронтенд, тот же формат сессии — переключитесь на **Режим PI** (или отключите плагин), чтобы сравнить нативный цикл DSH с «голым» циклом Pi.

## Что меняется, а что нет

| Слой | Поведение |
| --- | --- |
| Системный промпт / инструменты / контекст | **Без изменений** — идентично запуску `pi` в том же каталоге (контекстные файлы вроде `AGENTS.md` загружает сам Pi) |
| Маршрутизация моделей | `set_model` на сессию; запрошенная модель делегированного субагента важнее значения фабрики по умолчанию |
| Вмешательство (steering) | DSH `send(..., 'next-turn' \| 'next-step')` отображается в Pi `steer` — можно вставлять указания посреди выполнения |
| Персистентность сессий | События сессий DSH остаются единственным долговечным источником истины; файл сессии Pi пересобирается из них при каждом create/resume, чтобы дочерний процесс стартовал с полной историей |
| Согласования / разрешения | Действует локальная модель доверия Pi — вызовы инструментов Pi не проходят через цепочку согласований DSH |
| Откат | Отключите пресет/строку плагина `pi`, и собственный `dsh-agent-loop` DSH снова активируется сразу же |
| Вложения | Вставленные скриншоты и изображения от инструментов доходят до Pi реальными пикселями: блоки `image` читаются через сервис вложений DSH (`ctx.attachments.readImage`) и отправляются как base64-части `images` в `prompt`/`steer`, а при пересборке файла сессии преобразуются в блоки `image` |

## Передача сессии на лету

Сессии не обязательно родиться под Pi, чтобы ею управлял Pi. Если сессия уже выполнила ходы под собственным циклом DSH (или под более ранним дочерним процессом Pi), возобновление через этот плагин подхватывает разговор с того места, где он остановился: журнал событий DSH (`user/message`, `assistant/message`, `tool/call`, `tool/result`) преобразуется в файл сессии Pi, и новый дочерний процесс загружает его с `--session`, так что полная история — включая более ранние нативные ходы DSH — попадает в его контекстное окно.

- DSH остаётся единственным источником истины; файл Pi — лишь пересобранный снимок, который заново генерируется при каждом create/resume (без расхождений и дублирования).
- Блоки сообщений DSH отображаются нативно: `text` → `text`, `reasoning` → `thinking`, `tool-call` → `toolCall` (аргументы разбираются заново), `tool/result` → `toolResult` (имя инструмента восстанавливается из журнала вызовов), `image` → `image` (байты читаются через подключённый сервис вложений, см. ниже).
- Файлы сессий сохраняются в `~/.dsh/pi-sessions/<session-id>.jsonl` для аудита.

```
Стандартный режим DSH:  ход 1 ── ход 2 ── ход 3        (нативный цикл)
                                        │
      resume через этот плагин ─────────┘  пересборка сессии Pi из журнала DSH
                                        ▼
Режим Pi:               [история загружена] ── ход 4 ── …  (цикл Pi, полный контекст)
```

## Субагенты на Pi

Настраивается отдельно от основного цикла: плагин-провайдер — это своя строка профиля, и два движка переключаются независимо — основной цикл `pi` с нативными субагентами, нативный основной цикл с субагентами `pi`, или оба на `pi`.

```yaml
# Делегирование субагентов на движок Pi (независимо от строки основного цикла):
- insert:
    - id: subagent-pi
      name: 'dsh-pi-agent/subagent'
      config:
        providerName: pi
        piPath: 'pi'                  # по умолчанию поиск в PATH
        model: 'provider/model'      # опустите, чтобы использовать модель pi по умолчанию
        timeoutMs: 600000

    - id: tool-subagent
      name: '@deepseek-ai/dsh-tool-subagent'
      config:
        provider: pi                  # 'spawn'/'fork' для нативных дочерних агентов DSH
        toolName: subagent
        backgroundMode: one-shot
        maxDepth: 'provider-managed'
```

Каждое делегирование запускает новый `pi -p <задача>` в рабочем каталоге родительской сессии: чистый системный промпт Pi, его собственные инструменты, его собственный поиск `AGENTS.md`. Из родительского разговора, персоны или набора инструментов через границу процесса ничего не передаётся — `inheritsParentContext: false`, ноль пересечений промптов.

## Требования

- Node.js ≥ 20
- [`pi`](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) (`npm i -g @earendil-works/pi-coding-agent`) в `PATH` (или укажите `piPath`)
- [DSH](https://www.npmjs.com/package/@deepseek-ai/dsh) **0.3.x** (`@deepseek-ai/cordis` 4.2, `dsh-agent`, `dsh-llm`, `dsh-session`, `dsh-session-data`, `dsh-scope`, `dsh-subagent`, `dsh-session-persistence` 0.3.x) с профилем, предоставляющим `sessions`, `sessionData`, `agents` (стандартная сборка фронтенда)
- Peer-зависимости: `@deepseek-ai/cordis`, `@deepseek-ai/dsh-agent`, `@deepseek-ai/dsh-llm`, `@deepseek-ai/dsh-scope`, `@deepseek-ai/dsh-session`, `@deepseek-ai/dsh-session-data`

## Установка

`dsh-pi-agent` 0.3.x рассчитан на **DSH 0.3.x** (проверено на 0.3.0-rc.5; пакеты
`@deepseek-ai/dsh-agent` /
`dsh-llm` / `dsh-session` / `dsh-session-data` / `dsh-scope` / `dsh-subagent`
0.3.x). Линейка 0.2.x была рассчитана на DSH 0.2.2-rc.3; линейка 0.1.x — на DSH
0.1.0-rc.7 и не загружается на 0.2.x/0.3.x (`sessionData` владеет дескрипторами
персистентности, `AgentFactory` получил `createFromData`, а реестр `agentPresets`
управляет выбором режима).

Пакет поставляет манифест `dsh.bundle` (`cordis.patch.yml` в корне) и
предсобранную `dist/`, поэтому для установки не нужно ни править профиль, ни
собирать локально:

```bash
dsh plugin --profile <name> add dsh-pi-agent@0.3.1
# или напрямую из GitHub:
dsh plugin --profile <name> add github:sozercaniekosmosa/dsh-pi-agent#b34573d
```

Патч бандла вставляет mode-aware строку `pi-agent` и добавляет пресет **Режим PI**
в список выбора. Если в профиле уже есть ручной блок `- insert:` для `pi-agent`
в его собственном `cordis.patch.yml`, сначала удалите его — два insert'а
смонтируют две фабрики Pi.

> **Важно про пресет по умолчанию.** Не задавайте в `agent-preset-registry`
> `selectedDefault: pi`, если плагин может быть отключён или удалён: без
> зарегистрированного пресета `pi` DSH не сможет создавать новые сессии.
> Надёжнее оставить стандартный пресет по умолчанию и выбирать **Режим PI** в
> списке режимов. В `0.3.1` плагин регистрирует пресет даже если сервис
> `agentPresets` появляется позже `agentLoop`, но это не спасает от удаления
> самого плагина при сохранённом `selectedDefault: pi`.

Чтобы зафиксировать снимок вместо верхушки `main`, укажите коммит:
`github:sozercaniekosmosa/dsh-pi-agent#<sha>`.

Сборка из исходников нужна только для разработки:

```bash
npm install                 # devDependencies — это пакеты типов DSH 0.3.x
npm run build               # -> dist/ (закоммичена, это обновление)
npm pack                    # -> dsh-pi-agent-<version>.tgz
```

Самостоятельно собранный tarball устанавливается так же:

```bash
dsh plugin --profile <name> add "file:/absolute/path/dsh-pi-agent-0.3.1.tgz"
```

### Ручное монтирование на DSH 0.3.x

Патч бандла выше покрывает развёртывание mode-aware по умолчанию. Ручное
монтирование тоже поддерживается — `ctx.agents.setFactory` принимает ровно
**одну** фабрику, поэтому ручное развёртывание — это либо mode-aware строка
(нативный цикл остаётся включён):

```yaml
- insert:
    - id: pi-agent
      name: dsh-pi-agent
      config:
        piPath: 'pi'
        cwd: '/path/to/project'
        debug: true
        # presetId: 'pi'
        # presetName: 'Режим PI'
        # presetOrder: 5
        # fallbackEngine: 'native'
```

…либо устаревшая замена только на Pi (маршрутизация mode-aware выключена,
нативный цикл отключён):

```yaml
- id: agent-loop
  disabled: true

- insert:
    - id: pi-agent
      name: dsh-pi-agent
      config:
        modeAware: false
        piPath: 'pi'
```

Откат — обратное действие: уберите insert `pi-agent` (и отключение
`agent-loop`, если оно было), затем перезагрузите — нативный цикл снова
зарегистрируется.

### Windows

`pi` устанавливается как обёртка `pi.cmd`. Node не может напрямую `spawn`
`.cmd` (`ENOENT` / `EINVAL`), поэтому плагин запускает его через
`cmd.exe /d /s /c` одной корректно закавыченной командной строкой
(`src/spawn-pi.ts`). Простое `piPath: 'pi'` остаётся без кавычек, чтобы cmd
нашёл `pi.cmd` через `PATHEXT`; абсолютный путь
(например, `C:/Users/<you>/.pi/agent/bin/pi.cmd`) берётся в кавычки как один
токен.

### Диагностика

При `debug: true` каждая RPC-команда/событие, жизненный цикл фабрики и сводка
пересобранной истории дописываются в `<os tmpdir>/dsh-pi-agent.log`
(`%TEMP%\dsh-pi-agent.log` в Windows) и дублируются в stderr.

См. также: в [экосистеме pi](https://github.com/earendil-works/pi) есть [pi-gui](https://github.com/minghinmatthewlam/pi-gui), [pi-hosts](https://github.com/hunvreus/pi-hosts), [pi-zentui](https://www.npmjs.com/package/pi-zentui); DSH нативно подключает [Claude Code](https://www.npmjs.com/package/@deepseek-ai/dsh-subagent-claude-code) и [Codex](https://www.npmjs.com/package/@deepseek-ai/dsh-subagent-codex) как движки субагентов — dsh-pi-agent точно так же добавляет **pi** как движок и вариант цикла.

## Использование

Монтирование в слое патча профиля (`cordis.patch.yml`):

```yaml
# Mode-aware: добавить пресет PI и направлять в Pi только его сессии.
- insert:
    - id: pi-agent
      name: 'dsh-pi-agent'
      config:
        piPath: 'pi'                      # или абсолютный путь
        cwd: '/path/to/your/project'      # запасной рабочий каталог
        model: 'anthropic/claude-sonnet-4-5'  # маршрут provider/model
        presetId: 'pi'
        presetName: 'Режим PI'
        debug: false

# Устаревший режим только Pi: использовать Pi для всех сессий и отключить agent-loop.
# - id: agent-loop
#   disabled: true
# - insert:
#     - id: pi-agent
#       name: 'dsh-pi-agent'
#       config:
#         modeAware: false
#         piPath: 'pi'

# Отключить только плагин: отключите строку pi-agent (и снова включите agent-loop,
# если вы отключали его для устаревшего режима).
```

### Конфигурация

| Ключ | Тип | По умолчанию | Описание |
| --- | --- | --- | --- |
| `piPath` | `string` | `'pi'` | Исполняемый файл Pi; ищется в `PATH` |
| `cwd` | `string` | `process.cwd()` | Запасной рабочий каталог для сессий Pi (собственный `cwd` рабочего пространства сессии важнее) |
| `model` | `string` | — | Маршрут модели Pi (`provider/model`); выбор модели самой сессией важнее |
| `debug` | `boolean` | `false` | Дописывать протокольную диагностику в `<os tmpdir>/dsh-pi-agent.log` |
| `modeAware` | `boolean` | `true` | Направлять в Pi только пресет `pi`; `false` = Pi для каждой сессии |
| `presetId` | `string` | `'pi'` | Id пресета, добавляемого в реестр пресетов агента |
| `presetName` | `string` | `'Режим PI'` | Отображаемое имя пресета в выборе режима |
| `presetDescription` | `string` | встроенное | Описание пресета, показываемое в выборе |
| `presetOrder` | `number` | `5` | Порядок сортировки пресета |
| `registerPreset` | `boolean` | `true` | Добавлять пресет в список выбора |
| `fallbackEngine` | `'native' \| 'pi'` | `'native'` | Движок для сессий без указанного пресета |

## Отладка

Установите `debug: true` (или смонтируйте с `logger`): каждая RPC-команда, событие, завершение дочернего процесса и шаг жизненного цикла фабрики дописываются в `<os tmpdir>/dsh-pi-agent.log`. Собственный stderr Pi перенаправляется в тот же лог.

## Лицензия

MIT
