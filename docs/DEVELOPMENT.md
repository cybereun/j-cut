# J-Cut 개발 진행 문서

> 목표: CapCut 수준 이상의 **Windows용 데스크톱 동영상 편집기**를 오픈소스 기술로 만든다.
> 핵심 차별점: **무음 구간 자동 편집(점프컷)**, **오프라인 AI 자동 자막(Whisper)**, **WYSIWYG 자막/텍스트**, **워터마크·로그인 없음**.

---

## 1. 오픈소스 조사 결과와 채택 결정

| 분야 | 조사한 오픈소스 | 채택/참고 방식 |
|---|---|---|
| 앱 프레임워크 | Electron, Tauri, Qt(Shotcut), GTK/KDE(Kdenlive) | **Electron** 채택 — Windows 설치파일(NSIS) 생성이 쉽고, Chromium에 H.264/AAC 디코더가 내장되어 프리뷰가 빠름 |
| 미디어 엔진 | FFmpeg, MLT(Shotcut/Kdenlive), ffmpeg.wasm(QCut, ClipForge) | **네이티브 FFmpeg**(`ffmpeg-static`, `ffprobe-static`) — wasm보다 수십 배 빠르고 하드웨어 인코더(NVENC/QSV/AMF) 사용 가능 |
| 편집기 구조 참고 | OpenCut(MIT), QCut, Shotcut, OpenShot | 멀티트랙 타임라인 + 인스펙터 + 미디어 라이브러리 레이아웃, 프로젝트 JSON 저장 방식 참고 |
| 무음 구간 편집 | auto-editor(Public Domain), unsilence(MIT), av_slice(MIT) | **auto-editor의 "오디오 음량 기반" 알고리즘**을 TypeScript로 재구현 (임계값 dB, 최소 무음 길이, 앞뒤 여유(margin)) |
| 자동 자막 | OpenAI Whisper, whisper.cpp(MIT), transformers.js(Apache-2.0) | **transformers.js + Whisper ONNX 모델** — 별도 설치 없이 앱 안에서 오프라인 실행(최초 1회 모델 다운로드), WebGPU 가속 + WASM 대체 |
| 상태 관리 | Redux, Zustand | **Zustand** + 자체 Undo/Redo 히스토리 |
| 장면 전환 | FFmpeg `xfade`(LGPL), OpenShot/Kdenlive 전환 | **FFmpeg xfade** 로 내보내고, 프리뷰는 `vf_xfade.c` 의 수식(디졸브·검정/흰색 페이드·와이프·슬라이드·원형·시계 방향)을 캔버스로 그대로 재현 |
| 목소리 잡음 제거 | RNNoise(BSD), rnnoise-models(GregorR, 저작권 없음), FFmpeg `afftdn`/`arnndn` | **FFmpeg afftdn**(약·보통·강) + **arnndn + RNNoise 말소리 모델**(AI) — 별도 설치 없이 오프라인 |
| AI 배경 제거 | MODNet(Apache-2.0), RMBG(비상업), BiRefNet, MediaPipe Selfie | **MODNet(`Xenova/modnet`) + transformers.js** — 상업 이용 가능한 라이선스, 인물 매팅에 특화. 결과를 흑백 매트 영상으로 저장해 프리뷰(`luminanceToAlpha`)와 내보내기(`alphamerge`)에 공용 |

참고 링크: QCut(github.com/quriosity-agent/qcut), OpenCut, Shotcut(shotcut.org), auto-editor(github.com/WyattBlue/auto-editor), unsilence(github.com/lagmoellertim/unsilence), transformers.js(huggingface.co/docs/transformers.js)

---

## 2. 아키텍처

