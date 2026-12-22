// Run the preview checks in an isolated headless Chrome profile.
// Node 20 needs --experimental-websocket. Node 22 and newer provide WebSocket by default.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const out = path.resolve(process.argv[2] ?? '.');
const checks = path.join(out, 'checks');

async function waitFor(label, check, timeout = 8000) {
  const deadline = Date.now() + timeout;
  do {
    const result = await check();
    if (result) return result;
    await wait(75);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${label}`);
}

function findChrome() {
  const paths = [
    process.env.CHROME,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ];
  const program = paths.find((file) => file && fs.existsSync(file));
  if (!program) throw new Error('Chrome was not found. Set CHROME to its path.');
  return program;
}

// Chrome writes the assigned port into the fresh profile. Concurrent checks can run independently.
async function pageAddress(home) {
  try {
    const port = Number(fs.readFileSync(path.join(home, 'DevToolsActivePort'), 'utf8').split('\n')[0]);
    if (!port) return null;
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) });
    const pages = await response.json();
    return pages.find((page) => page.type === 'page')?.webSocketDebuggerUrl;
  } catch {
    return null; // The profile or the debugging endpoint may still be starting.
  }
}

class Tab {
  pending = new Map();
  sequence = 0;
  problems = [];

  async open() {
    if (typeof WebSocket === 'undefined') throw new Error('Run Node with --experimental-websocket.');
    const program = findChrome();
    this.home = fs.mkdtempSync(path.join(os.tmpdir(), 'kokdu-browser-'));
    this.process = spawn(program, [
      '--headless=new', '--no-first-run', '--window-size=1200,950',
      `--user-data-dir=${this.home}`, '--remote-debugging-port=0', 'about:blank',
    ], { stdio: 'ignore', windowsHide: true });
    this.process.on('error', (error) => { this.startError = error; });
    const address = await waitFor('Chrome', () => {
      if (this.startError) throw this.startError;
      return pageAddress(this.home);
    }, 10000);
    this.socket = new WebSocket(address);
    await new Promise((resolve, reject) => {
      this.socket.addEventListener('open', resolve, { once: true });
      this.socket.addEventListener('error', () => reject(new Error('Chrome connection failed')), { once: true });
    });
    this.socket.addEventListener('message', (event) => this.receive(JSON.parse(event.data)));
    this.socket.addEventListener('close', () => {
      for (const request of this.pending.values()) request.reject(new Error('Chrome disconnected'));
      this.pending.clear();
    });
    await this.send('Runtime.enable');
    await this.send('Page.enable');
    // Keep PNG and video downloads out of the user's Downloads folder.
    await this.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: path.join(this.home, 'captures') });
  }

  receive({ id, method, params, error, result }) {
    if (id) {
      const request = this.pending.get(id);
      if (error) request?.reject(new Error(error.message));
      else request?.resolve(result);
      return;
    }
    if (method === 'Runtime.exceptionThrown') {
      const details = params.exceptionDetails;
      this.problems.push(`uncaught: ${details.exception?.description ?? details.text}`);
    }
    if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
      this.problems.push(`console: ${params.args.map((arg) => arg.value ?? arg.description).join(' ')}`);
    }
  }

  async send(method, params = {}) {
    const id = ++this.sequence;
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`No reply to ${method}`)), 10000);
        this.pending.set(id, { resolve, reject });
        this.socket.send(JSON.stringify({ id, method, params }));
      });
    } finally {
      clearTimeout(timer);
      this.pending.delete(id);
    }
  }

  async evaluate(fn, ...args) {
    const expression = `(${fn})(...${JSON.stringify(args)})`;
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }

  async screenshot(name) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(checks, `browser_${name}.png`), Buffer.from(data, 'base64'));
  }

  async close() {
    this.socket?.close();
    this.process?.kill();
    if (this.home) await fs.promises.rm(this.home, { recursive: true, force: true, maxRetries: 6 });
  }
}

// Functions passed to evaluate run in the preview page.
function canvasStats(id, threshold = 64) {
  const canvas = document.getElementById(id);
  const { width, height } = canvas;
  const pixels = canvas.getContext('2d').getImageData(0, 0, width, height).data;
  let filled = 0, mark = 0;
  for (let i = 3; i < pixels.length; i += 4) {
    if (pixels[i] <= threshold) continue;
    filled++;
    mark = (mark * 33 + pixels[i - 2] + i) >>> 0;
  }
  const precision = id === 'rig' ? 4 : 3;
  return { covered: Number((filled / (width * height)).toFixed(precision)), mark };
}

// Composite a known translucent texture once and twice, then read it as a browser would.
async function checkTransparency() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 8;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'rgba(255, 0, 0, 0.5)';
  ctx.fillRect(0, 0, 8, 8);
  const image = new Image();
  image.src = canvas.toDataURL();
  await image.decode();

  const target = canvas.cloneNode();
  let renderer;
  try {
    renderer = new SkelRuntime.WebGLRenderer(target);
  } catch (error) {
    if (error.message === 'WebGL unavailable') return { skipped: error.message };
    throw error;
  }
  const data = SkelRuntime.parseSkeleton({
    version: 1,
    slots: [{ name: 'layer', bone: 'root', attachment: 'color' }],
    attachments: { layer: { color: {
      type: 'region', image: 'red', width: 8, height: 8,
      x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1,
    } } },
  });
  const skeleton = new SkelRuntime.Skeleton(data);
  const images = new Map([['red', image]]);
  const samples = [];
  try {
    renderer.clear();
    for (let i = 0; i < 2; i++) {
      renderer.draw(skeleton, images, { x: 4, y: 4 }, 1);
      ctx.clearRect(0, 0, 8, 8);
      ctx.drawImage(target, 0, 0);
      samples.push([...ctx.getImageData(4, 4, 1, 1).data]);
    }
  } finally {
    renderer.dispose();
  }
  const passed = samples.every(([r, g, b, a], i) =>
    r >= 253 && g <= 2 && b <= 2 && Math.abs(a - (i ? 192 : 128)) <= 2);
  return { samples, passed };
}

async function checkClips(tab, steps) {
  const playing = () => tab.evaluate(() => document.getElementById('now')?.textContent);
  const drawing = () => tab.evaluate(canvasStats, 'actor');
  await waitFor('idle playback', async () => await playing() === 'idle');
  const first = await waitFor('the character', async () => {
    const stats = await drawing();
    return stats.covered > 0 && stats;
  });
  await wait(700);
  const later = await drawing();
  steps.push({ step: 'idle', playing: await playing(), covered: first.covered, moving: first.mark !== later.mark });
  await tab.screenshot('idle');

  const clips = await tab.evaluate(() =>
    Array.from(document.querySelectorAll('#triggers button'), (button) => button.dataset.clip),
  );
  for (const clip of clips) {
    await tab.evaluate((name) => {
      const buttons = document.querySelectorAll('#triggers button');
      Array.from(buttons).find((button) => button.dataset.clip === name).click();
    }, clip);
    await waitFor(clip, async () => await playing() === clip);
    await wait(250);
    const during = await playing();
    const { covered } = await drawing();
    await tab.screenshot(clip);
    await waitFor(`idle after ${clip}`, async () => await playing() === 'idle');
    steps.push({ step: clip, playing: during, covered, back_to: await playing() });
  }
  return clips;
}

async function checkControls(tab, steps) {
  const controls = await tab.evaluate(() => {
    const talk = document.getElementById('talk');
    const gaze = document.getElementById('gaze');
    const speech = player.animations.includes('talk');
    const look = player.animations.includes('look_left');
    if (speech !== !talk.hidden || look !== !gaze.disabled) throw new Error('Face controls disagree with the available clips');
    if (speech) talk.click();
    if (look) {
      gaze.value = -1;
      gaze.dispatchEvent(new Event('input'));
    }
    document.getElementById('night').click();
    return { speech, look };
  });
  await wait(500);
  const state = await tab.evaluate(({ speech, look }) => ({
    talk: speech ? machine.states.face === 'talk' : 'unavailable',
    look_left: look ? machine.states.gaze === 'look' && machine.params.look === -1 : 'unavailable',
    night: document.getElementById('stage').classList.contains('night'),
  }), controls);
  await tab.screenshot('look_night');
  const { covered } = await tab.evaluate(canvasStats, 'actor');
  steps.push({ step: 'face controls and background', ...state, covered });
  if (state.talk === false || state.look_left === false || !state.night || !covered) {
    throw new Error('The face controls or background did not respond');
  }

  await tab.evaluate(() => {
    for (const id of ['night', 'showBones', 'showMesh']) document.getElementById(id).click();
    const pick = document.getElementById('weight');
    pick.selectedIndex = Math.min(3, pick.options.length - 1);
  });
  const rig = await waitFor('the rig overlay', async () => {
    const stats = await tab.evaluate(canvasStats, 'rig', 32);
    return stats.covered > 0 && stats;
  });
  await tab.screenshot('rig');
  const click = (id) => tab.evaluate((key) => document.getElementById(key).click(), id);
  await click('snap');
  await click('film');
  await wait(900);
  await click('film');
  const saved = await waitFor('PNG and WebM captures', () => tab.evaluate(() => {
    const png = Number(document.getElementById('snap').dataset.bytes);
    const webm = Number(document.getElementById('film').dataset.bytes);
    return png && webm ? { png, webm } : null;
  }));
  steps.push({ step: 'rig view and capture', rig_covered: rig.covered, png_bytes: saved.png, webm_bytes: saved.webm });
  return rig.covered > 0.001 && saved.png > 1000 && saved.webm > 1000;
}

const tab = new Tab();
const report = { page: 'index.html', steps: [], problems: tab.problems, passed: false };
fs.mkdirSync(checks, { recursive: true });
try {
  await tab.open();
  await tab.send('Page.navigate', { url: pathToFileURL(path.join(out, report.page)).href });
  const clips = await checkClips(tab, report.steps);
  const controlsPassed = await checkControls(tab, report.steps);
  report.transparency = await tab.evaluate(checkTransparency);
  if (report.transparency.passed === false) report.problems.push('WebGL changed the color or opacity of translucent layers');
  const [idle, ...rest] = report.steps;
  report.passed = !report.problems.length && idle.covered > 0.05 && idle.moving && clips.length > 0
    && rest.filter((step) => clips.includes(step.step)).every((step) => step.playing === step.step && step.back_to === 'idle')
    && controlsPassed;
} catch (error) {
  report.problems.push(error.message);
} finally {
  await tab.close();
}
const json = JSON.stringify(report, null, 1);
fs.writeFileSync(path.join(checks, 'browser.json'), json);
console.log(json);
process.exitCode = report.passed ? 0 : 1;
