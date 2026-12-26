#!/usr/bin/env node
// Credential-hygiene scan for tracked files and git history paths.
// Run: node tools/secret-scan.cjs [--json]
// Exits 1 on any finding. Placeholder example tokens (... or <...>) are allowed.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const JSON_MODE = process.argv.includes('--json');

function git(args) {
  return execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

const tracked = git(['ls-files', '-z']).split('\0').filter(Boolean);
const sensitiveName = /^(?:auth\.json|session\.local\.json|qrlogin\.local\.json|cookie-key\.b64|cookies-shadow\.sqlite|decrypted-cookie-values\.json)$|(?:^|\/)(?:auth|session|qrlogin)\.local\.json$|\.local\//;
const placeholder = /\.\.\.|<[^>]+>|example|placeholder|redacted/i;

const patterns = [
  ['cookie_value', /\b(session|session_list|sl_session|passport_web_did|passport_trace_id|swp_csrf_token|t_beda37|QXV0aHpDb250ZXh0)=([A-Za-z0-9_%+\/=-]{12,})/g],
  ['json_cookie_field', /"(?:cookie|download_cookie|downloadCookie)"\s*:\s*"([^"\n]{25,})"/g],
  ['bearer_token', /Bearer\s+[A-Za-z0-9._-]{20,}/g],
  ['download_cookie_env', /FEISHU_DOWNLOAD_COOKIE\s*=\s*([^\s"'`]{20,})/g],
];

const findings = [];
const trackedSensitive = tracked.filter(f => sensitiveName.test(f));
let scanned = 0, skippedBinary = 0;

for (const rel of tracked) {
  if (/^(?:descriptors\/.*\.desc|node_modules\/)/.test(rel)) { skippedBinary++; continue; }
  let buf;
  try { buf = fs.readFileSync(path.join(ROOT, rel)); } catch { continue; }
  if (buf.includes(0)) { skippedBinary++; continue; }
  const text = buf.toString('utf8');
  scanned++;
  for (const [kind, re] of patterns) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      const value = m[1] || m[0];
      if (placeholder.test(value)) continue;
      const line = text.slice(0, m.index).split('\n').length;
      findings.push({ file: rel, line, kind, preview: String(value).slice(0, 12) + '…' });
    }
  }
}

const histRaw = git(['log', '--all', '--name-only', '--pretty=format:']);
const historySensitivePaths = [...new Set(histRaw.split(/\r?\n/).map(s => s.trim()).filter(Boolean).filter(f => sensitiveName.test(f)))];
const gitignore = fs.existsSync(path.join(ROOT, '.gitignore')) ? fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8') : '';
const ignoreChecks = ['*.local.json', 'auth.json', 'cookie-key.b64', 'cookies-shadow.sqlite', 'decrypted-cookie-values.json']
  .reduce((o, x) => { o[x] = gitignore.split(/\r?\n/).includes(x); return o; }, {});

const report = {
  scannedFiles: scanned,
  skippedBinary,
  trackedSensitiveFiles: trackedSensitive,
  historySensitivePaths,
  findings,
  gitignoreChecks: ignoreChecks,
  pass: findings.length === 0 && trackedSensitive.length === 0 && historySensitivePaths.length === 0 && Object.values(ignoreChecks).every(Boolean),
};

if (JSON_MODE) console.log(JSON.stringify(report, null, 2));
else {
  console.log(`secret-scan: scanned=${scanned} binarySkipped=${skippedBinary} trackedSensitive=${trackedSensitive.length} historySensitive=${historySensitivePaths.length} findings=${findings.length}`);
  console.log('gitignore checks:', JSON.stringify(ignoreChecks));
  for (const f of findings) console.log('FINDING', f.file + ':' + f.line, f.kind, f.preview);
  for (const f of trackedSensitive) console.log('TRACKED SENSITIVE', f);
  for (const f of historySensitivePaths) console.log('HISTORY SENSITIVE', f);
  console.log(report.pass ? 'RESULT PASS' : 'RESULT FAIL');
}
process.exitCode = report.pass ? 0 : 1;
