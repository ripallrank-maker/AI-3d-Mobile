// Drives the installed app through adb: create a workspace, let an MCP client build, check the picture.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createFakeClaude, says, uses } from '../../server/test/fake-claude.ts';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const APP = 'com.ripallrank.ai3dmobile';
const adb = (...args) => execFileSync('adb', args, { maxBuffer: 1 << 28 });
mkdirSync('smoke', { recursive: true });

const claude = createFakeClaude();
claude.server.listen(8999);
const server = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/main.ts'], {
  env: { ...process.env, DATA_DIR: 'smoke-data', ANTHROPIC_BASE_URL: 'http://127.0.0.1:8999' },
  stdio: 'inherit',
});

const dump = () => {
  try {
    adb('shell', 'uiautomator', 'dump', '/sdcard/ui.xml');
    return adb('exec-out', 'cat', '/sdcard/ui.xml').toString();
  } catch {
    return '';
  }
};
async function find(pattern, seconds = 60) {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    const crash = adb('logcat', '-d', '-s', 'AndroidRuntime:E').toString();
    if (crash.includes(`Process: ${APP}`)) throw new Error(`The app crashed:\n${crash.slice(0, 1500)}`);
    const frozen = adb('logcat', '-d', '-s', 'ActivityManager:E').toString();
    if (frozen.includes(`ANR in ${APP}`)) throw new Error('The app stopped responding');
    for (const [node] of dump().matchAll(/<node [^>]*>/g)) {
      const text = /\btext="([^"]*)"/.exec(node)?.[1] ?? '';
      const b = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node);
      // Something scrolled out of its panel has no height left, and a tap would hit what is over it.
      if (pattern.test(text) && b && +b[4] > +b[2]) return { text, x: (+b[1] + +b[3]) / 2, y: (+b[2] + +b[4]) / 2 };
    }
    await sleep(1000);
  }
  throw new Error(`Never saw ${pattern}`);
}
const tap = async (pattern) => {
  // Panels slide while the keyboard comes up: wait until the target stays where it is.
  let { x, y } = await find(pattern);
  for (let i = 0; i < 10; i++) {
    const now = await find(pattern);
    if (now.x === x && now.y === y) break;
    ({ x, y } = now);
  }
  adb('shell', 'input', 'tap', String(x), String(y));
};
const shot = async (name) => {
  await sleep(2000);
  writeFileSync(`smoke/${name}.png`, adb('exec-out', 'screencap', '-p'));
};

