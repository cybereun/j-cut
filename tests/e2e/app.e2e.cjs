// Electron 앱 E2E 테스트 (Playwright 필요)
//   npm test 로 테스트 미디어(tests/.tmp)를 먼저 만든 뒤 실행:  npm run e2e
//   리눅스 CI 에서는 xvfb-run -a npm run e2e
const path = require('path');
const fs = require('fs');
const assert = require('assert');
let playwright;
try { playwright = require('playwright'); } catch { playwright = require('/opt/node-tools/node_modules/playwright'); }
const ROOT = path.join(__dirname, '..', '..');
const TMP = path.join(ROOT, 'tests', '.tmp');
const OUT = path.join(TMP, 'e2e');
fs.mkdirSync(OUT, { recursive: true });

(async () => {
  const app = await playwright._electron.launch({ executablePath: require(path.join(ROOT, 'node_modules/electron')), args: ['--no-sandbox', ROOT], cwd: ROOT });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  await win.waitForSelector('.app');
  const S = () => win.evaluate(() => window.__jcut.store.getState().project);

  // 1. 미디어 가져오기 → 타임라인 추가
  await win.evaluate(async (f) => window.__jcut.actions.importFiles([f], true), path.join(TMP, 'talk.mp4'));
  await win.waitForFunction(() => { const s = window.__jcut.store.getState(); const m = s.project.media[0]; return m && s.runtime[m.id]?.levels; }, null, { timeout: 15000 });
  let p = await S();
  assert.strictEqual(p.clips.length, 1, '클립 1개');
  await win.screenshot({ path: path.join(OUT, '01-imported.png') });

  // 2. 타임라인 드래그 트림 (오른쪽 끝을 60px = 1초 줄이기)
  const vb = await win.locator('.clip.vid').boundingBox();
  await win.mouse.move(vb.x + vb.width - 4, vb.y + 20);
  await win.mouse.down();
  for (let i = 1; i <= 6; i++) await win.mouse.move(vb.x + vb.width - 4 - i * 10, vb.y + 20);
  await win.mouse.up();
  p = await S();
  assert.ok(Math.abs(p.clips[0].duration - 9) < 0.05, '트림 후 9초: ' + p.clips[0].duration);
  await win.keyboard.press('Control+z');
  p = await S();
  assert.ok(Math.abs(p.clips[0].duration - 10) < 0.05, '실행 취소');

  // 3. 무음 컷
  await win.evaluate(() => window.__jcut.store.getState().set({ leftTab: 'silence', selectedId: null }));
  await win.waitForTimeout(500);
  await win.screenshot({ path: path.join(OUT, '02-silence.png') });
  await win.click('text=무음 구간 잘라내기');
  p = await S();
  assert.strictEqual(p.clips.length, 3, '무음 2구간 제거 → 클립 3개');

  // 4. 텍스트 + 필터
  await win.evaluate(() => {
    const s = window.__jcut.store.getState();
    s.set({ time: 0.5 });
    window.__jcut.actions.addText('J-Cut 테스트', { animation: 'pop' });
    s.commit((pp) => ({ ...pp, clips: pp.clips.map((c) => (c.type === 'media' ? { ...c, filters: { ...c.filters, saturation: 1.5 } } : c)) }));
  });

  // 5. 분할 단축키
  await win.evaluate(() => window.__jcut.store.getState().set({ time: 1.0, selectedId: null }));
  await win.keyboard.press('s');
  p = await S();
  assert.ok(p.clips.length >= 5, '분할');
  await win.evaluate(() => window.__jcut.store.getState().set({ selectedId: null }));

  // 5-1. 키프레임: 첫 영상 클립 선택 → 0초에 키프레임 추가 → 0.8초에서 X 값 변경 → 화면 드래그
  await win.evaluate(() => { const s = window.__jcut.store.getState(); const c = s.project.clips.filter((x) => x.type === 'media').sort((a, b) => a.start - b.start)[0]; s.set({ selectedId: c.id, time: c.start, leftTab: 'media' }); });
  await win.waitForTimeout(200);
  await win.click('.kf-toggle');
  await win.evaluate(() => window.__jcut.store.getState().set({ time: 0.8 }));
  await win.waitForTimeout(200);
  const xInput = win.locator('.ctl', { hasText: 'X 위치' }).locator('input.num');
  await xInput.click();
  await xInput.fill('300');
  await xInput.press('Enter');
  let kc = await win.evaluate(() => { const s = window.__jcut.store.getState(); return s.project.clips.find((c) => c.id === s.selectedId).keyframes; });
  assert.strictEqual(kc.length, 2, '키프레임 2개');
  assert.strictEqual(kc[1].transform.x, 300, '0.8초 키프레임 X=300');
  await win.evaluate(() => window.__jcut.store.getState().set({ time: 0.4 }));
  await win.waitForTimeout(300);
  const cb = await win.locator('.preview-stage canvas').boundingBox();
  await win.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2);
  await win.mouse.down();
  await win.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2 + 40, { steps: 4 });
  await win.mouse.up();
  kc = await win.evaluate(() => { const s = window.__jcut.store.getState(); return s.project.clips.find((c) => c.id === s.selectedId).keyframes; });
  assert.strictEqual(kc.length, 3, '화면 드래그로 0.4초 키프레임 추가');
  assert.ok(kc[1].transform.y > 20, '드래그한 Y 반영');
  assert.strictEqual(await win.locator('.clip .kf').count(), 3, '타임라인 키프레임 표시');
  await win.screenshot({ path: path.join(OUT, '02b-keyframes.png') });

  // 5-1b. 오른쪽 속성 패널: Windows 굵은 스크롤바(17px)에서도 입력칸이 가려지지 않아야 한다
  await win.addStyleTag({ content: '::-webkit-scrollbar { width: 17px !important; }' });
  await win.waitForTimeout(200);
  const clipped = await win.evaluate(() => {
    const r = document.querySelector('.right');
    const box = r.getBoundingClientRect();
    const limit = box.left + r.clientWidth; // 스크롤바를 뺀 내용 영역 오른쪽 끝
    return [...r.querySelectorAll('input, select, button')]
      .filter((el) => el.offsetParent && el.getBoundingClientRect().right > limit + 0.5)
      .map((el) => (el.className || el.tagName) + ':' + Math.round(el.getBoundingClientRect().right - limit));
  });
  assert.deepStrictEqual(clipped, [], '스크롤바에 가려진 입력칸 없음');
  await win.screenshot({ path: path.join(OUT, '02d-inspector-scrollbar.png') });

  // 5-2. 목소리 잡음 제거: 칩 클릭 → 미리듣기 처리본 생성 (afftdn, RNNoise)
  for (const mode of ['medium', 'ai']) {
    await win.click(`[data-denoise="${mode}"]`);
    const fx = await win.evaluate(() => { const s = window.__jcut.store.getState(); return s.project.clips.find((c) => c.id === s.selectedId).audioFx; });
    assert.strictEqual(fx.denoise, mode, '잡음 제거 설정: ' + mode);
    const key = mode;
    await win.waitForFunction((k) => { const s = window.__jcut.store.getState(); const m = s.project.media[0]; return !!s.runtime[m.id]?.audioFx?.[k]; }, key, { timeout: 30000 });
  }
  await win.waitForSelector('text=미리듣기에 적용됨');
  await win.screenshot({ path: path.join(OUT, '02c-denoise.png') });

  // 6. 재생
  await win.evaluate(() => window.__jcut.store.getState().set({ time: 0, playing: true }));
  await win.waitForTimeout(1000);
  const t = await win.evaluate(() => window.__jcut.store.getState().time);
  assert.ok(t > 0.6, '재생 진행: ' + t);
  await win.evaluate(() => window.__jcut.store.getState().set({ playing: false }));

  // 7. 내보내기
  const out = path.join(OUT, 'export.mp4');
  const ok = await win.evaluate(async (o) => window.__jcut.actions.runExport({ width: 1280, height: 720, fps: 30, quality: 'low', encoder: 'libx264', format: 'mp4', output: o }), out);
  assert.ok(ok && fs.existsSync(out), '내보내기 결과 파일');
  await win.screenshot({ path: path.join(OUT, '03-final.png') });

  // 7-1. 자르기 도구: 블레이드 클릭 분할, 왼쪽 삭제(Q), 구간 표시(I/O) + 구간 삭제
  await win.evaluate(() => window.__jcut.store.getState().set({ selectedId: null, time: 0 }));
  const before = (await S()).clips.length;
  await win.click('[data-tool="blade"]');
  const lastClip = win.locator('.clip.vid').last();
  const lb = await lastClip.boundingBox();
  await win.mouse.move(lb.x + lb.width / 2, lb.y + 30);
  await win.waitForSelector('.blade-line');
  await win.mouse.click(lb.x + lb.width / 2, lb.y + 30);
  assert.strictEqual((await S()).clips.length, before + 1, '블레이드 클릭으로 분할');
  await win.keyboard.press('v');
  let d0 = await win.evaluate(() => { const p = window.__jcut.store.getState().project; return Math.max(...p.clips.map((c) => c.start + c.duration)); });
  await win.evaluate(() => { const s = window.__jcut.store.getState(); const c = s.project.clips.filter((x) => x.type === 'media').sort((a, b) => a.start - b.start)[0]; s.set({ selectedId: c.id, time: c.start + c.duration / 2 }); });
  const firstDur = await win.evaluate(() => { const s = window.__jcut.store.getState(); return s.project.clips.find((c) => c.id === s.selectedId).duration; });
  await win.click('[data-act="del-left"]');
  let d1 = await win.evaluate(() => { const p = window.__jcut.store.getState().project; return Math.max(...p.clips.filter((c) => c.type === 'media').map((c) => c.start + c.duration)); });
  assert.ok(d1 < d0 - firstDur / 2 + 0.05, `왼쪽 삭제 후 당겨짐: ${d0} → ${d1}`);
  await win.evaluate(() => window.__jcut.store.getState().set({ selectedId: null, time: 1 }));
  await win.keyboard.press('i');
  await win.evaluate(() => window.__jcut.store.getState().set({ time: 2 }));
  await win.keyboard.press('o');
  await win.waitForSelector('.range-mark');
  await win.screenshot({ path: path.join(OUT, '03b-cut-tools.png') });
  await win.click('[data-act="cut-range"]');
  const d2 = await win.evaluate(() => { const p = window.__jcut.store.getState().project; return Math.max(...p.clips.filter((c) => c.type === 'media').map((c) => c.start + c.duration)); });
  assert.ok(Math.abs(d1 - 1 - d2) < 0.02, `구간 1초 삭제: ${d1} → ${d2}`);

  // 8. 장면 전환: 빨강(2초) → 파랑 클립, 전환 탭에서 '왼쪽 와이프' 클릭 → 프리뷰 픽셀 확인
  await win.evaluate(() => window.__jcut.store.getState().commit((pp) => ({ ...pp, clips: [] })));
  await win.evaluate(async (f) => window.__jcut.actions.importFiles(f, true), [path.join(TMP, 'red.mp4'), path.join(TMP, 'blue.mp4')]);
  await win.waitForFunction(() => window.__jcut.store.getState().project.clips.length === 2);
  await win.evaluate(() => {
    const s = window.__jcut.store.getState();
    const b = s.project.clips.find((c) => c.start > 1);
    s.set({ selectedId: b.id, leftTab: 'transition', time: 1 });
  });
  await win.waitForSelector('.tr-item[data-tr="wipeleft"]');
  await win.click('.tr-item[data-tr="wipeleft"]');
  p = await S();
  const tb = p.clips.find((c) => c.start > 1);
  assert.strictEqual(tb.transition && tb.transition.type, 'wipeleft', '전환 적용');
  assert.strictEqual(await win.locator('.clip .trn').count(), 1, '타임라인 전환 표시');
  // 길이 1초로 바꾸고 전환 중간(진행률 0.5)으로 이동
  await win.evaluate(() => { const s = window.__jcut.store.getState(); s.commit((pp) => ({ ...pp, clips: pp.clips.map((c) => (c.transition ? { ...c, transition: { ...c.transition, duration: 1 } } : c)) })); s.set({ time: 2.5, selectedId: null }); });
  const sample = () => win.evaluate(() => {
    const c = document.querySelector('.preview-stage canvas');
    const g = c.getContext('2d');
    const at = (fx, fy) => Array.from(g.getImageData(Math.floor(c.width * fx), Math.floor(c.height * fy), 1, 1).data);
    return { l: at(0.25, 0.5), r: at(0.75, 0.5) };
  });
  let px;
  for (let i = 0; i < 40; i++) {
    await win.waitForTimeout(150);
    px = await sample();
    if (px.l[0] > 200 && px.r[2] > 200) break;
  }
  assert.ok(px.l[0] > 200 && px.l[2] < 60, '와이프 왼쪽 = 앞 클립(빨강, 마지막 프레임 유지): ' + px.l);
  assert.ok(px.r[2] > 200 && px.r[0] < 60, '와이프 오른쪽 = 다음 클립(파랑): ' + px.r);
  await win.screenshot({ path: path.join(OUT, '04-transition.png') });
  // 디졸브: 가운데는 보라색(반반)
  await win.evaluate(() => { const s = window.__jcut.store.getState(); s.commit((pp) => ({ ...pp, clips: pp.clips.map((c) => (c.transition ? { ...c, transition: { type: 'fade', duration: 1 } } : c)) })); });
  await win.waitForTimeout(300);
  px = await sample();
  assert.ok(px.l[0] > 90 && px.l[0] < 170 && px.l[2] > 90 && px.l[2] < 170, '디졸브 중간 = 반반: ' + px.l);

  // 9. 배경 제거 파이프라인: 디코드 → (가짜 마스크: 왼쪽 절반) → 매트 인코드 → 프리뷰 합성
  const red = await win.evaluate(() => window.__jcut.store.getState().project.media.find((m) => m.name === 'red.mp4'));
  const matte = await win.evaluate(async (m) => {
    const api = window.jcut;
    const job = await api.matteStart(m.path, m);
    if (job.cached) return job.cached;
    for (;;) {
      const fr = await api.matteNext(job.id);
      if (!fr) break;
      const mask = new Uint8Array(job.width * job.height);
      for (let y = 0; y < job.height; y++) mask.fill(255, y * job.width, y * job.width + job.width / 2);
      await api.matteWrite(job.id, mask);
    }
    return api.matteFinish(job.id);
  }, red);
  assert.ok(fs.existsSync(matte), '매트 영상 생성');
  await win.evaluate((mp) => {
    const s = window.__jcut.store.getState();
    s.commit((pp) => ({ ...pp, background: '#00ff00', media: pp.media.map((m) => (m.name === 'red.mp4' ? { ...m, mattePath: mp } : m)), clips: pp.clips.map((c) => (c.start < 1 ? { ...c, removeBg: true } : c)) }));
    s.set({ time: 1.0, selectedId: s.project.clips.find((c) => c.start < 1).id, leftTab: 'media' });
  }, matte);
  for (let i = 0; i < 40; i++) {
    await win.waitForTimeout(150);
    px = await sample();
    if (px.l[0] > 200 && px.r[1] > 200) break;
  }
  assert.ok(px.l[0] > 200 && px.l[1] < 60, '매트 흰 부분 = 원본(빨강): ' + px.l);
  assert.ok(px.r[1] > 200 && px.r[0] < 60, '매트 검은 부분 = 배경(초록): ' + px.r);
  await win.waitForSelector('text=배경 제거 켜짐');
  await win.screenshot({ path: path.join(OUT, '05-bg-removed.png') });

  // 10. (네트워크가 되면) 실제 AI 모델(MODNet)로 사진 배경 제거
  const online = await win.evaluate(() => fetch('https://huggingface.co/Xenova/modnet/resolve/main/config.json').then((r) => r.ok, () => false));
  if (online) {
    await win.evaluate(async (f) => window.__jcut.actions.importFiles([f], true), path.join(TMP, 'logo.png'));
    await win.waitForFunction(() => window.__jcut.store.getState().project.media.some((m) => m.kind === 'image'));
    const imgClip = await win.evaluate(() => { const s = window.__jcut.store.getState(); const m = s.project.media.find((x) => x.kind === 'image'); const c = s.project.clips.find((x) => x.mediaId === m.id); s.set({ selectedId: c.id, time: c.start + 0.1 }); return c.id; });
    const logs = [];
    win.on('console', (m) => logs.push(m.type() + ': ' + m.text()));
    win.on('worker', (w) => w.on('console', (m) => logs.push('[worker] ' + m.type() + ': ' + m.text())));
    await win.click('[data-action="remove-bg"]');
    // 성공(매트 생성) 또는 오류 토스트까지 대기
    const res = await win.waitForFunction((id) => {
      const s = window.__jcut.store.getState();
      const c = s.project.clips.find((x) => x.id === id);
      const m = s.project.media.find((x) => x.id === c.mediaId);
      if (c.removeBg && m.mattePath) return 'ok';
      if (s.toast && s.toast.kind === 'error') return 'error: ' + s.toast.text;
      return false;
    }, imgClip, { timeout: 240000, polling: 200 }).then((h) => h.jsonValue(), (e) => 'timeout: ' + e.message);
    if (res !== 'ok') {
      console.log('--- 콘솔 로그 ---\n' + logs.slice(-40).join('\n'));
      const busy = await win.evaluate(() => JSON.stringify(window.__jcut.store.getState().busy));
      throw new Error('AI 배경 제거 실패: ' + res + ' / busy=' + busy);
    }
    console.log('AI 배경 제거(MODNet) 실행 확인 ✔');
    await win.screenshot({ path: path.join(OUT, '06-ai-matte.png') });
  } else console.log('AI 모델 서버에 연결할 수 없어 실제 MODNet 실행은 건너뜀');

  assert.deepStrictEqual(errors, [], '페이지 오류 없음');
  console.log('E2E 통과 ✔  스크린샷:', OUT);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => { w.__forceClose = true; w.destroy(); }));
  await app.close().catch(() => {});
})().catch((e) => {
  console.error('E2E 실패:', e);
  process.exit(1);
});
