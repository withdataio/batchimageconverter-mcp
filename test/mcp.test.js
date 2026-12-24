import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { callTool, WRITABLE_FORMATS } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const entry = path.resolve(here, '..', 'src', 'index.js');

function runProtocol(messages, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { err += d.toString(); });
    child.on('error', reject);
    child.on('close', (code) => {
      const lines = out.split('\n').filter(Boolean).map((l) => JSON.parse(l));
      resolve({ code, lines, err });
    });
    for (const m of messages) child.stdin.write(JSON.stringify(m) + '\n');
    child.stdin.end();
  });
}

test('MCP initialize + tools/list', async () => {
  const { code, lines, err } = await runProtocol([
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'ping' }
  ]);
  assert.equal(code, 0, err);
  assert.equal(lines.length, 3);
  assert.equal(lines[0].result.serverInfo.name, 'BatchImageConverter MCP');
  assert.equal(lines[0].result.protocolVersion, '2024-11-05');
  const names = lines[1].result.tools.map((t) => t.name);
  assert.deepEqual(names, ['convert_images', 'resize_images', 'compress_images', 'run_task', 'version']);
});

test('format whitelist', () => {
  assert.equal(WRITABLE_FORMATS.length, 16);
  assert.ok(WRITABLE_FORMATS.includes('webp'));
  assert.ok(!WRITABLE_FORMATS.includes('heic'));
});

test('convert_images rejects missing/invalid input before running binary', async () => {
  let r = await callTool('convert_images', {});
  assert.equal(r.isError, true);
  r = await callTool('convert_images', { from: '/no/such/dir', to: '/tmp/out' });
  assert.equal(r.isError, true);
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bic-test-'));
  try {
    r = await callTool('convert_images', { from: d, to: d });
    assert.equal(r.isError, true);
    assert.match(r.text, /same folder/);
    r = await callTool('convert_images', { from: d, to: path.join(d, 'out'), format: 'heic' });
    assert.equal(r.isError, true);
    assert.match(r.text, /unsupported target format/);
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('resize validation', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bic-test-'));
  try {
    let r = await callTool('resize_images', { from: d, to: path.join(d, 'out'), format: 'jpg' });
    assert.equal(r.isError, true);
    assert.match(r.text, /width is required/);
    r = await callTool('resize_images', { from: d, to: path.join(d, 'out'), format: 'jpg', keep_aspect_ratio: false, width: 100 });
    assert.equal(r.isError, true);
    assert.match(r.text, /height are required/i);
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('run_task rejects missing task file', async () => {
  const r = await callTool('run_task', { task: '/no/such/file.cit' });
  assert.equal(r.isError, true);
  assert.match(r.text, /does not exist/);
});

// Optional real-binary integration test:
//   BATCHIMAGECONVERTER_BIN=... node --test
test('integration: convert and resize a tiny PNG', { skip: !process.env.BATCHIMAGECONVERTER_BIN }, async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bic-int-'));
  const src = path.join(d, 'in');
  const out1 = path.join(d, 'out-jpg');
  const out2 = path.join(d, 'out-resized');
  fs.mkdirSync(src);
  // 1x1 transparent PNG
  fs.writeFileSync(path.join(src, 'pixel.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==', 'base64'));
  try {
    let r = await callTool('convert_images', { from: src, to: out1, format: 'jpg' });
    assert.equal(r.isError, false, r.text);
    assert.ok(fs.existsSync(path.join(out1, 'pixel.jpg')), r.text);
    r = await callTool('resize_images', { from: src, to: out2, format: 'png', width: 2, keep_aspect_ratio: true });
    assert.equal(r.isError, false, r.text);
    assert.ok(fs.existsSync(path.join(out2, 'pixel.png')), r.text);
    const out3 = path.join(d, 'out-compressed');
    r = await callTool('compress_images', { from: src, to: out3, format: 'webp', quality: 80 });
    assert.equal(r.isError, false, r.text);
    assert.ok(fs.existsSync(path.join(out3, 'pixel.webp')), r.text);
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});