```
┌────────────────────────── Electron ──────────────────────────┐
│ Main process (electron/*.cjs)                                │
│  - app:// 프로토콜: UI 파일 제공 (보안 컨텍스트, 모델 캐시용)     │
│  - media:// 프로토콜: 로컬 미디어 스트리밍 (Range 요청 지원)      │
│  - FFmpeg 서비스: probe / 썸네일 / 오디오 레벨 분석 / PCM 추출   │
│                  / 프록시 생성 / 내보내기 실행(진행률·취소)       │
│  - 파일 대화상자, 프로젝트 저장/열기                             │
├──────────────────────── preload (contextBridge) ─────────────┤
│ Renderer (React + TypeScript, src/)                          │
│  core/   : 순수 로직 (테스트 대상)                             │
│    timeline.ts   클립 분할/트림/리플 삭제/스냅/무음 적용        │
│    silence.ts    음량 → 무음 구간 검출 (auto-editor 방식)       │
│    srt.ts        SRT 파싱/생성                                │
│    exportGraph.ts 타임라인 → FFmpeg filter_complex 생성        │
│    effects.ts    필터/효과 프리셋 → CSS·FFmpeg 매핑             │
│  store/  : Zustand 상태 + Undo/Redo                           │
│  components/ : 미디어, 프리뷰(캔버스 합성), 타임라인, 인스펙터,   │
│                무음 편집, 자막, 내보내기                       │
│  workers/whisper.worker.ts : AI 자막 (transformers.js)        │
│  workers/matte.worker.ts   : AI 배경 제거 (MODNet)            │
│  core/transitions.ts : 장면 전환 목록·규칙·프리뷰 합성(xfade 수식) │
│  core/audioFx.ts     : 잡음 제거·보이스 필터                    │
└──────────────────────────────────────────────────────────────┘
```

### 핵심 설계 결정
1. **프리뷰 = Canvas 합성**: 트랙별 `<video>`를 현재 시간에 맞춰 동기화하고 캔버스에 아래 트랙→위 트랙 순으로 그림. 필터는 Canvas `filter`(CSS 필터)로 실시간 적용.
2. **내보내기 = FFmpeg filter_complex**: 같은 프로젝트 모델을 FFmpeg 그래프로 변환
   (trim → setpts(속도) → scale/rotate → eq/hue/boxblur(효과) → fade(알파) → overlay(enable=between)).
3. **텍스트·자막 = WYSIWYG PNG 렌더링**: 프리뷰와 같은 캔버스 렌더러로 투명 PNG를 만들어 FFmpeg에서 overlay.
   → 한글 폰트, 외곽선, 배경 박스 등이 프리뷰와 **완전히 동일**하게 출력됨 (drawtext/ASS 폰트 문제 회피).
4. **오디오 레벨 1회 분석**: 10ms 단위 RMS(dB) 배열을 메인 프로세스에서 스트리밍 계산 → 파형 표시 + 무음 검출에 공용. 슬라이더를 움직이면 즉시 재계산.
5. **코덱 호환**: Chromium이 재생 못 하는 코덱(HEVC, ProRes 등)은 자동으로 H.264 **프록시**를 생성해 프리뷰에 사용하고, 내보내기는 원본으로.

---

## 3. 기능 목록 & 진행 상황

### Phase 0 — 기반
- [x] 오픈소스 조사 및 기술 선정
- [x] 개발 진행 문서 작성 (이 문서)
- [x] Electron + Vite + React + TS 프로젝트 구성
- [x] app:// / media:// 프로토콜, preload API

### Phase 1 — 코어 로직 (단위 테스트 포함)
- [x] 타임라인 모델 (트랙/클립/텍스트), 분할·트림·이동·삭제·리플 삭제
- [x] 무음 구간 검출 알고리즘 + 타임라인 적용(점프컷)
- [x] SRT 가져오기/내보내기
- [x] FFmpeg 내보내기 그래프 빌더
- [x] 효과/필터 프리셋 매핑 (CSS ↔ FFmpeg)

