#!/usr/bin/env node
// BatchImageConverter MCP: a thin stdio MCP server for the local BatchImageConverter CLI.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const SERVER_NAME = 'BatchImageConverter MCP';
const SERVER_VERSION = '0.1.1';
const PROTOCOL_VERSION = '2024-11-05';

export const WRITABLE_FORMATS = [
  'bmp', 'bmp2', 'bmp3', 'gif', 'jpeg', 'jpg', 'pdf',
  'png', 'png8', 'png00', 'png24', 'png32', 'png48', 'png64',
  'tiff', 'webp'
];

const TRIAL_LIMIT_RE = /(trial[- ]?limit|trial version.*limit|errtrialimit|limited to \d+.*(file|image))/i;

function hasId(id) {
  return id !== undefined && id !== null;
}

function jsonRpcError(id, code, message) {
  return { jsonrpc: '2.0', id: hasId(id) ? id : null, error: { code, message } };
}

function jsonRpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function toolsList() {
  const commonFilterProps = {
    filter: { type: 'string', description: 'File mask(s), e.g. "*.jpg;*.png" (default "*.*").' },
    recursive: { type: 'boolean', description: 'Include files in subfolders.' }
  };
  const formatProp = {
    type: 'string',
    enum: WRITABLE_FORMATS,
    description: 'Target writable format. convert_images/resize_images default jpg; compress_images defaults to webp. HEIC/RAW are input formats only.'
  };
  return [
    {
      name: 'convert_images',
      description: 'Batch change image format in a folder with BatchImageConverter convert (one action: Change Format). For Resize/Compress use resize_images, compress_images or run_task.',
      inputSchema: {
        type: 'object',
        properties: {
          from: { type: 'string', description: 'Source folder (absolute path recommended).' },
          to: { type: 'string', description: 'Output folder; created by convert mode if missing.' },
          format: formatProp,
          ...commonFilterProps
        },
        required: ['from', 'to']
      }
    },
    {
      name: 'resize_images',
      description: 'Batch resize images in a folder via a temporary .cit task. Keeps aspect ratio by default (set width, or height with ratio_with=height); output format is selectable.',
      inputSchema: {
        type: 'object',
        properties: {
          from: { type: 'string', description: 'Source folder (absolute path recommended).' },
          to: { type: 'string', description: 'Output folder; created if missing.' },
          format: formatProp,
          width: { type: 'integer', minimum: 1, maximum: 10000, description: 'Target width (required when keep_aspect_ratio with ratio_with=width).' },
          height: { type: 'integer', minimum: 1, maximum: 10000, description: 'Target height (required when keep_aspect_ratio with ratio_with=height or keep_aspect_ratio=false).' },
          keep_aspect_ratio: { type: 'boolean', description: 'Keep aspect ratio (default true).' },
          ratio_with: { type: 'string', enum: ['width', 'height'], description: 'Which side drives aspect-ratio resize (default width).' },
          quality: { type: 'integer', minimum: 1, maximum: 100, description: 'Optional quality for lossy output (1-100).' },
          ...commonFilterProps
        },
        required: ['from', 'to']
      }
    },
    {
      name: 'compress_images',
      description: 'Batch compress images via a temporary .cit Compress task. Choose quality for JPEG/WebP or palette colors for PNG/GIF.',
      inputSchema: {
        type: 'object',
        properties: {
          from: { type: 'string', description: 'Source folder (absolute path recommended).' },
          to: { type: 'string', description: 'Output folder; created if missing.' },
          format: formatProp,
          quality: { type: 'integer', minimum: 1, maximum: 100, description: 'Quality for jpg/jpeg/webp (default 80).' },
          colors: { type: 'string', description: 'Palette colors for png/gif: "white/black", "24 bit", or a number (default "256").' },
          ...commonFilterProps
        },
        required: ['from', 'to']
      }
    },
    {
      name: 'run_task',
      description: 'Run a saved BatchImageConverter .cit task (Change Format, Resize or Compress), optionally overriding Convert keys and variables.',
      inputSchema: {
        type: 'object',
        properties: {
          task: { type: 'string', description: 'Path to the .cit task file.' },
          set: {
            type: 'object',
            additionalProperties: { type: 'string' },
            description: 'Key overrides, e.g. {"Width":"800"} or {"Convert.Width":"800"}.'
          },
          var: {
            type: 'object',
            additionalProperties: { type: 'string' },
            description: 'Variables for ${NAME} expansion in the task file.'
          }
        },
        required: ['task']
      }
    },
    {
      name: 'version',
      description: 'Return wrapper version and the resolved BatchImageConverter executable path.',
      inputSchema: { type: 'object', properties: {} }
    }
  ];
}

