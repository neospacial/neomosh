// Phase 5: the file source (plan §11.5). A session mixes camera and file clips in any order, and
// the export is valid. Skipped when Playwright is not available.

import fs from 'node:fs';
import path from 'node:path';
import { assert, OUT_DIR } from './lib/session.mjs';
import { chromium, openApp, checkMp4, run } from './lib/app.mjs';

// A 6 s test video (30 fps, colour bars with a moving pattern), made with FFmpeg.
function testVideo() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const f = path.join(OUT_DIR, 'source_testsrc.mp4');
  if (!fs.existsSync(f)) {
    const r = run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x480:rate=30:duration=6',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '30', '-movflags', '+faststart', f]);
    assert(r.status === 0, `ffmpeg: ${r.stderr}`);
  }
  return f;
}

// Select a file with the Import button (the real file picker flow).
async function pickFile(page, file, button = '#importBtn') {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click(button)]);
  await chooser.setFiles(file);
  await page.waitForSelector('body[data-source="file"]');
  await page.waitForFunction(() => document.getElementById('fileVideo').readyState >= 2);
}

async function seekFile(page, seconds) {
  await page.evaluate((t) => new Promise((resolve) => {
    const v = document.getElementById('fileVideo');
    const sc = document.getElementById('fileScrub');
    v.addEventListener('seeked', () => resolve(), { once: true });
    sc.value = Math.round((1000 * t) / v.duration);
    sc.dispatchEvent(new Event('input'));
    sc.dispatchEvent(new Event('change'));
  }), seconds);
}

const fileState = (page) => page.evaluate(() => {
  const v = document.getElementById('fileVideo');
  return { paused: v.paused, t: v.currentTime, d: v.duration };
});

// Mean of each plane of a yuv420p frame.
function means(frame, w, h) {
  const n = w * h, m = [0, 0, 0];
  for (let i = 0; i < n; i++) m[0] += frame[i];
  for (let i = 0; i < n / 4; i++) {
    m[1] += frame[n + i];
    m[2] += frame[n * 1.25 + i];
  }
  return [m[0] / n, (4 * m[1]) / n, (4 * m[2]) / n];
}