### Phase 2 — 편집기 UI (한국어)
- [x] 미디어 라이브러리 (가져오기, 드래그&드롭, 썸네일, 메타데이터)
- [x] 프리뷰 플레이어 (캔버스 합성, 재생/일시정지, 화면비 9:16 / 16:9 / 1:1 / 4:5)
- [x] 멀티트랙 타임라인 (줌, 스냅, 드래그 이동, 가장자리 트림, 파형, 플레이헤드)
- [x] 인스펙터 (위치/크기/회전/불투명도, 속도, 볼륨, 페이드, 필터, 효과)
- [x] 텍스트/타이틀 추가 및 스타일 (폰트, 크기, 색상, 외곽선, 배경)
- [x] 단축키 (Space, S 분할, Delete, Shift+Delete 리플 삭제, Ctrl+Z/Y, ←/→, Home/End, +/-)
- [x] Undo / Redo, 프로젝트 저장/열기(.jcut), 자동 저장

### Phase 3 — 스마트 기능
- [x] 무음 구간 자동 편집 (임계값/최소 길이/여유 조절, 실시간 미리보기 하이라이트, 한 번에 적용)
- [x] AI 자동 자막 (Whisper tiny/base/small 선택, 한국어 포함 다국어, 자막 편집 목록)
- [x] 자막 스타일 일괄 적용, SRT 내보내기/가져오기

### Phase 4 — 내보내기
- [x] MP4(H.264/AAC) 내보내기, 해상도/FPS/화질 프리셋
- [x] 하드웨어 인코더 선택 (NVIDIA NVENC / Intel QSV / AMD AMF, 실패 시 CPU 자동 대체)
- [x] 진행률 표시 및 취소
- [x] 오디오만 내보내기 (MP3/WAV)

### Phase 5 — 배포
- [x] electron-builder Windows NSIS 설치파일 설정
- [x] GitHub Actions: windows-latest에서 설치파일 자동 빌드 (태그/수동 실행)

### Phase 6 — 키프레임 애니메이션
- [x] 위치(X/Y)·크기·회전·불투명도 키프레임, 보간 5종(일정/부드럽게/천천히 시작/천천히 끝/멈춤)
- [x] 인스펙터 키프레임 바(추가·삭제·이전/다음 이동·보간 선택·모두 삭제), 키프레임이 있으면 값 변경 시 자동 키프레임
- [x] 미리보기 화면 드래그로 키프레임 생성, 타임라인 클립 위 ◆ 표시(클릭 시 이동)
- [x] 분할·트림·속도 변경·무음 컷 후에도 애니메이션 위치 유지
- [x] 내보내기: 영상/이미지는 FFmpeg `perspective`(프레임별 꼭짓점 수식) + `geq`(불투명도), 텍스트는 프레임 단위 PNG 로 렌더 — 프리뷰와 같은 보간식

### Phase 7 — 장면 전환 · 목소리 잡음 제거 · AI 배경 제거
- [x] 장면 전환 14종 (디졸브, 검정 페이드, 화이트 플래시, 와이프 4방향, 밀기 4방향, 원형 열기/닫기, 시계 방향)
  - 왼쪽 ‘전환’ 탭: 애니메이션 미리보기 썸네일(마우스 올리면 재생), 길이 설정, 클릭=적용 / 우클릭=모든 컷에 적용
  - 인스펙터 ‘장면 전환’ 섹션(효과·길이·삭제), 타임라인 클립 앞부분에 전환 구간 표시(클릭 시 전환 탭으로)
  - 들어오는 클립에 저장 → 전체 길이 불변. 앞 클립은 끝점 너머 원본으로 이어 재생, 원본이 없으면 마지막 프레임 유지
  - 분할하면 오른쪽 조각은 전환 없음, 무음 컷은 첫 조각만 전환 유지
  - 내보내기: 앞 클립 꼬리를 별도 입력으로 만들어 `xfade`, 프리뷰: 같은 수식으로 레이어 합성 (픽셀 비교 테스트)