try {
  // A slow emulator reports its own launcher as frozen, on top of the app. Ours is looked for in the log.
  adb('shell', 'settings', 'put', 'global', 'hide_error_dialogs', '1');
  adb('install', '-r', process.argv[2]);
  if (existsSync('arcore.apk')) adb('install', '-r', 'arcore.apk');
  adb('logcat', '-c');
  adb('shell', 'monkey', '-p', APP, '-c', 'android.intent.category.LAUNCHER', '1');
  await find(/^Cảnh đang trống$/, 120);
  await shot('1-empty');
  await tap(/^Kết nối AI$/);
  await tap(/^Tạo không gian$/);
  const { text } = await find(/\/mcp\/\w+\.\w+/);
  await shot('2-connect');
  await tap(/^Kết nối AI$/);

  const ai = new Client({ name: 'smoke', version: '1' });
  await ai.connect(new StreamableHTTPClientTransport(new URL(text.trim().replace('10.0.2.2', 'localhost'))));
  const leg = (x, z) => ({ name: 'Chân', geometry: { type: 'box', width: 0.07, height: 0.7, depth: 0.07 }, position: [x, 0.35, z], material: { color: '#7a4720' } });
  const result = await ai.callTool({
    name: 'create_objects',
    arguments: {
      objects: [
        { name: 'Mặt bàn', geometry: { type: 'box', width: 1.4, height: 0.05, depth: 0.8, bevel: 0.015 }, position: [0, 0.725, 0], material: { color: '#a0622d' } },
        leg(-0.62, -0.32), leg(0.62, -0.32), leg(-0.62, 0.32), leg(0.62, 0.32),
        { name: 'Kính', geometry: { type: 'sphere', radius: 0.12 }, position: [0, 0.87, 0], material: { color: '#3f7fa6', opacity: 0.5 } },
      ],
    },
  });
  if (result.isError) throw new Error(JSON.stringify(result.content));
  await find(/^AI đang dựng$/);
  await shot('3-table');
  if (/Không vẽ được/.test(dump())) throw new Error('The app reported a drawing error');

  // Picking proves that touches, camera and geometry line up on a real device.
  const size = /(\d+)x(\d+)/.exec(adb('shell', 'wm', 'size').toString());
  adb('shell', 'input', 'tap', String(size[1] / 2), String(Math.round(size[2] * 0.5)));
  await find(/^(Mặt bàn|Kính|Chân)$/, 20);
  await shot('4-picked');
  adb('shell', 'input', 'swipe', '300', '900', '700', '1000', '400');
  await shot('5-orbit');

  // The chat, with the keyboard up: the input and the send button must stay reachable.
  const type = (text) => adb('shell', 'input', 'text', text);
  await tap(/^Nhắn cho AI…$/);
  await tap(/^Dán API key/);
  type('sk-ant-smoke');
  await shot('6-key');
  await tap(/^Lưu key$/);
  await tap(/^Nhắn cho AI…$/);
  type('add%sa%sball');
  await shot('7-typing');
  claude.replies.push(
    uses('create_objects', { objects: [{ name: 'Ball', geometry: { type: 'sphere', radius: 0.1 }, position: [0.4, 0.85, 0], material: { color: '#d94f3a' } }] }),
    says('Added a red ball.'),
  );
  await tap(/^Gửi$/);
  await find(/^Added a red ball\.$/);
  await shot('8-chat');

  // The scanner. The emulator's virtual room moves around the phone; how much depth it yields varies,
  // so the picture is for a person to look at. Opening it and coming back must always work.
  adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
  await tap(/^Scan$/);
  await find(/^Chụp ảnh$/);
  await shot('9-scan');
  adb('shell', 'pm', 'grant', APP, 'android.permission.CAMERA');
  adb('shell', 'input', 'swipe', '500', '1700', '500', '1000', '300');
  // The virtual camera shows up well after the rest of the system, if at all.
  let cameras = '';
  for (let i = 0; i < 30 && !/Number of camera devices: [1-9]/.test(cameras); i++) {
    if (i) await sleep(1000);
    cameras = adb('shell', 'dumpsys', 'media.camera').toString();
  }
  console.log('Cameras:', /Number of camera devices: \d+/.exec(cameras)?.[0] ?? cameras.slice(0, 500),
    [...cameras.matchAll(/Camera HAL device \S+|Device \d+ maps to "\d+"/g)].map(String));
  await tap(/^Bắt đầu quét$/);
  const opened = await find(/^(Huỷ|Không mở được ARCore.*|Máy này .*|Cần cài .*)$/i, 40);
  console.log('Scanner says:', opened.text);
  await shot('10-scanner');
  if (/^Huỷ$/i.test(opened.text)) {
    for (let i = 0; i < 50; i++) {
      const at = i / 50 * Math.PI * 4;
      try {
        adb('emu', 'physicalmodel', 'set', 'position', `${(Math.sin(at) * 0.4).toFixed(3)}:${(Math.cos(at) * 0.1).toFixed(3)}:0`);
      } catch {}
      await sleep(300);
    }
    await shot('11-scanning');
    console.log('Scanner hints:', [...dump().matchAll(/\btext="([^"]+)"/g)].map((m) => m[1]));
    await tap(/^Huỷ$/i);
  }
  await find(/^Scan$/);
  console.log('Smoke test passed');
} catch (e) {
  await shot('failed').catch(() => {});
  writeFileSync('smoke/ui.xml', dump());
  throw e;
} finally {
  writeFileSync('smoke/logcat.txt', adb('logcat', '-d', '-s', 'ReactNativeJS:*', 'native:W', 'AndroidRuntime:*', 'EXGL:*', 'libc:F'));
  server.kill();
  claude.server.closeAllConnections();
  claude.server.close();
}
