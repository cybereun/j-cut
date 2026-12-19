# RNNoise 모델

`sh.rnnn` — [GregorR/rnnoise-models](https://github.com/GregorR/rnnoise-models) 의
`somnolent-hogwash-2018-09-01` (신호: 말소리, 잡음: 녹음 환경 잡음).
저장소 설명에 따라 모델 데이터는 저작권 대상이 아닙니다.

FFmpeg `arnndn=m=sh.rnnn` 필터가 사용하며, J-Cut 은 FFmpeg 를 이 폴더를 작업 폴더(cwd)로 실행합니다.
설치판에서는 `resources/rnnoise/` 에 복사됩니다 (electron-builder `extraResources`).