export const tests = [
  {
    name: 'file and camera clips in any order, file end pauses, export valid',
    async fn() {
      if (!chromium) return console.log('      (skipped: Playwright is not available)');
      const video = testVideo();
      const h = await openApp('file');
      try {
        const { page } = h;
        await h.start();
        // Clip 1: the file, from 1.0 s. It starts in IDLE.
        await pickFile(page, video);
        assert(await page.isVisible('#fileBar'), 'the file scrubber must show in IDLE');
        assert(await page.$eval('#flip', (b) => b.disabled), 'the camera switch must be disabled with a file');
        await seekFile(page, 1.0);
        const wall0 = Date.now();
        await h.clip(1500);
        const wall = (Date.now() - wall0) / 1000;
        let fs1 = await fileState(page);
        assert(fs1.paused, 'the file must pause with the recording');
        // D25: the capture worker decodes the file and drops no frame: clip 1 has each file frame
        // from 1.0 s, 1/30 s apart, up to the new file position. D38: never faster than real time.
        assert(fs1.t > 1.5, `the file position moved from 1.0 s to ${fs1.t} s`);
        assert(fs1.t - 1.0 <= wall + 0.1, `the file went faster than real time: ${(fs1.t - 1.0).toFixed(2)} s of the file in ${wall.toFixed(2)} s`);
        const c1 = (await h.db()).frames;
        for (let i = 1; i < c1.length; i++) assert(Math.abs(c1[i].tsUs - c1[i - 1].tsUs - 33333) <= 1, `file clip: frame ${i} after ${c1[i].tsUs - c1[i - 1].tsUs} us`);
        assert(Math.abs(c1.length - Math.round((fs1.t - 1.0) * 30)) <= 1, `file clip: ${c1.length} frames for ${(fs1.t - 1.0).toFixed(3)} s of the file`);
        await page.click('#menuBtn');
        assert(/Capture: file/.test(await page.$eval('#info', (e) => e.textContent)), 'the file clip is in the capture worker');
        await page.click('#settingsSheet .done');
        assert(await page.isVisible('#fileBar') && await page.isVisible('#overlay'), 'scrubber and overlay when paused');
        await h.shot('file_paused');

        // Clip 2: the camera.
        await page.click('#modeDatamosh');
        await page.waitForSelector('body[data-source="camera"]');
        assert(!(await page.isVisible('#fileBar')), 'no file scrubber with the camera');
        await h.clip(1500);

        // Clip 3: the file again (no new picker), to its end: an automatic pause.
        await page.click('#importBtn');
        await page.waitForSelector('body[data-source="file"]');
        await seekFile(page, 5.0);
        await page.click('#shutter');
        await h.waitState('recording');
        await page.waitForFunction(() => document.getElementById('toast').textContent === 'The file ended.', null, { timeout: 10000 });
        await h.waitState('paused');
        fs1 = await fileState(page);
        assert(fs1.t > fs1.d - 0.2, 'the file is at its end');
        // At the end, recording does not start again.
        await page.click('#shutter');
        await page.waitForFunction(() => /at its end/.test(document.getElementById('toast').textContent));
        assert((await page.getAttribute('body', 'data-state')) === 'paused', 'no recording at the end of the file');

        // Timestamps: in a file clip, they follow the media time (30 fps file).
        const db = await h.db();
        const s = db.sessions[0];
        const clip1 = db.frames.filter((f) => f.index < db.points[1].frameIndex);
        const d = [];
        for (let i = 1; i < clip1.length; i++) d.push(clip1[i].tsUs - clip1[i - 1].tsUs);
        d.sort((a, b) => a - b);
        const med = d[d.length >> 1];
        assert(Math.abs(med - 33333) < 1500, `median frame time in the file clip ${med} us`);
        for (let i = 1; i < db.frames.length; i++) assert(db.frames[i].tsUs > db.frames[i - 1].tsUs, 'timestamps must increase');
        assert(db.points.length === 4, 'three clips');

        // Export, Mosh and Clean. Clean shows the true content of each clip.
        const mosh = checkMp4(await h.exportMp4('file_mosh.mp4'), s.w, s.h);
        assert(mosh.types[0] === 'I' && mosh.types.slice(1).every((t) => t === 'P'), 'Mosh export frame types');
        const clean = checkMp4(await h.exportMp4('file_clean.mp4', 'clean'), s.w, s.h);
        assert(clean.count === db.frames.length, 'Clean export keeps all frames');
        assert(clean.types.filter((t) => t === 'I').length === 3, 'Clean export: an I-frame at each clip start');
        const iFile = 5, iCam = db.points[1].frameIndex + 5;
        const a = means(clean.frame(iFile), s.w, s.h), b = means(clean.frame(iCam), s.w, s.h);
        const diff = Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
        assert(diff > 15, `the file clip and the camera clip look the same (${a} vs ${b})`);
        assert(!h.errors.length, `page errors: ${h.errors.join(' | ')}`);
      } finally {
        await h.close();
      }
    },
  },
  {
    name: 'no camera: the gate offers a video file, and a file-only session exports',
    async fn() {
      if (!chromium) return console.log('      (skipped: Playwright is not available)');
      const video = testVideo();
      const h = await openApp('nocam', { camera: false });
      try {
        const { page } = h;
        await page.click('#gateBtn');
        await page.waitForSelector('#gateFile:not([hidden])', { timeout: 15000 });
        await h.shot('gate');
        await pickFile(page, video, '#gateFile');
        assert(!(await page.isVisible('#gate')), 'the gate must close');
        await h.waitState('idle');
        await h.clip(1200);
        await seekFile(page, 4.0);
        await h.clip(1200);
        const db = await h.db();
        const s = db.sessions[0];
        const m = checkMp4(await h.exportMp4('nocam.mp4'), s.w, s.h);
        assert(m.count === db.frames.length - 1, 'one cut, Mosh');
        const cam = await page.$eval('#fileClose', (b) => b.click() || document.body.dataset.source);
        assert(cam === 'file', 'without a camera, the Camera button must not switch the source');
        assert(!h.errors.length, `page errors: ${h.errors.join(' | ')}`);
      } finally {
        await h.close();
      }
    },
  },
  {
    name: 'file without real time (D25): a turned phone file records as a player shows it; WebM plays in real time',
    async fn() {
      if (!chromium) return console.log('      (skipped: Playwright is not available)');
      // Display picture: 480x640 (portrait), red at the top left, blue at the bottom right. It is
      // stored turned (640x480) with a rotation, as phones do.
      const disp = path.join(OUT_DIR, 'turn_disp.mp4'), stored = path.join(OUT_DIR, 'turn_stored.mp4'), turned = path.join(OUT_DIR, 'turn.mp4');
      const draw = 'color=c=gray:size=480x640:rate=30:duration=3,drawbox=x=0:y=0:w=200:h=260:color=red:t=fill,' +
        'drawbox=x=280:y=380:w=200:h=260:color=blue:t=fill,noise=alls=6:allf=t';
      run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', draw, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', disp]);
      // transpose=2: 90 degrees counterclockwise; a player turns it 90 degrees clockwise back.
      run('ffmpeg', ['-v', 'error', '-y', '-i', disp, '-vf', 'transpose=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', stored]);
      run('ffmpeg', ['-v', 'error', '-y', '-display_rotation', '270', '-i', stored, '-c', 'copy', turned]);
      const webm = path.join(OUT_DIR, 'turn.webm');
      run('ffmpeg', ['-v', 'error', '-y', '-i', disp, '-c:v', 'libvpx', '-b:v', '1M', webm]);
      const h = await openApp('turn');
      try {
        const { page } = h;
        await h.start();
        await pickFile(page, turned);
        const vw = await page.$eval('#fileVideo', (v) => [v.videoWidth, v.videoHeight].join('x'));
        assert(vw === '480x640', `the <video> shows the file turned: ${vw}`);
        await page.click('.ratio[data-a="4:3"]');
        await h.clip(1000);
        await page.click('#menuBtn');
        const info = await page.$eval('#info', (e) => e.textContent);
        await page.click('#settingsSheet .done');
        assert(/Capture: file/.test(info), `the turned file is in the capture worker: ${info}`);
        // WebM: not an MP4/MOV file -> real time (the page path), and it still records.
        await pickFile(page, webm);
        await h.clip(1000);
        await page.click('#menuBtn');
        const info2 = await page.$eval('#info', (e) => e.textContent);
        await page.click('#settingsSheet .done');
        assert(/Capture: page \(file: not an MP4\/MOV/.test(info2), `WebM: real time: ${info2}`);
        const db = await h.db();
        const s = db.sessions[0];
        assert(s.w < s.h, `a portrait session for a portrait file: ${s.w}x${s.h}`);
        const c = checkMp4(await h.exportMp4('turn_clean.mp4', 'clean'), s.w, s.h);
        // Both clips: red at the top left, blue at the bottom right (the turn is right).
        const region = (f, x0, y0) => {
          const fr = c.frame(f), n = s.w * s.h, cw = s.w / 2;
          let u = 0, v = 0, k = 0;
          for (let y = y0; y < y0 + 20; y++) for (let x = x0; x < x0 + 20; x++, k++) {
            u += fr[n + y * cw + x];
            v += fr[n * 1.25 + y * cw + x];
          }
          return [u / k, v / k];
        };
        const cw = s.w / 2, ch = s.h / 2;
        for (const f of [3, db.points[1].frameIndex + 3]) {
          const [tlU, tlV] = region(f, 10, 10), [brU, brV] = region(f, cw - 30, ch - 30);
          assert(tlV > 180 && tlU < 120, `frame ${f}: top left is not red (U ${tlU.toFixed(0)}, V ${tlV.toFixed(0)})`);
          assert(brU > 180 && brV < 140, `frame ${f}: bottom right is not blue (U ${brU.toFixed(0)}, V ${brV.toFixed(0)})`);
        }
        assert(!h.errors.length, `page errors: ${h.errors.join(' | ')}`);
      } finally {
        await h.close();
      }
    },
  },
];
