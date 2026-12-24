# Kokdu · 꼭두

<!-- opendevs-badges:start -->
![Status: Alpha](https://img.shields.io/badge/Status-Alpha-64748b?style=flat)
[![License: MIT](https://img.shields.io/badge/License-MIT-64748b?style=flat)](https://github.com/MosslandOpenDevs/kokdu/blob/main/LICENSE)
<!-- opendevs-badges:end -->

**분리된 그림에 뼈대를 세우고, 숨 쉬고 눈을 깜빡이며 손인사하는 2D 캐릭터를 만듭니다.**

[English](README.md) · **한국어**　|　[빠른 시작](#빠른-시작) · [내 캐릭터로 실행하기](#내-캐릭터로-실행하기) · [웹 연동](#웹-연동) · [검증 결과](#검증-결과) · [라이선스](#라이선스)

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/kokdu.png">
  <img src="docs/assets/kokdu.gif" width="1120" alt="후드 차림 캐릭터의 원화, 분리된 파츠 14개, 본 28개와 메시, 손을 흔들고 고개를 기울이는 실제 재생 모습">
</picture>

Kokdu는 2D 캐릭터 리깅 도구입니다. [Ming-Image 0.2 Design-Layer](https://huggingface.co/inclusionAI/Ming-Image-0.2-Design-Layer)로 분리한 레이어와 원화를 입력하면 관절 위치를 추정하고, 뼈대와 메시를 만들고, 동작과 표정을 붙입니다. 결과는 브라우저에서 바로 열 수 있는 미리보기와 이미지가 내장된 `.skel.json` 파일입니다.

**현재 단계 · 0.1.0 알파 개발 중**<br>
위 그림은 [Hoodie Girl 샘플](samples/hoodie_girl/)을 Kokdu 런타임으로 재생한 모습입니다.

Hoodie Girl 샘플의 레이어는 AI 모델(Ming-Image 0.2 Design-Layer)로 원화에서 분리한 결과입니다.

## 빠른 시작

샘플에는 원화와 분리된 PNG가 들어 있습니다. **Ming 설치, 모델 다운로드, 별도 GPU 없이** 이 예제를 실행할 수 있습니다.

### 1. 설치

Node.js 20.10 이상, pnpm 10.28.0, Python 3.10 이상을 준비합니다. 샘플 재현에는 Python 3.12를 권장합니다. [requirements.txt](requirements.txt)는 Python 버전에 맞춰 패키지 버전을 고정합니다. 브라우저 자동 검사에는 Chrome 또는 Chromium이 필요합니다. 프로젝트 루트에서 실행하세요.

```sh
pnpm install --frozen-lockfile
pnpm build:runtime
python -m pip install -r requirements.txt
```

Python 환경을 분리하려면 설치 전에 `python -m venv .venv`를 실행하세요. PowerShell에서는 `.\.venv\Scripts\Activate.ps1`, macOS와 Linux에서는 `source .venv/bin/activate`로 활성화합니다.

### 2. 파츠와 리그 생성

```sh
python tools/parts.py samples/hoodie_girl results/hoodie_girl
node tools/rig.mjs results/hoodie_girl
```

첫 명령은 원본 해상도의 파츠와 관절 좌표를 만듭니다. 두 번째 명령은 뼈대와 동작을 만들고 각 동작을 검사합니다. 동작 코드만 바꿨다면 `pnpm build:runtime` 후 두 번째 명령만 다시 실행해도 됩니다.

### 3. 미리보기 열기

**`results/hoodie_girl/index.html`을 더블클릭**하세요. 미리보기에는 캐릭터 데이터가 들어 있으므로 같은 폴더에 `skel-runtime.iife.js`만 있으면 열립니다.

1. **손인사**를 누릅니다. 팔을 내리고 다시 숨 쉬는 자세로 돌아오는지 확인합니다.
2. **뼈대**와 **메시**를 켭니다. 가중치 목록에서 `arm_lower_r`을 선택하면 아래팔을 따라 움직이는 영역이 붉게 표시됩니다.
3. **말하기**를 켜고 마우스를 움직여 시선을 바꿉니다. **어두운 배경**에서는 옷과 머리카락 경계를 살펴볼 수 있습니다.
4. **PNG 저장**으로 현재 자세를 저장하거나 **영상 녹화**로 WebM 영상을 만듭니다. 뼈대와 메시가 보이면 캡처에도 포함됩니다.

## 내 캐릭터로 실행하기

원화는 배경이 투명하거나 단색이고, 양팔이 몸통에서 떨어진 정면 전신 그림이 좋습니다. 레이어 분리는 Kokdu 실행 전에 끝내 둡니다. [샘플에 사용한 Ming 명세](samples/hoodie_girl/ming/spec.txt)와 [전체 입력 파일](samples/hoodie_girl/sample.json)을 참고하세요.

```text
local-inputs/my_character/
├── sample.json
├── source.png
└── ming/
    ├── 01_layer.png
    ├── 02_layer.png
    └── ...
```

`sample.json`에서 `name`은 캐릭터 이름, `source`는 원화 파일명, `ming`은 레이어 폴더입니다. **`layers`는 화면 앞쪽에서 뒤쪽 순서로** 적습니다. 각 PNG는 원화와 같은 구도로 정렬되어 있어야 합니다. 해상도는 달라도 됩니다.

미리보기와 캐릭터 JSON에는 `name`에 적은 이름이 그대로 표시됩니다. 저장할 때는 공백과 파일명에 쓸 수 없는 문자를 `_`로 바꿉니다. 예를 들어 `O'Neil 민지`는 `O'Neil_민지.skel.json`으로 저장됩니다. 실제 파일명은 `rig.json`의 `file`에서 확인할 수 있습니다.

| 부위 | `part`에 쓸 이름 | 준비 방법 |
|---|---|---|
| 머리와 몸통 | `head`, `torso` | 관절 추정에 필요한 두 부위를 각각 준비합니다. |
| 팔다리 | `arm`, `leg` | 좌우가 한 장이면 `"split": "lr"`을 씁니다. 이미 나뉜 경우 `arm_l`, `arm_r`, `leg_l`, `leg_r`처럼 적습니다. |
| 얼굴 | `eye`, `brow`, `mouth` | 눈과 입을 독립 레이어로 준비하면 깜빡임과 말하기를 만들 수 있습니다. 두 눈이나 두 눈썹이 한 장이면 `"split": "lr"`을 씁니다. 이미 나뉜 경우 `eye_l`, `eye_r`, `brow_l`, `brow_r`처럼 적습니다. |
| 머리카락과 옷 | `hair_front`, `hair_back`, `skirt` | 앞머리와 뒷머리의 순서를 확인합니다. |
| 배경 | `background` | `"skip": true`로 제작에서 제외합니다. |

아래는 샘플의 `layers` 배열 중 마지막 다섯 항목입니다. `l`과 `r`은 화면에서 보는 좌우 기준입니다.

```json
[
  { "file": "07_layer.png", "part": "arm", "split": "lr" },
  { "file": "08_layer.png", "part": "skirt" },
  { "file": "09_layer.png", "part": "leg", "split": "lr" },
  { "file": "10_layer.png", "part": "hair_back" },
  { "file": "11_layer.png", "part": "background", "skip": true }
]
```

파츠 이름은 좌우 분리 후에도 고유해야 합니다. 예를 들어 `arm`에 `"split": "lr"`을 지정한 뒤 별도의 `arm_l`을 추가하면 중복 오류가 납니다. `head`와 `torso`를 빠뜨리거나 지원하지 않는 부위를 쓰면 파츠 저장 전에 중단합니다.

캐릭터마다 입력과 출력 폴더를 따로 지정합니다. `local-inputs/`와 `results/`는 Git에서 제외됩니다.

```sh
python tools/parts.py local-inputs/my_character results/my_character
node tools/rig.mjs results/my_character
```

## 리깅과 동작

Kokdu는 분리된 레이어의 경계를 참고해 원화에서 보이는 픽셀을 가져옵니다. 다른 부위에 가려진 부분은 Ming 레이어에서 가져와 주변 색에 맞춥니다. 팔다리의 중심선과 폭으로 관절을 추정하고, 팔이나 다리 한 장을 여러 본에 연결해 관절을 따라 휘도록 만듭니다. 머리카락과 치마에는 스프링을 적용합니다.

샘플의 `body` 상태 머신은 `idle`로 시작합니다. 동작 이름을 전달하면 해당 동작을 한 번 재생하고 `idle`로 돌아옵니다.

| 동작 | 길이 | 움직임 |
|---|---:|---|
| `idle` | 2.0초 반복 | 숨을 쉬며 팔과 고개를 가볍게 움직입니다. |
| `wave` | 1.8초 | 어깨를 들면 팔꿈치와 손목이 순서대로 따라와 손을 흔듭니다. |
| `head_tilt` | 1.6초 | 고개를 한쪽으로 기울여 잠시 머물렀다가 돌아옵니다. |
| `cheer` | 1.2초 | 두 팔을 들며 가볍게 뜁니다. |
| `slump` | 1.5초 | 고개와 어깨를 늘어뜨립니다. |
| `flinch` | 0.5초 | 상체와 고개가 짧게 움찔합니다. |

손인사에는 한쪽 위팔 본이 필요합니다. 얼굴과 시선은 몸동작과 별도 레이어에서 재생합니다. 말하기 버튼과 깜빡임 안내는 캐릭터가 해당 동작을 지원할 때만 미리보기에 표시됩니다. 샘플은 말하는 동안 자동 깜빡임을 잠시 멈춥니다.

## 웹 연동

기존 웹 페이지에 붙이려면 `Hoodie_Girl.skel.json`과 `skel-runtime.iife.js`를 함께 둡니다. 아래 예제를 `results/hoodie_girl/demo.html`로 저장하면 손인사 버튼으로 캐릭터를 움직일 수 있습니다.

```html
<!doctype html>
<meta charset="utf-8">
<title>Kokdu</title>
<canvas id="actor" style="display:block; width:320px; height:420px"></canvas>
<button id="wave" disabled>손인사</button>
<script src="./skel-runtime.iife.js"></script>
<script type="module">
  const canvas = document.querySelector('#actor');
  const button = document.querySelector('#wave');
  const player = await SkelRuntime.Player.load(canvas, './Hoodie_Girl.skel.json', {
    stateMachine: 'body',
    origin: { x: canvas.clientWidth / 2, y: canvas.clientHeight / 2 }
  });
  const { width, height } = player.data.parts.source;
  player.scale = 0.94 * Math.min(canvas.clientWidth / width, canvas.clientHeight / height);
  button.disabled = !player.animations.includes('wave');
  button.onclick = () => player.fire('wave');
</script>
```

이 예제는 JSON을 따로 불러옵니다. 프로젝트 루트에서 로컬 서버를 실행하고 [데모 페이지](http://127.0.0.1:8000/demo.html)를 여세요.

```sh
python -m http.server 8000 --bind 127.0.0.1 --directory results/hoodie_girl
```

| 호출 | 동작 |
|---|---|
| `player.fire('head_tilt')` | 고개를 기울입니다. |
| `player.fire('talk')` / `player.fire('quiet')` | 말하기를 시작하거나 멈춥니다. |
| `player.stateMachine('body').set('look', 0.5)` | 시선을 조절합니다. 왼쪽은 −1, 정면은 0, 오른쪽은 1입니다. |
| `player.pause()` / `player.resume()` | 재생을 멈추거나 이어갑니다. |
| `player.dispose()` | 페이지에서 캐릭터를 제거할 때 재생 루프를 정리합니다. |

기본 렌더러는 Canvas2D입니다. [Player](src/runtime/player.ts) 옵션에 `renderer: 'webgl'`을 지정하거나 [PixiJS v8 어댑터](src/runtime/pixi.ts)를 사용할 수 있습니다.

## 결과 파일과 검사

샘플의 출력 폴더는 `results/hoodie_girl/`입니다. 브라우저 보고서와 캡처는 아래 자동 검사를 실행하면 생성됩니다.

| 파일 | 확인할 내용 |
|---|---|
| `parts/*.png`, `parts.json` | 파츠별 이미지, 가려진 면적, 관절 좌표, 원화와의 차이 |
| `*.skel.json`, `rig.json` | 재생할 캐릭터와 뼈대·동작·검사 결과 요약 |
| `index.html`, `skel-runtime.iife.js` | 로컬 미리보기와 웹 런타임 |
| `checks/parts_sheet.png`, `checks/joints.png`, `checks/rig.png` | 분리된 부위, 관절 위치, 메시와 본 |
| `checks/reassembled.png`, `checks/setup.png`, `checks/difference_x8.png` | 파츠 재조립, 리깅 후 기본 자세, 원화와의 차이를 8배로 강조한 그림 |
| `checks/motion_*.png`, `checks/frames_body.png`, `checks/frames_face.png` | 동작별 중간 자세와 얼굴 변화 |
| `checks/browser.json`, `checks/browser_*.png` | 버튼 동작, 대기 자세 복귀, 리깅 표시와 캡처 결과 |

### 검사 실행

리그 구조 검사가 실패하면 `rig.json`의 `validation.errors`에 원인을 기록하고 종료 코드 1을 반환합니다. 기존 미리보기는 갱신하지 않습니다. 메시 뒤집힘이나 빈 프레임 등 동작 검사 실패는 기본적으로 경고로 표시합니다. 자동 검증에서 동작 오류도 실패로 처리하려면 파츠 생성 후 아래 명령을 사용하세요.

```sh
node tools/rig.mjs --strict results/hoodie_girl
```

런타임과 파츠 생성 코드는 프로젝트 루트에서 각각 다음 명령으로 검사합니다.

```sh
pnpm typecheck
pnpm test
python -B -m unittest discover -s tests -p "test_*.py"
```

`pnpm test`는 런타임을 다시 빌드하고 [테스트 모음](tests/)을 실행합니다. 캐릭터 생성과 브라우저 검사는 따로 실행합니다. 먼저 샘플을 생성한 뒤 아래에서 설치된 Node.js에 맞는 명령 **하나**를 실행하세요.

**Node.js 22 이상**

```sh
node tools/browser-check.mjs results/hoodie_girl
```

**Node.js 20(20.10 이상)**에서는 [WebSocket 옵션](https://nodejs.org/api/globals.html#class-websocket)을 사용합니다.

```sh
node --experimental-websocket tools/browser-check.mjs results/hoodie_girl
```

Chrome을 찾지 못하면 `CHROME` 환경 변수에 브라우저 실행 파일 경로를 지정하세요. 검사할 때마다 Chrome이 사용 가능한 로컬 포트를 선택합니다. 캡처 파일은 임시 프로필에 저장했다가 검사 후 정리하며, 보고서와 스크린샷은 `checks/`에 남습니다. `browser.json`은 표정과 시선의 실제 상태, 반투명 레이어 한 장과 두 장의 WebGL 합성 결과를 기록합니다. WebGL을 사용할 수 없으면 해당 항목은 `skipped`로 표시합니다.

### 검증 결과

2026년 12월 18일 Windows에서 기존 설치 폴더와 빌드 결과를 제외하고 새로 설치해 확인했습니다. Node.js 20.19.5, pnpm 10.28.0, Python 3.12.6을 사용했습니다.

| 항목 | Hoodie Girl 실행 결과 |
|---|---|
| 타입 검사와 자동 테스트 | 타입 검사 통과, Node.js 20.19.5·22.11.0·24.15.0에서 각각 87개 통과, Python 3.12.6에서 2개 통과 |
| 입력 | 원화 896 × 1200, Ming 레이어 448 × 592, 배경 포함 11장 |
| 리그 | 파츠 14개, 본 28개, 메시 7개, 스프링 6개 |
| 원화 재조립 | 채널당 평균 절대 오차 0.39 / 255 |
| 동작 검사 | 몸동작 6종을 각 30프레임씩 검사해 메시 뒤집힘·찌그러짐·빈 프레임 0건 |
| 브라우저 | 동작 버튼 5개 모두 대기 자세 복귀, 말하기·시선 제어, 뼈대·메시 표시, PNG·WebM 캡처와 WebGL 반투명 합성 통과 |
| 재현성 | 같은 환경에서 두 번 생성한 파츠, 캐릭터 JSON, 미리보기 HTML, 런타임 등 34개 파일이 바이트 단위로 일치 |

새 캐릭터에서는 `rig.json`의 `validation.ok`와 각 `motion.<동작>.passed`를 먼저 확인하세요. 수치 검사를 통과해도 어깨와 소매 사이가 벌어지거나 턱에 옷깃 픽셀이 남을 수 있습니다. 손을 가장 높이 든 자세와 고개를 기울인 자세를 밝은 배경과 어두운 배경에서 확인하세요.

### 문제가 생기면

- **런타임을 찾을 수 없을 때** 프로젝트 루트에서 `pnpm build:runtime`을 실행해 `dist-runtime/`을 생성합니다.
- **관절 위치가 어긋날 때** `checks/joints.png`와 `checks/parts_sheet.png`를 비교합니다. 좌우 구분이나 레이어 순서를 고쳤다면 파츠 생성부터 다시 실행합니다.
- **다른 폴더로 옮긴 미리보기가 비어 있을 때** `index.html`과 같은 폴더에 `skel-runtime.iife.js`가 있는지 확인합니다. 별도 JSON을 읽는 `demo.html`은 로컬 서버에서 엽니다.

## 현재 한계

- 전신 정면 그림 한 종에서만 검증했습니다. 팔다리가 겹치거나 옆을 보는 자세, 상반신만 있는 그림은 관절 추정이 부정확할 수 있습니다.
- 레이어와 부위의 짝은 사람이 지정합니다. 눈 깜빡임은 눈 이미지를 세로로 눌러 표현하며, 고개를 기울일 때 턱과 옷깃 사이에 1~2픽셀의 잔여물이 보일 수 있습니다.

## 코드 안내

| 위치 | 역할 |
|---|---|
| [tools](tools/) | [파츠 생성](tools/parts.py), [뼈대 배치](tools/rig.mjs), [메시 연결과 동작 생성](tools/puppet.mjs), [동작 검사](tools/motion-audit.mjs), [미리보기 생성](tools/preview.mjs), [화면](tools/player.html) |
| [src/core](src/core/) | 본, 메시, 가중치, 물리와 [Skel 파일 형식](src/core/types.ts) |
| [src/core/character](src/core/character/) | [동작 프리셋](src/core/character/motions.ts), [표정과 시선](src/core/character/expressions.ts), [반응](src/core/character/reactions.ts) |
| [src/runtime](src/runtime/) | [재생](src/runtime/playback.ts), [표정 제어](src/runtime/expressionControls.ts), [상태 전환](src/runtime/stateMachine.ts), [Canvas2D·WebGL](src/runtime/player.ts), [PixiJS](src/runtime/pixi.ts) |
| [samples](samples/) | 입력 예제와 런타임 테스트용 캐릭터 |

새 동작에는 `wave`, `head_tilt`처럼 자세나 움직임을 직접 설명하는 이름을 씁니다.

## 라이선스

Kokdu 코드와 웹 런타임(`@kokdu/runtime`)에는 [MIT 라이선스](LICENSE)가 적용됩니다.

Hoodie Girl 샘플의 원화와 11개 레이어 분리 명세는 inclusionAI가 MIT 라이선스로 공개한 [Ming-Image](https://github.com/inclusionAI/Ming-Image) 저장소의 예제입니다. 레이어 그림 11장은 그 원화를 Ming-Image 0.2 Design-Layer로 분리한 결과입니다. [원본 고지](samples/hoodie_girl/LICENSE)는 샘플 폴더에 함께 들어 있습니다.

---

작성 방식: **AI 보조 · 사람 검토** · [AI 생성 콘텐츠 표시 정책 v1.0](https://github.com/mossland/Disclosure-and-Materials/blob/main/disclosures/2026/2026-09-16_ai-content-labelling-policy.md)