- [x] 목소리 잡음 제거 (클립별): 끄기 / 약하게 / 보통 / 강하게(`afftdn`) / AI(`arnndn` + RNNoise 말소리 모델 내장)
  - ‘목소리 선명하게’: 저역 험 컷 + 컴프레서 + 리미터
  - 미리듣기: 원본 전체를 같은 시간축으로 처리한 캐시(userData/audiofx)를 별도 오디오로 재생 — 내보내기와 같은 필터
- [x] AI 배경 제거 (클립별): MODNet 인물 매팅
  - 메인 프로세스가 프레임을 디코드(최대 512px, 30fps) → 워커가 마스크 추론(WebGPU, 안 되면 WASM) → 매트 영상(H.264) 인코드
  - 매트는 미디어에 저장(userData/mattes, 파일 해시 캐시) → 같은 영상의 다른 클립은 재계산 없음
  - 프리뷰: 매트 `<video>` 를 SVG `luminanceToAlpha` 로 알파 마스크, 내보내기: `alphamerge` (키프레임·전환과 함께 동작)
- [x] (함께 수정) 영상 클립의 페이드 인/아웃이 내보내기에도 알파 페이드로 반영되도록 수정 (이전에는 프리뷰에만 적용)

### Phase 8 — 사용자 피드백 반영
- [x] 오른쪽 속성 패널 입력칸이 Windows 세로 스크롤바에 가려지는 문제 (슬라이더 최소 폭 → `minmax(0,1fr)`, 스크롤바 자리 확보, E2E 로 17px 스크롤바 검사)
- [x] 자르기(커트) 도구 모음: 텍스트가 붙은 버튼으로 노출
  - 자르기 도구(B): 클립을 클릭한 위치에서 분할, 빨간 안내선 + 스냅
  - 분할(S), 왼쪽 삭제(Q)·오른쪽 삭제(W): 플레이헤드 기준으로 잘라내고 뒤를 당김
  - 구간 시작(I)·끝(O) 표시 → 구간 삭제(X/Delete): 모든 트랙에서 잘라내고 당김 (잠긴 트랙 제외)
- [x] 무음 컷이 말소리까지 자르던 문제
  - 원인: 고정 기준 −38dB + 자동 기준이 ‘소음과 말소리의 35% 지점’ → 작게 말한 음절·말끝이 무음으로 판정, 8kHz 분석으로 ‘ㅅ·ㅊ’ 같은 고음 자음 누락
  - 수정: 16kHz 분석, 자동 기준 = 소음 바닥 + 최대 12dB(말소리보다 20dB 이상 낮게), 패널을 열면 자동 적용, 50ms 평활화, 앞뒤 여유 기본 0.2초

### 향후 개선 (Backlog)
- [ ] 색보정·볼륨 키프레임
- [ ] 전환 구간 오디오 크로스페이드 옵션 (현재 소리는 바로 이어짐)
- [ ] 배경 제거 매트 다듬기(경계 부드럽게/확장), 사람 외 피사체용 모델(BiRefNet) 선택
- [ ] 스티커/템플릿 라이브러리
- [ ] 다국어 UI

---

