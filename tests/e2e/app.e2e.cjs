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

  assert.deepStrictEqual(errors, [], '페이지 오류 없음');
  console.log('E2E 통과 ✔  스크린샷:', OUT);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => { w.__forceClose = true; w.destroy(); }));
  await app.close().catch(() => {});
})().catch((e) => {
  console.error('E2E 실패:', e);
  process.exit(1);
});