function normalizeFormat(fmt) {
  const f = String(fmt || 'jpg').trim().toLowerCase().replace(/^\./, '');
  if (!WRITABLE_FORMATS.includes(f)) {
    throw new Error(`unsupported target format: ${fmt}. Writable formats: ${WRITABLE_FORMATS.join(', ')}`);
  }
  return f;
}

function ensureSingleLine(name, value) {
  const s = String(value);
  if (/[\r\n]/.test(s)) throw new Error(`${name} must be a single line`);
  if (s.includes('\0')) throw new Error(`${name} contains NUL`);
  return s;
}

function samePath(a, b) {
  const aa = path.resolve(a);
  const bb = path.resolve(b);
  return process.platform === 'win32' ? aa.toLowerCase() === bb.toLowerCase() : aa === bb;
}

function requireFolderArg(name, value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} is required`);
  return ensureSingleLine(name, value.trim());
}

function requireExistingDir(name, value) {
  const p = requireFolderArg(name, value);
  let st;
  try { st = fs.statSync(p); } catch { throw new Error(`${name} folder does not exist: ${name}=${p}`); }
  if (!st.isDirectory()) throw new Error(`${name} is not a folder: ${p}`);
  return p;
}

function checkDifferentFolders(from, to) {
  if (samePath(from, to)) throw new Error('to must not be the same folder as from (to avoid overwriting sources)');
}

function pathCandidates() {
  const env = process.env;
  const names = process.platform === 'win32'
    ? ['BatchImageConverterCmd.exe', 'BatchImageConverter.exe', 'batchimageconverter.exe']
    : ['BatchImageConverterCmd', 'batchimageconverter', 'BatchImageConverter'];
  const candidates = [];
  if (env.BATCHIMAGECONVERTER_BIN) candidates.push(env.BATCHIMAGECONVERTER_BIN);
  const pathDirs = (env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) for (const n of names) candidates.push(path.join(dir, n));
  if (process.platform === 'win32') {
    const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean);
    const groups = ['Withdata', 'Withdata Software'];
    for (const root of roots) for (const g of groups) for (const n of ['BatchImageConverter.exe', 'BatchImageConverterCmd.exe']) {
      candidates.push(path.join(root, g, 'BatchImageConverter', n));
    }
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/BatchImageConverter.app/Contents/MacOS/BatchImageConverter');
  } else {
    candidates.push('/opt/batchimageconverter/BatchImageConverterCmd');
    candidates.push('/usr/bin/batchimageconverter');
    candidates.push('/usr/local/bin/BatchImageConverterCmd');
    candidates.push('/usr/share/BatchImageConverter/BatchImageConverterCmd');
  }
  return candidates;
}

function resolveBinary() {
  for (const c of pathCandidates()) {
    try {
      const st = fs.statSync(c);
      if (st.isFile()) return c;
    } catch { /* keep looking */ }
  }
  throw new Error('BatchImageConverter CLI not found. Install BatchImageConverter (https://www.withdata.com/batch-image-converter/) or set BATCHIMAGECONVERTER_BIN to its executable path.');
}

function writeTempTask({ from, to, filter, recursive, actionType, toFormat, extraKeys }) {
  fs.mkdirSync(to, { recursive: true });
  const lines = [
    '[Convert]',
    `SourceFolder=${ensureSingleLine('from', from)}`,
    `SourceFilter=${ensureSingleLine('filter', filter || '*.*')}`,
    `SourceRecursive=${recursive ? 1 : 0}`,
    `OutputFolder=${ensureSingleLine('to', to)}`,
    `ActionType=${actionType}`,
    `ToFormat=${toFormat}`
  ];
  for (const [k, v] of Object.entries(extraKeys || {})) {
    if (v === undefined || v === null || v === '') continue;
    lines.push(`${k}=${ensureSingleLine(k, v)}`);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bic-mcp-task-'));
  const file = path.join(dir, 'job.cit');
  fs.writeFileSync(file, lines.join('\r\n') + '\r\n', 'utf8');
  return { file, dir };
}

function buildTempDirCleanup(dir) {
  return () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } };
}

function parseTimeout() {
  const raw = (process.env.BATCHIMAGECONVERTER_TIMEOUT || '').trim();
  if (!raw) return 10 * 60 * 1000;
  const m = raw.match(/^(\d+)(ms|s|m|h)?$/);
  if (!m) return 10 * 60 * 1000;
  const n = Number(m[1]);
  const unit = m[2] || 'ms';
  return n * ({ ms: 1, s: 1000, m: 60000, h: 3600000 }[unit]);
}

function executeCLI(args) {
  return new Promise((resolve) => {
    let bin;
    try {
      bin = resolveBinary();
    } catch (err) {
      resolve({ exitCode: -1, log: '', stdout: '', stderr: '', binary: '', runError: err.message, isError: true, trialLimit: false });
      return;
    }
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bic-mcp-'));
    const logPath = path.join(tempDir, 'run.log');
    const argv = [...args, `logfile=${logPath}`];
    const child = spawn(bin, argv, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timeoutMs = parseTimeout();
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', (err) => {
      clearTimeout(timer);
      cleanup();
      resolve({ exitCode: -1, log: '', stdout: stdout.trim(), stderr: stderr.trim(), binary: bin, runError: err.message, isError: true, trialLimit: false });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      let log = '';
      try { log = fs.readFileSync(logPath, 'utf8').trim(); } catch { /* no log */ }
      const cleanup = () => { try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ } };
      cleanup();
      const exitCode = code === null ? -1 : code;
      const text = log || [stdout.trim(), stderr.trim()].filter(Boolean).join('\n');
      const trialLimit = TRIAL_LIMIT_RE.test(text);
      const res = {
        exitCode,
        log,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        binary: bin,
        trialLimit,
        isError: exitCode !== 0 || timedOut || trialLimit
      };
      if (timedOut) res.runError = `BatchImageConverter timed out after ${timeoutMs} ms`;
      else if (signal) res.runError = `BatchImageConverter terminated by signal ${signal}`;
      resolve(res);
    });
    function cleanup() {
      try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  });
}

function formatResult(res, modeNote) {
  const parts = [`exit_code: ${res.exitCode}`];
  if (res.binary) parts.push(`batchimageconverter: ${res.binary}`);
  if (modeNote) parts.push(`mode: ${modeNote}`);
  if (res.trialLimit) parts.push('trial_limit: detected in log (unregistered trial may limit output)');
  if (res.runError) parts.push(`error: ${res.runError}`);
  const out = res.log || [res.stdout, res.stderr].filter(Boolean).join('\n');
  if (out) {
    parts.push('log:');
    parts.push(out.replace(/\s+$/, ''));
  }
  return parts.join('\n');
}

async function runConvert(args) {
  const from = requireExistingDir('from', args.from);
  const to = requireFolderArg('to', args.to);
  checkDifferentFolders(from, to);
  const format = normalizeFormat(args.format);
  const cliArgs = ['convert', `--from=${from}`, `--to=${to}`, `--format=${format}`];
  if (args.filter) cliArgs.push(`--filter=${ensureSingleLine('filter', args.filter)}`);
  if (args.recursive) cliArgs.push('--recursive');
  const res = await executeCLI(cliArgs);
  return { text: formatResult(res, 'convert_images (Change Format)'), isError: res.isError };
}

async function runResize(args) {
  const from = requireExistingDir('from', args.from);
  const to = requireFolderArg('to', args.to);
  checkDifferentFolders(from, to);
  const format = normalizeFormat(args.format);
  const keep = args.keep_aspect_ratio !== false;
  const ratioWith = String(args.ratio_with || 'width').toLowerCase();
  if (!['width', 'height'].includes(ratioWith)) throw new Error('ratio_with must be "width" or "height"');
  let width = args.width === undefined ? 0 : Number(args.width);
  let height = args.height === undefined ? 0 : Number(args.height);
  if (!Number.isInteger(width) || !Number.isInteger(height)) throw new Error('width and height must be integers');
  if (width < 0 || height < 0 || width > 10000 || height > 10000) throw new Error('width/height must be within 0..10000');
  if (keep) {
    if (ratioWith === 'width' && width < 1) throw new Error('width is required when keep_aspect_ratio is true and ratio_with=width');
    if (ratioWith === 'height' && height < 1) throw new Error('height is required when keep_aspect_ratio is true and ratio_with=height');
    if (ratioWith === 'width') height = 0;
    else width = 0;
  } else {
    if (width < 1 || height < 1) throw new Error('width and height are required when keep_aspect_ratio is false');
  }
  let quality;
  if (args.quality !== undefined) {
    quality = Number(args.quality);
    if (!Number.isInteger(quality) || quality < 1 || quality > 100) throw new Error('quality must be an integer 1..100');
  }
  const extra = {
    KeepAspectRatio: keep ? 1 : 0,
    RatioWith: ratioWith === 'height' ? 'ratio with height' : 'ratio with width',
    Width: width,
    Height: height,
    Quality: quality
  };
  const { file, dir } = writeTempTask({
    from, to, filter: args.filter, recursive: !!args.recursive,
    actionType: 'Resize', toFormat: format, extraKeys: extra
  });
  try {
    const res = await executeCLI([`task=${file}`]);
    return { text: formatResult(res, 'resize_images (temporary .cit task)'), isError: res.isError };
  } finally {
    buildTempDirCleanup(dir)();
  }
}

async function runCompress(args) {
  const from = requireExistingDir('from', args.from);
  const to = requireFolderArg('to', args.to);
  checkDifferentFolders(from, to);
  const format = normalizeFormat(args.format || 'webp');
  const isLossy = ['jpg', 'jpeg', 'webp'].includes(format);
  const extra = {};
  if (isLossy) {
    const q = args.quality === undefined ? 80 : Number(args.quality);
    if (!Number.isInteger(q) || q < 1 || q > 100) throw new Error('quality must be an integer 1..100');
    extra.Quality = q;
  } else {
    const colors = args.colors === undefined ? '256' : ensureSingleLine('colors', args.colors);
    extra.Colors = colors;
  }
  const { file, dir } = writeTempTask({
    from, to, filter: args.filter, recursive: !!args.recursive,
    actionType: 'Compress', toFormat: format, extraKeys: extra
  });
  try {
    const res = await executeCLI([`task=${file}`]);
    return { text: formatResult(res, 'compress_images (temporary .cit task)'), isError: res.isError };
  } finally {
    buildTempDirCleanup(dir)();
  }
}

async function runTask(args) {
  if (typeof args.task !== 'string' || !args.task.trim()) throw new Error('task is required');
  const task = ensureSingleLine('task', args.task.trim());
  try {
    if (!fs.statSync(task).isFile()) throw new Error('not a file');
  } catch {
    throw new Error(`task file does not exist: ${task}`);
  }
  const cliArgs = [`task=${task}`];
  if (args.set && typeof args.set === 'object') {
    const keys = Object.keys(args.set).sort();
    for (const k of keys) {
      const key = k.includes('.') ? k : `Convert.${k}`;
      if (!key.toLowerCase().startsWith('convert.')) throw new Error(`set key must be in the Convert section: ${k}`);
      const val = ensureSingleLine(`set[${k}]`, args.set[k]);
      cliArgs.push(`--set=${key}=${val}`);
    }
  }
  if (args.var && typeof args.var === 'object') {
    for (const k of Object.keys(args.var).sort()) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) throw new Error(`invalid variable name: ${k}`);
      cliArgs.push(`--var=${k}=${ensureSingleLine(`var[${k}]`, args.var[k])}`);
    }
  }
  const res = await executeCLI(cliArgs);
  return { text: formatResult(res, 'run_task'), isError: res.isError };
}

export async function callTool(name, args = {}) {
  try {
    if (name === 'convert_images') return await runConvert(args);
    if (name === 'resize_images') return await runResize(args);
    if (name === 'compress_images') return await runCompress(args);
    if (name === 'run_task') return await runTask(args);
    if (name === 'version') {
      let bin = '';
      try { bin = resolveBinary(); } catch (e) { return { text: `${SERVER_NAME} ${SERVER_VERSION}\nbatchimageconverter: not found (${e.message})`, isError: false }; }
      return { text: `${SERVER_NAME} ${SERVER_VERSION}\nbatchimageconverter: ${bin}`, isError: false };
    }
    return { text: `unknown tool: ${name}`, isError: true };
  } catch (err) {
    return { text: err.message || String(err), isError: true };
  }
}

function handleRequest(msg) {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') {
    return jsonRpcError(null, -32600, 'invalid request');
  }
  if (!hasId(msg.id)) {
    // notification, e.g. notifications/initialized
    return null;
  }
  switch (msg.method) {
    case 'initialize':
      return jsonRpcResult(msg.id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION }
      });
    case 'ping':
      return jsonRpcResult(msg.id, {});
    case 'tools/list':
      return jsonRpcResult(msg.id, { tools: toolsList() });
    case 'tools/call':
      return handleCall(msg);
    default:
      return jsonRpcError(msg.id, -32601, `method not found: ${msg.method}`);
  }
}

async function handleCall(msg) {
  const params = msg.params || {};
  const name = params.name;
  const args = params.arguments || {};
  const res = await callTool(name, args);
  return jsonRpcResult(msg.id, {
    content: [{ type: 'text', text: res.text }],
    isError: res.isError
  });
}

function send(obj) {
  if (!obj) return;
  process.stdout.write(JSON.stringify(obj) + '\n');
}

async function serve() {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', async (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      send(jsonRpcError(null, -32700, 'parse error'));
      return;
    }
    try {
      if (msg && msg.method === 'tools/call') {
        const resp = await handleCall(msg);
        send(resp);
      } else {
        send(handleRequest(msg));
      }
    } catch (err) {
      send(jsonRpcError(msg && msg.id, -32603, err.message || String(err)));
    }
  });
  rl.on('close', () => process.exit(0));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  serve().catch((err) => {
    process.stderr.write(`batchimageconverter-mcp: ${err.message || err}\n`);
    process.exit(1);
  });
}