## 4. 개발 로그
| 날짜 | 내용 |
|---|---|
| 2026-12-19 | 오픈소스 조사(QCut·OpenCut·Shotcut·auto-editor·unsilence·transformers.js) 및 기술 선정, 이 문서 작성 |
| 2026-12-19 | Electron + Vite + React + TS 구성, app:// · media://(Range 지원) 프로토콜, FFmpeg 서비스 |
| 2026-12-19 | 코어 로직(타임라인 연산, 무음 검출, SRT, 색 행렬 효과, FFmpeg 그래프 빌더) + 단위 테스트 |
| 2026-12-19 | 실제 FFmpeg 렌더 통합 테스트 통과 (무음 컷·오버레이·회전·필터·텍스트 PNG·PCM 추출) |
| 2026-12-19 | 편집기 UI 전체 (미디어/텍스트/자막/무음 컷/필터 패널, 프리뷰, 타임라인, 인스펙터, 내보내기) |
| 2026-12-19 | Electron E2E(가져오기→트림→실행취소→무음 컷→텍스트→분할→재생→내보내기) 통과, 패키징 앱에서 FFmpeg 경로 검증 |
| 2026-12-19 | Windows NSIS 빌드 / CI 워크플로, README |
| 2026-12-19 | 키프레임 애니메이션 (변형 5속성, 보간 5종, 프리뷰·내보내기 일치 검증, E2E 추가) |
| 2026-12-19 | 피드백 반영: 스크롤바에 가려지는 입력칸, 자르기 도구 모음(블레이드·왼쪽/오른쪽 삭제·구간 삭제), 무음 컷 오검출 수정 |
| 2026-12-19 | 장면 전환 14종(xfade 수식을 프리뷰에 재현), 목소리 잡음 제거(afftdn·RNNoise), AI 배경 제거(MODNet 매트 파이프라인), 영상 페이드 내보내기 수정 |

(이후 진행 내역은 이 표에 계속 추가)

### 검증 현황
| 항목 | 상태 |
|---|---|
| 단위 테스트 (타임라인·무음·SRT·효과·자막 분할·키프레임) | ✅ `npm test` |
| 키프레임 내보내기 (실제 렌더 픽셀 검사: 이동·크기·45° 회전·불투명도) | ✅ `tests/render.test.ts` |
| FFmpeg 실제 렌더 (무음 컷 후 출력에 무음 없음, 텍스트 레이어 시간 정확, 길이 오차 < 0.15s) | ✅ `tests/render.test.ts` |
| 장면 전환 내보내기 = 프리뷰 수식 (6종 프레임 픽셀 비교, 앞 클립 마지막 프레임 유지) | ✅ `tests/render.test.ts` |
| 잡음 제거 (보통·AI 모두 잡음 10dB 이상 감소, 보통은 신호 크기 유지) | ✅ `tests/render.test.ts` |
| 배경 제거 파이프라인 (디코드→마스크→매트 인코드→alphamerge 렌더 픽셀) | ✅ `tests/render.test.ts` (마스크는 테스트용) |
| 프리뷰 전환·배경 제거 합성 픽셀, 잡음 제거 미리듣기 처리본 생성 (앱 E2E) | ✅ `npm run e2e` |
| AI 배경 제거 모델(MODNet) 실제 추론 | ⏳ 개발 환경은 모델 서버 차단 — E2E 가 네트워크 가능 시(CI) 사진 1장으로 자동 실행 |
| Electron 앱 E2E (Linux + Xvfb) | ✅ `npm run e2e` |
| 패키징된 앱에서 ffmpeg/ffprobe 실행 (asar.unpacked) | ✅ Linux 패키지로 확인 |
| Windows 에서 단위·FFmpeg 렌더 테스트 | ✅ GitHub Actions windows-latest |
| Windows 설치파일(NSIS) 빌드 | ✅ GitHub Actions 아티팩트 `J-Cut-Windows` (약 160MB) |
| 설치된 앱을 Windows 화면에서 직접 실행 | ⏳ 사용자 확인 필요 (코드 서명 없음 → SmartScreen 경고 시 '추가 정보 → 실행') |
| AI 자동 자막 — 오디오 추출 → 워커 → 모델 로드 호출 | ✅ (개발 환경 네트워크 제한으로 모델 다운로드 단계부터는 미검증) |
| 하드웨어 인코더(NVENC/QSV/AMF) | ⏳ GPU 가 있는 Windows 에서 확인 필요 (실패 시 CPU 자동 재시도 구현) |

---

## 5. 빌드 & 실행

```bash
npm install
npm run dev        # 개발 모드 실행
npm test           # 단위 테스트 + FFmpeg 통합 테스트
npm run dist:win   # Windows 설치파일 생성 (release/ 폴더)
```
