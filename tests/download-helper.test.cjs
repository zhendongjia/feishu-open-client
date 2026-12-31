#!/usr/bin/env node
// Offline, credential-free tests for the cross-machine download helper and its client.
// Run: node tests/download-helper.test.cjs
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { downloadFileFromHelper } = require('../demo/download-helper-client.cjs');

const ROOT = path.resolve(__dirname, '..');
const HELPER = path.join(ROOT, 'demo', 'download-helper.cjs');
// Test-only placeholder (not a credential); long enough to permit a non-loopback bind.
const TOKEN = 'offline-helper-test-token-0123456789abcdef';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
  });
}

function waitExit(child, ms = 4000) {
  return new Promise((resolve) => {
    if (child.exitCode !== null) return resolve(child.exitCode);
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      resolve(null);
    }, ms);
    child.once('exit', (code) => { clearTimeout(timer); resolve(code); });
  });
}

function withTempSession(body = { cookie: 'offline', auth: {} }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feishu-helper-test-'));
  const file = path.join(dir, 'session.json');
  fs.writeFileSync(file, JSON.stringify(body));
  return { dir, file, cleanup: () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} } };
}

async function startHelper(port, tmp) {
  const child = spawn(process.execPath, [HELPER], {
    cwd: ROOT,
    env: {
      ...process.env,
      FEISHU_HELPER_SESSION_JSON: tmp.file,
      FEISHU_HELPER_TOKEN: TOKEN,
      FEISHU_HELPER_HOST: '127.0.0.1',
      FEISHU_HELPER_PORT: String(port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += String(d); });
  child.stdout.on('data', () => {});
  const base = `http://127.0.0.1:${port}`;
  try {
    // The helper loads the protobuf/multipipe modules at startup (~5-8s on Windows).
    for (let i = 0; i < 200; i++) {
      if (child.exitCode !== null) throw new Error('helper exited early: ' + stderr.slice(-400));
      try {
        const r = await fetch(base + '/health');
        if (r.ok) return { base, child };
      } catch {}
      await sleep(100);
    }
    throw new Error('helper did not become ready: ' + stderr.slice(-400));
  } catch (e) {
    try { child.kill(); } catch {}
    await waitExit(child);
    throw e;
  }
}

async function stopHelper(helper) {
  try { helper.child.kill(); } catch {}
  await waitExit(helper.child);
}

function runHelperExpectExit(envOverride, tmp) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [HELPER], {
      cwd: ROOT,
      env: {
        ...process.env,
        FEISHU_HELPER_SESSION_JSON: tmp.file,
        FEISHU_HELPER_HOST: '127.0.0.1',
        FEISHU_HELPER_PORT: '3399',
        ...envOverride,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += String(d); });
    child.stdout.on('data', () => {});
    // Failure paths still load the heavy modules before checking the token.
    const timer = setTimeout(() => { try { child.kill(); } catch {} reject(new Error('helper did not exit: ' + stderr.slice(-300))); }, 20000);
    child.once('exit', (code) => { clearTimeout(timer); resolve({ code, stderr }); });
    child.once('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

async function withMock(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn(base);
  } finally {
    if (server.closeAllConnections) server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

function sendJson(res, status, obj, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    ...extraHeaders,
  });
  res.end(body);
}

const tests = [];
function test(name, fn) { tests.push([name, fn]); }

test('helper enforces health, bearer token, ids and method before touching Feishu', async () => {
  const tmp = withTempSession();
  const port = await freePort();
  let helper;
  try {
    helper = await startHelper(port, tmp);

    const health = await fetch(helper.base + '/health');
    assert.equal(health.status, 200);
    const hj = await health.json();
    assert.equal(hj.ok, true);
    assert.equal(hj.service, 'feishu-download-helper');
    assert.equal(hj.auth_required, true);

    const noAuth = await fetch(helper.base + '/api/file?chat_id=1&message_id=2');
    assert.equal(noAuth.status, 401);

    const wrongAuth = await fetch(helper.base + '/api/file?chat_id=1&message_id=2', {
      headers: { authorization: 'Bearer ' + 'y'.repeat(TOKEN.length) },
    });
    assert.equal(wrongAuth.status, 401);

    const auth = { authorization: 'Bearer ' + TOKEN };
    const badId = await fetch(helper.base + '/api/file?chat_id=abc&message_id=2', { headers: auth });
    assert.equal(badId.status, 400);

    const post = await fetch(helper.base + '/api/file?chat_id=1&message_id=2', { method: 'POST', headers: auth });
    assert.equal(post.status, 405);

    const unknown = await fetch(helper.base + '/not-a-route', { headers: auth });
    assert.equal(unknown.status, 404);
  } finally {
    if (helper) await stopHelper(helper);
    tmp.cleanup();
  }
});

test('helper refuses to start without a token or with a short non-loopback token', async () => {
  const tmp = withTempSession();
  try {
    const noToken = await runHelperExpectExit({ FEISHU_HELPER_TOKEN: '' }, tmp);
    assert.equal(noToken.code, 2);
    assert.match(noToken.stderr, /FEISHU_HELPER_TOKEN is required/);

    const shortNonLoopback = await runHelperExpectExit({
      FEISHU_HELPER_HOST: '0.0.0.0', FEISHU_HELPER_TOKEN: 'x'.repeat(20),
    }, tmp);
    assert.equal(shortNonLoopback.code, 2);
    assert.match(shortNonLoopback.stderr, /refusing to bind a non-loopback address/);
  } finally {
    tmp.cleanup();
  }
});

test('proxy accepts a legitimate JSON attachment from the helper', async () => {
  let seen = null;
  await withMock((req, res) => {
    seen = { url: req.url, auth: req.headers.authorization || '' };
    sendJson(res, 200, { answer: 42 }, {
      'x-feishu-download-helper': 'official-desktop',
      'x-feishu-file-name': encodeURIComponent('配置.json'),
      'x-feishu-file-mime': 'application/json',
    });
  }, async (base) => {
    const f = await downloadFileFromHelper('123', '456', {
      helperUrl: base + '/', token: TOKEN,
    });
    assert.deepEqual(JSON.parse(f.buffer.toString('utf8')), { answer: 42 });
    assert.equal(f.name, '配置.json');
    assert.equal(f.mime, 'application/json');
    assert.equal(f.contentType, 'application/json');
    assert.equal(f.size, f.buffer.length);
    assert.equal(f.fsUnit, '');
    assert.equal(seen.auth, 'Bearer ' + TOKEN);
    assert.equal(seen.url, '/api/file?chat_id=123&message_id=456');
  });
});

test('proxy maps a helper 403 policy response to a structured policy error', async () => {
  await withMock((req, res) => {
    sendJson(res, 403, {
      error: 'remote official-client download failed',
      status: 403,
      code: 321001,
      policy_blocked: true,
      user_err_message: '由于管理员设定的权限限制，你无法下载',
    });
  }, async (base) => {
    await assert.rejects(
      downloadFileFromHelper('123', '456', { helperUrl: base, token: TOKEN }),
      (e) => {
        assert.equal(e.status, 403);
        assert.equal(e.upstreamStatus, 403);
        assert.equal(e.code, 321001);
        assert.equal(e.policyBlocked, true);
        assert.match(e.message, /管理员设定的权限限制/);
        return true;
      },
    );
  });
});

test('proxy keeps the helper HTTP status and separates the upstream detail', async () => {
  await withMock((req, res) => {
    sendJson(res, 502, {
      error: 'remote official-client download failed',
      status: 401,
      code: 'AUTH_EXPIRED',
    });
  }, async (base) => {
    await assert.rejects(
      downloadFileFromHelper('123', '456', { helperUrl: base, token: TOKEN }),
      (e) => {
        assert.equal(e.status, 502);
        assert.equal(e.upstreamStatus, 401);
        assert.equal(e.code, 'AUTH_EXPIRED');
        assert.equal(e.policyBlocked, false);
        assert.match(e.message, /HTTP 502/);
        return true;
      },
    );
  });
});

test('proxy rejects a 200 JSON response that is not a helper file', async () => {
  await withMock((req, res) => {
    sendJson(res, 200, { error: 'wrong service' });
  }, async (base) => {
    await assert.rejects(
      downloadFileFromHelper('123', '456', { helperUrl: base, token: TOKEN }),
      (e) => {
        assert.equal(e.status, 502);
        assert.equal(e.code, 'HELPER_BAD_RESPONSE');
        return true;
      },
    );
  });
});

test('proxy reports an unreachable helper as HTTP 502', async () => {
  const port = await freePort();
  await assert.rejects(
    downloadFileFromHelper('123', '456', { helperUrl: `http://127.0.0.1:${port}`, token: TOKEN, timeoutMs: 2000 }),
    (e) => {
      assert.equal(e.status, 502);
      assert.equal(e.code, 'HELPER_UNREACHABLE');
      assert.match(e.message, /unreachable/);
      return true;
    },
  );
});

(async () => {
  let passed = 0;
  try {
    for (const [name, fn] of tests) {
      await fn();
      passed++;
      console.log('ok - ' + name);
    }
    console.log(`\n${passed} download helper tests passed`);
  } catch (e) {
    console.error('FAIL:', e && e.stack ? e.stack : e);
    process.exitCode = 1;
  }
})();
