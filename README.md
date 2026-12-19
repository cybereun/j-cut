# J-Cut 🎬

**무음 자동 편집 · AI 자동 자막 · 워터마크 없는** Windows 동영상 편집기

J-Cut 은 오픈소스(Electron + FFmpeg + Whisper)로 만든 데스크톱 영상 편집기입니다.
유튜브/쇼츠/강의 영상처럼 "말하는 영상"을 빠르게 편집하는 데 특히 강합니다.

## 주요 기능

| 기능 | 설명 |
|---|---|
| ✂️ **스마트 컷 (무음 제거)** | 말이 없는 구간을 자동으로 찾아 한 번에 잘라냅니다. 임계값(dB)·최소 길이·앞뒤 여유·잡음 무시를 조절하면 타임라인에 잘릴 구간이 실시간으로 표시됩니다. 임계값 자동 추천. |
| 💬 **AI 자동 자막** | Whisper(tiny/base/small/large‑v3‑turbo)로 한국어 포함 다국어 음성을 자막으로 변환. 인터넷 없이 내 PC에서 실행(최초 1회 모델 다운로드), GPU(WebGPU) 가속. SRT 가져오기/내보내기, 자막 일괄 스타일. |
| 🎞 **멀티트랙 타임라인** | 비디오·오디오·텍스트 트랙 무제한, 드래그 이동/트림, 스냅, 분할, 리플 삭제, 복제, 오디오 분리, 파형·필름스트립 표시, 줌. |
| 🎨 **필터 & 색보정** | 14종 필터 프리셋 + 밝기/대비/채도/색온도/색조/흑백/세피아/흐림/비네팅. 프리뷰와 출력 결과가 동일한 수식으로 처리됩니다. |
| 🔤 **텍스트 & 애니메이션** | 한글 폰트(시스템 폰트 전체), 외곽선, 배경 박스, 그림자, 페이드/팝/슬라이드/타자기 애니메이션. |
| 🧭 **변형 & 속도** | 위치/크기/회전/불투명도, 화면에서 직접 드래그, 0.1x~8x 속도(음정 유지), 페이드 인/아웃. |
| 📐 **화면비** | 16:9, 9:16(쇼츠/릴스), 1:1, 4:5, 4:3, 21:9 |
| 🚀 **내보내기** | MP4(H.264/H.265) 최대 4K·60fps, **NVIDIA/Intel/AMD GPU 하드웨어 인코딩**(실패 시 CPU 자동 대체), MP3/WAV 오디오 추출, 진행률·취소. |
| 💾 **프로젝트** | .jcut 저장/열기, 자동 저장 & 복구, 무제한에 가까운 실행 취소(200단계). |
| 🧩 **코덱 호환** | HEVC/ProRes/MKV 등 미리보기가 어려운 파일은 자동으로 프록시를 만들어 부드럽게 편집하고, 출력은 원본 화질로. |

## 설치 (Windows)

- GitHub Actions 의 **"Windows 설치파일 빌드"** 워크플로를 실행하거나 `v*` 태그를 푸시하면 `J-Cut Setup x.y.z.exe` 가 만들어집니다.
- 직접 빌드:

```bash
npm install
npm run dist:win
```

## 개발

```bash
npm install
npm run dev        # 개발 모드
npm test           # 단위 테스트 + 실제 FFmpeg 렌더 통합 테스트
npm run e2e        # Electron 앱 E2E (npm test, npm run build 후)
```

개발 계획과 진행 상황은 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) 를 참고하세요.

## 단축키

`Space` 재생 · `S`/`Ctrl+B` 분할 · `Del` 삭제 · `Shift+Del` 당겨서 삭제 · `Ctrl+Z/Y` 실행 취소/다시 · `Ctrl+D` 복제 · `←/→` 프레임 이동 · `Shift+←/→` 1초 · `J/K/L` · `Home/End` · `+/-` 줌 · `N` 스냅 · `Ctrl+S` 저장 · `Ctrl+E` 내보내기 · `Ctrl+I` 가져오기

## 사용한 오픈소스

Electron, React, Zustand, Vite, FFmpeg(ffmpeg-static/ffprobe-static), transformers.js + OpenAI Whisper(ONNX). 무음 검출 알고리즘은 auto-editor 의 음량 기반 방식을 참고해 재구현했습니다.

## 라이선스

MIT (번들되는 FFmpeg 바이너리는 GPL — ffmpeg-static 라이선스 참고)
