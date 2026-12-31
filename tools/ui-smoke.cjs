#!/usr/bin/env node
// Headless-Chrome CDP smoke for the local UI. Needs a valid local session.
// Starts its own server + a throwaway Chrome profile; does not write credentials or screenshots.
// Run: node tools/ui-smoke.cjs
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const WebSocket = require('ws');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.UI_SMOKE_PORT || 38220);
const CDP_PORT = Number(process.env.UI_SMOKE_CDP_PORT || 9223);
const BASE = `http://127.0.0.1:${PORT}`;
const sessionFile = process.env.FEISHU_SESSION_JSON || path.join(ROOT, 'demo', 'session.local.json');
const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
if (!fs.existsSync(sessionFile)) { console.error('missing session:', sessionFile); process.exit(1); }
if (!fs.existsSync(CHROME)) { console.error('missing chrome:', CHROME); process.exit(1); }

let pass = 0, fail = 0, server, chrome, ws;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'feishu-ui-smoke-'));
const pending = new Map();
let nextId = 0;
const exceptions = [];
const consoleErrors = [];
let send;

function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log('PASS', name, detail); }
  else { fail++; console.log('FAIL', name, detail); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitHttp(url, timeout = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try { const r = await fetch(url); if (r.ok) return r; } catch {}
    await sleep(200);
  }
  throw new Error('timeout waiting ' + url);
}
async function evalVal(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'evaluate exception');
  return r.result ? r.result.value : undefined;
}
async function waitFor(expr, timeout = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try { const v = await evalVal(expr); if (v) return v; } catch {}
    await sleep(200);
  }
  throw new Error('timeout waiting for: ' + expr);
}
async function click(sel) { await evalVal(`(()=>{ const e=document.querySelector(${JSON.stringify(sel)}); if(!e) throw new Error('not found '+${JSON.stringify(sel)}); e.click(); return true; })()`); }
async function closeDialog(sel) { await evalVal(`(()=>{ const d=document.querySelector(${JSON.stringify(sel)}); if(d && d.open) d.close(); return true; })()`); }

(async () => {
  server = spawn(process.execPath, [path.join(ROOT, 'demo', 'server.cjs')], {
    stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, PORT: String(PORT) },
  });
  await waitHttp(BASE + '/api/status');

  chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--no-default-browser-check',
    '--remote-allow-origins=*', '--remote-debugging-port=' + CDP_PORT, '--user-data-dir=' + profile, 'about:blank'],
    { stdio: 'ignore' });
  await waitHttp('http://127.0.0.1:' + CDP_PORT + '/json/version');
  const targets = await (await fetch('http://127.0.0.1:' + CDP_PORT + '/json/list')).json();
  const target = targets.find(t => t.type === 'page');
  if (!target) throw new Error('no CDP page target');
  ws = new WebSocket(target.webSocketDebuggerUrl, { perMessageDeflate: false });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId; const timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout ' + method)); }, 15000);
    pending.set(id, { resolve, reject, timer });
    ws.send(JSON.stringify({ id, method, params }));
  });
  ws.on('message', raw => {
    let m; try { m = JSON.parse(String(raw)); } catch { return; }
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id); clearTimeout(p.timer);
      if (m.error) p.reject(new Error(m.error.message)); else p.resolve(m.result);
    } else if (m.method === 'Runtime.exceptionThrown') exceptions.push(m.params.exceptionDetails.text || 'exception');
    else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') consoleErrors.push(m.params.args.map(a => a.value || a.description || '').join(' '));
  });
  await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable');
  await send('Page.navigate', { url: BASE + '/' });
  await waitFor("document.readyState === 'complete'", 20000);
  await waitFor("document.querySelector('#status').textContent.includes('session loaded')", 20000);
  await waitFor("document.querySelectorAll('#chatfilters button').length === 9", 30000);
  await waitFor("document.querySelectorAll('#chatlist > div').length > 1 && !document.querySelector('#chatlist').textContent.includes('加载中')", 30000);

  const filters = await evalVal("[...document.querySelectorAll('#chatfilters button')].map(b=>b.textContent.trim())");
  const chatRows = await evalVal("document.querySelectorAll('#chatlist > div').length");
  const allMatch = String(filters[0] || '').match(/(\d+)\s*$/); const allTotal = allMatch ? Number(allMatch[1]) : 0;
  ok('filter count=9', filters.length === 9, filters.join(' | '));
  ok('filter 全部 matches rows', allTotal === chatRows && chatRows > 0, filters[0] + ' rows=' + chatRows);
  ok('filter 机器人 present', filters.some(x => x.startsWith('机器人 ')), filters.filter(x => x.includes('机器人')).join(','));
  ok('filter @我 present', filters.some(x => x.startsWith('@我 ')), filters.filter(x => x.includes('@我')).join(','));
  ok('chat rows counted', chatRows === allTotal && chatRows > 0, 'rows=' + chatRows);
  const stickerImageSmoke = JSON.parse(await evalVal("fetch('/api/image?chat_id=7714551248480931093&message_id=7717690858882993154').then(async r=>JSON.stringify({status:r.status,ct:r.headers.get('content-type'),len:(await r.arrayBuffer()).byteLength}))"));
  ok('sticker image endpoint returns PNG', stickerImageSmoke.status === 200 && stickerImageSmoke.ct === 'image/png' && stickerImageSmoke.len === 147234, JSON.stringify(stickerImageSmoke));

  await evalVal("(()=>{const rows=[...document.querySelectorAll('#chatlist > div')].filter(d=>d.dataset.id);const total=d=>{const m=(d.textContent||'').match(/(\\d+)条/);return m?Number(m[1]):1e9;};const cands=rows.filter(d=>total(d)>=1&&total(d)<=200).sort((a,b)=>total(a)-total(b));const pick=cands[0]||rows[0];if(!pick)return false;pick.click();return total(pick);})()");
  await waitFor("document.querySelectorAll('#messages .msg').length > 0", 60000);
  await waitFor("document.querySelector('#membersbtn').textContent.startsWith('成员 ')", 20000);
  const tabs = await evalVal("[...document.querySelectorAll('#chatTabs button')].map(b=>b.textContent.trim())");
  ok('tabs include 消息/文件/云文档', tabs.some(x => x.startsWith('消息')) && tabs.some(x => x.startsWith('文件 ')) && tabs.some(x => x.startsWith('云文档 ')), tabs.filter(Boolean).length + ' tabs');
  ok('mute button present', (await evalVal("document.querySelector('#mutebtn').textContent")).includes('免打扰'));
  ok('mark unread button present', await evalVal("!!document.querySelector('#markunreadbtn')"));
  const markUnreadChat = await evalVal("String(currentChat || (document.querySelector('#chatlist .sel') && document.querySelector('#chatlist .sel').dataset.id) || '')");
  await evalVal("document.querySelector('#markunreadbtn').click(); true");
  await waitFor("api('/api/feed_unread?limit=100').then(j=>(j.marked_chat_ids||[]).map(String).includes(" + JSON.stringify(markUnreadChat) + "))", 15000);
  ok('mark unread via UI', await evalVal("document.querySelector('#chatlist .sel') && document.querySelector('#chatlist .sel').textContent.includes('标为未读')"));
  await evalVal("document.querySelector('#markunreadbtn').click(); true");
  await waitFor("api('/api/feed_unread?limit=100').then(j=>!(j.marked_chat_ids||[]).map(String).includes(" + JSON.stringify(markUnreadChat) + "))", 15000);
  ok('copy-as-image button present', await evalVal("[...document.querySelectorAll('#messages button')].some(b=>b.textContent==='复制图')"));

  await click('#favbtn'); await waitFor("document.querySelector('#favdlg').open && document.querySelectorAll('#favlist > div').length > 0"); await closeDialog('#favdlg');
  await click('#calbtn'); await waitFor("document.querySelector('#caldlg').open && document.querySelectorAll('#callist > div').length > 0", 20000);
  await click('#calmonthbtn');
  await waitFor("document.querySelector('#calmonthmeta').textContent.includes('个事件') && document.querySelectorAll('#calmonth .calcell').length >= 28", 60000);
  ok('calendar month view loaded', await evalVal("document.querySelectorAll('#calmonth .calcell').length >= 28 && document.querySelector('#calmonthtitle').textContent.includes('年')"));
  await evalVal("(()=>{document.querySelector('#calnewmeta').textContent='';document.querySelector('#calnewtitle').value='UI全天自测（可删）';document.querySelector('#calnewdate').value='2026-12-30';document.querySelector('#calnewstart').value='09:15';document.querySelector('#calnewend').value='09:30';document.querySelector('#calnewallday').checked=true;document.querySelector('#calnewbtn').click();return true;})()");
  await waitFor("document.querySelector('#calnewmeta').textContent.startsWith('已创建：')", 60000);
  const calAllDayKey = String(await evalVal("document.querySelector('#calnewmeta').textContent.replace('已创建：','')"));
  ok('calendar all-day create via UI', await evalVal("api('/api/calendar_events?limit=100').then(j=>(j.events||[]).some(e=>e.unique_key===" + JSON.stringify(calAllDayKey) + " && e.is_all_day===true))") === true);
  await evalVal("post('/api/calendar_event_delete',{calendar_id:document.querySelector('#calpick').value,key:" + JSON.stringify(calAllDayKey) + ",original_time:0}).then(j=>!!j.ok)");
  await waitFor("api('/api/calendar_events?limit=100').then(j=>!(j.events||[]).some(e=>e.unique_key===" + JSON.stringify(calAllDayKey) + "))", 20000);
  await evalVal("(()=>{document.querySelector('#calnewmeta').textContent='';document.querySelector('#calnewtitle').value='UI写功能自测（可删）';document.querySelector('#calnewdesc').value='UI描述第一版';document.querySelector('#calnewdate').value='2026-12-29';document.querySelector('#calnewstart').value='09:15';document.querySelector('#calnewend').value='09:30';document.querySelector('#calnewbtn').click();return true;})()");
  await waitFor("document.querySelector('#calnewmeta').textContent.startsWith('已创建：')", 60000);
  const calCreatedKey = String(await evalVal("document.querySelector('#calnewmeta').textContent.replace('已创建：','')"));
  ok('calendar create via UI', calCreatedKey.length > 10);
  const calDescCreated = await evalVal("api('/api/calendar_events?limit=100').then(j=>{const e=(j.events||[]).find(x=>x.unique_key===" + JSON.stringify(calCreatedKey) + ");return e&&e.ref_id;}).then(ref=>api('/api/calendar_event_detail?ref_id='+encodeURIComponent(ref)).then(d=>d.description||''))");
  ok('calendar description create via UI', calDescCreated === 'UI描述第一版');
  const calEditStarted = await evalVal(`(async()=>{const cid=document.querySelector('#calpick').value;const j=await api('/api/calendar_events?calendar_id='+encodeURIComponent(cid)+'&limit=100');const ev=(j.events||[]).find(e=>String(e.unique_key)===${JSON.stringify(calCreatedKey)});if(!ev)return 'no-event';showCalendarEventDetail(ev);for(let i=0;i<40&&!document.querySelector('#caldesc').textContent.includes('UI描述第一版');i++)await new Promise(r=>setTimeout(r,250));if(!document.querySelector('#caldesc').textContent.includes('UI描述第一版'))return 'no-desc-detail';document.querySelector('#caleditbtn').click();if(document.querySelector('#calnewtitle').value!=='UI写功能自测（可删）')return 'no-prefill';if(document.querySelector('#calnewdesc').value!=='UI描述第一版')return 'no-desc-prefill';document.querySelector('#calnewtitle').value='UI写功能自测-已编辑（可删）';document.querySelector('#calnewdesc').value='UI描述第二版';document.querySelector('#calnewstart').value='09:45';document.querySelector('#calnewend').value='10:00';document.querySelector('#calnewbtn').click();return 'started';})()`);
  ok('calendar description shown in detail', calEditStarted !== 'no-desc-detail');
  await waitFor("document.querySelector('#calnewmeta').textContent.startsWith('已更新：')", 30000);
  const calUpdated = await evalVal("api('/api/calendar_events?limit=100').then(j=>(j.events||[]).some(e=>e.summary==='UI写功能自测-已编辑（可删）'))");
  ok('calendar update via UI', calEditStarted === 'started' && calUpdated === true);
  const calDescUpdated = await evalVal("api('/api/calendar_events?limit=100').then(j=>{const e=(j.events||[]).find(x=>x.unique_key===" + JSON.stringify(calCreatedKey) + ");return e&&e.ref_id;}).then(ref=>api('/api/calendar_event_detail?ref_id='+encodeURIComponent(ref)).then(d=>d.description||''))");
  ok('calendar description update via UI', calDescUpdated === 'UI描述第二版');
  const calDelState = await evalVal(`(async()=>{const cid=document.querySelector('#calpick').value;const j=await api('/api/calendar_events?calendar_id='+encodeURIComponent(cid)+'&limit=100');const ev=(j.events||[]).find(e=>String(e.unique_key)===${JSON.stringify(calCreatedKey)});if(!ev)return 'no-event';window.confirm=()=>true;showCalendarEventDetail(ev);document.querySelector('#caldelbtn').click();for(let i=0;i<40;i++){await new Promise(r=>setTimeout(r,500));if(document.querySelector('#caldelmeta').textContent==='已删除')return 'deleted';}return document.querySelector('#caldelmeta').textContent;})()`);
  ok('calendar delete via UI', calDelState === 'deleted');
  const calLeft = await evalVal("api('/api/calendar_events?limit=100').then(j=>(j.events||[]).filter(e=>String(e.summary||'').includes('UI写功能自测')).length)");
  ok('calendar delete cleanup', calLeft === 0);
  const rsvpSetup = await evalVal(`(async()=>{const cid=document.querySelector('#calpick').value;const start=Math.floor(Date.now()/1000)+6*86400;const j=await post('/api/calendar_event_create',{summary:'UI RSVP自测（可删）',start,end:start+1800,calendar_id:cid,add_self_attendee:true});if(!j.event)return '{}';const l=await api('/api/calendar_events?limit=100');const ev=(l.events||[]).find(e=>String(e.unique_key)===String(j.event.unique_key));return JSON.stringify({key:j.event.unique_key,self:ev&&ev.self_attendee_status});})()`);
  const rsvpEv = JSON.parse(rsvpSetup || '{}');
  const rsvpButtons = await evalVal(`(async()=>{const l=await api('/api/calendar_events?limit=100');const ev=(l.events||[]).find(e=>String(e.unique_key)===${JSON.stringify(rsvpEv.key || '')});if(!ev)return 'no-event';showCalendarEventDetail(ev);return document.querySelector('#calrsvp').style.display!=='none'?[...document.querySelectorAll('#calrsvp button')].map(b=>b.textContent).join(','):'no-rsvp';})()`);
  ok('calendar RSVP actions present', String(rsvpButtons).includes('暂定') && String(rsvpButtons).includes('接受') && String(rsvpButtons).includes('拒绝'));
  await evalVal("(()=>{const b=[...document.querySelectorAll('#calrsvp button')].find(x=>x.textContent==='暂定');b.click();return true;})()");
  await waitFor("document.querySelector('#calrsvpmeta').textContent.includes('已回复')", 20000);
  const rsvpTent = await evalVal(`api('/api/calendar_events?limit=100').then(j=>{const e=(j.events||[]).find(x=>x.unique_key===${JSON.stringify(rsvpEv.key || '')});return e&&e.self_attendee_status;})`);
  ok('calendar RSVP tentative via UI', rsvpTent === 'ATTENDEE_STATUS_TENTATIVE');
  await evalVal("(()=>{const b=[...document.querySelectorAll('#calrsvp button')].find(x=>x.textContent==='接受');b.click();return true;})()");
  await waitFor("document.querySelector('#calrsvpmeta').textContent.includes('已接受')", 20000);
  const rsvpAcc = await evalVal(`api('/api/calendar_events?limit=100').then(j=>{const e=(j.events||[]).find(x=>x.unique_key===${JSON.stringify(rsvpEv.key || '')});return e&&e.self_attendee_status;})`);
  ok('calendar RSVP accept via UI', rsvpAcc === 'ATTENDEE_STATUS_ACCEPT');
  let rsvpDeleted = false;
  for (let attempt = 0; attempt < 3 && !rsvpDeleted; attempt++) {
    await evalVal("(()=>{window.confirm=()=>true;document.querySelector('#caldelbtn').click();return true;})()");
    for (let i = 0; i < 24; i++) {
      await sleep(500);
      const st = await evalVal("document.querySelector('#caldelmeta').textContent");
      if (st === '已删除') { rsvpDeleted = true; break; }
      if (st.startsWith('删除失败')) break;
    }
    if (!rsvpDeleted) await sleep(1200);
  }
  if (!rsvpDeleted) {
    await evalVal(`(async()=>{try{await post('/api/calendar_event_delete',{calendar_id:${JSON.stringify(rsvpEv.cid || '')},key:${JSON.stringify(rsvpEv.key || '')},original_time:0});return true;}catch(e){return false;}})()`);
  }
  const rsvpLeft = await evalVal("api('/api/calendar_events?limit=100').then(j=>(j.events||[]).filter(e=>String(e.summary||'').includes('UI RSVP自测')).length)");
  ok('calendar RSVP cleanup', rsvpLeft === 0);
  const calMoveSetup = await evalVal(`(async()=>{const c=await post('/api/calendar_create',{summary:'UI移动日历自测（可删）',description:'ui move test'});if(!c.calendar)return JSON.stringify({error:'calendar create failed'});const st=Math.floor(Date.now()/1000)+2*86400;const e=await post('/api/calendar_event_create',{summary:'UI移动事件自测（可删）',start:st,end:st+1800,calendar_id:document.querySelector('#calpick').value});if(!e.event)return JSON.stringify({cid:c.calendar.id,error:'event create failed'});return JSON.stringify({cid:c.calendar.id,key:e.event.unique_key,calId:e.event.calendar_id,orig:e.event.original_time||0});})()`);
  const calMove = JSON.parse(calMoveSetup || '{}');
  const cmKey = JSON.stringify(calMove.key || ''), cmCid = JSON.stringify(calMove.cid || '');
  const cmShow = await evalVal(`(async()=>{const j=await api('/api/calendar_events?limit=100');const e=(j.events||[]).find(x=>x.unique_key===${cmKey});if(!e)return 'no-event';showCalendarEventDetail(e);return document.querySelector('#calmove').style.display!=='none'?'shown':'hidden';})()`);
  await waitFor("document.querySelector('#calmovepick').options.length >= 1", 20000);
  ok('calendar move UI control present', cmShow === 'shown');
  await evalVal(`(()=>{const s=document.querySelector('#calmovepick');const o=[...s.options].find(x=>x.value===${cmCid});if(!o)return false;s.value=o.value;document.querySelector('#calmove button').click();return true;})()`);
  await waitFor("document.querySelector('#calmovemeta').textContent.includes('已移动')", 20000);
  const cmMoved = await evalVal(`api('/api/calendar_events?calendar_id='+encodeURIComponent(${cmCid})+'&limit=100').then(j=>(j.events||[]).some(e=>e.unique_key===${cmKey}))`);
  ok('calendar move via UI -> destination calendar', cmMoved === true);
  await evalVal(`post('/api/calendar_event_delete',{calendar_id:${cmCid},key:${cmKey},original_time:${Number(calMove.orig) || 0}}).then(j=>!!j.ok)`);
  await evalVal(`post('/api/calendar_delete',{calendar_id:${cmCid}}).then(j=>!!j.ok)`);
  await waitFor(`api('/api/calendars').then(j=>!(j.calendars||[]).some(c=>String(c.id)===${cmCid}))`, 20000);
  ok('calendar move cleanup', true);
  await evalVal("window.prompt=()=> 'UI新建日历自测（可删）'; (()=>{document.querySelector('#calnewcalbtn').click(); return true;})()");
  await waitFor("document.querySelector('#calcalmeta').textContent.startsWith('已创建：')", 30000);
  let calNewCalOk = false;
  for (let i = 0; i < 4 && !calNewCalOk; i++) {
    try { calNewCalOk = await evalVal("api('/api/calendars').then(j=>(j.calendars||[]).some(c=>c.summary==='UI新建日历自测（可删）'))"); }
    catch (e) { console.log('calendar list retry:', e.message); }
    if (!calNewCalOk) await sleep(600);
  }
  ok('calendar create via UI (new calendar)', calNewCalOk === true);
  await evalVal("window.confirm=()=>true; (()=>{document.querySelector('#caldelcalbtn').click(); return true;})()");
  await waitFor("document.querySelector('#calcalmeta').textContent.startsWith('已删除：')", 30000);
  await waitFor("api('/api/calendars').then(j=>!(j.calendars||[]).some(c=>c.summary==='UI新建日历自测（可删）'))", 20000);
  ok('calendar delete via UI (current calendar)', true);
  await closeDialog('#caldlg');
  await click('#meetbtn'); await waitFor("document.querySelector('#meetdlg').open && document.querySelectorAll('#meetlist > div').length > 0", 30000);
  await waitFor("document.querySelector('#meetlist').textContent.includes('历史会议')", 30000);
  ok('meeting dialog includes history section', (await evalVal("document.querySelector('#meetlist').textContent.includes('历史会议')")));
  ok('instant meeting button present', await evalVal("!!document.querySelector('#newmeetbtn') && document.querySelector('#newmeetbtn').textContent.includes('即时会议') && !!document.querySelector('#newmeetleavebtn')"));
  await closeDialog('#meetdlg');
  await click('#taskbtn'); await waitFor("document.querySelector('#tododlg').open && document.querySelectorAll('#todolist > div').length > 0", 20000);
  ok('todo completed rows show 标记未完成', await evalVal("[...document.querySelectorAll('#todolist button')].some(b=>b.textContent==='标记未完成')"));
  ok('todo editable rows show 编辑', await evalVal("[...document.querySelectorAll('#todolist button')].some(b=>b.textContent==='编辑')"));
  await closeDialog('#tododlg');
  await click('#docbtn'); await waitFor("document.querySelector('#docsdlg').open && document.querySelectorAll('#docslist > div').length > 0", 20000);
  await waitFor("document.querySelector('#docstreemeta').textContent.includes('节点') && document.querySelectorAll('#docstree a').length >= 10", 30000);
  ok('cloud docs tree loaded', await evalVal("document.querySelectorAll('#docstree a').length >= 10"));
  await click('#driverootbtn');
  await waitFor("document.querySelector('#driverootmeta').textContent.includes('共享文件夹') && document.querySelectorAll('#driveroot a').length >= 20", 60000);
  ok('cloud drive root loaded', await evalVal("document.querySelector('#driverootmeta').textContent.includes('共享文件夹 21') && document.querySelectorAll('#driveroot a').length >= 20"));
  const docContentSmoke = await evalVal("(async()=>{const h=await api('/api/docs_history?count=30');const cands=(h.docs||[]).filter(x=>x.doc_type==='WIKI').slice(0,8);let d=null,c=null;for(const x of cands){try{const y=await api('/api/doc_content?token='+encodeURIComponent(x.doc_id)+'&max_pages=20');if(y&&y.ok&&y.length>1000){d=x;c=y;break;}}catch(e){}}if(!d)return 'no-usable-wiki';openDocContent(d.doc_id,d.title);return JSON.stringify({ok:!!c.ok,len:c.length,blocks:c.block_count,complete:c.complete});})()");
  const docContentInfo = JSON.parse(docContentSmoke || '{}');
  ok('cloud doc content via client_vars', docContentInfo.ok === true && docContentInfo.len > 1000 && docContentInfo.blocks > 0 && docContentInfo.complete === true, JSON.stringify(docContentInfo));
  await waitFor("document.querySelector('#doccontentdlg').open && document.querySelector('#doccbody').textContent.length > 1000", 30000);
  ok('cloud doc content modal loaded', await evalVal("document.querySelector('#doccontentdlg').open && document.querySelector('#doccbody').textContent.length > 1000"));
  ok('cloud doc comments button present', await evalVal("!!document.querySelector('#doccommentsbtn')"));
  await evalVal("document.querySelector('#doccommentsbtn').click(); true");
  await waitFor("document.querySelector('#doccommentsout').textContent.startsWith('评论 ') && !document.querySelector('#doccommentsout').textContent.includes('加载中')", 20000);
  ok('cloud doc comments loaded via UI', await evalVal("document.querySelector('#doccommentsout').textContent.startsWith('评论 ')"));
  ok('cloud doc rename button present', await evalVal("!!document.querySelector('#doccrenamebtn') && String(document.querySelector('#doccrenamebtn').dataset.token || '').length > 0"));
  await evalVal("document.querySelector('#doccontentdlg').close(); true");
  await closeDialog('#docsdlg');
  await click('#mailbtn'); await waitFor("document.querySelector('#maildlg').open && document.querySelector('#maillist').textContent.includes('收件人')", 30000);
  ok('mail dialog list loaded', (await evalVal("document.querySelector('#mailbadge').textContent.includes('未读线程')")));
  ok('mail row actions present', await evalVal("(()=>{const bs=[...document.querySelectorAll('#maillist > div button')];return bs.some(b=>/标为已读|标为未读/.test(b.textContent))&&bs.some(b=>b.textContent==='删除');})()"));
  const mailBefore = (await (await fetch(BASE + '/api/mail_list?label=INBOX&limit=1')).json()).threads[0];
  const mailWasUnread = !!mailBefore.unread;
  ok('mail read toggle label matches state', await evalVal("document.querySelector('#maillist > div button').textContent===" + JSON.stringify(mailWasUnread ? '标为已读' : '标为未读')));
  await evalVal("document.querySelector('#maillist > div button').click(); true");
  await waitFor("api('/api/mail_list?label=INBOX&limit=20').then(j=>{const t=(j.threads||[]).find(x=>x.thread_id===" + JSON.stringify(mailBefore.thread_id) + "); return !!t && t.unread===" + (!mailWasUnread) + ";})", 20000);
  await waitFor("document.querySelector('#maillist > div button').textContent===" + JSON.stringify(mailWasUnread ? '标为未读' : '标为已读'), 20000);
  ok('mail read toggle via UI', true);
  await evalVal("document.querySelector('#maillist > div button').click(); true");
  await waitFor("api('/api/mail_list?label=INBOX&limit=20').then(j=>{const t=(j.threads||[]).find(x=>x.thread_id===" + JSON.stringify(mailBefore.thread_id) + "); return !!t && t.unread===" + mailWasUnread + ";})", 20000);
  await waitFor("document.querySelector('#maillist > div button').textContent===" + JSON.stringify(mailWasUnread ? '标为已读' : '标为未读'), 20000);
  ok('mail read state restored via UI', true);
  await evalVal("(()=>{const d=[...document.querySelectorAll('#maillist > div')].find(x=>x.title===" + JSON.stringify(mailBefore.thread_id) + "); if(!d) throw new Error('mail row not found'); const b=[...d.querySelectorAll('button')].find(x=>x.textContent==='归档'); if(!b) throw new Error('archive button not found'); b.click(); return true;})()");
  await waitFor("document.querySelector('#mailmeta').textContent.includes('已归档')", 20000);
  await waitFor("api('/api/mail_thread_meta?thread_id='+encodeURIComponent(" + JSON.stringify(mailBefore.thread_id) + ")).then(j=>j.status && j.status.isArchived===true)", 20000);
  await waitFor("!document.querySelector('#maillist').textContent.includes('加载中') && ![...document.querySelectorAll('#maillist > div')].some(x=>x.title===" + JSON.stringify(mailBefore.thread_id) + ")", 20000);
  ok('mail archive via UI', true);
  await evalVal("(()=>{const sel=document.querySelector('#mailfolder'); const o=[...sel.options].find(x=>x.value==='label:ARCHIVED'); if(!o) throw new Error('ARCHIVED option missing'); sel.value=o.value; loadMailList(true); return true;})()");
  await waitFor("(()=>{const d=[...document.querySelectorAll('#maillist > div')].find(x=>x.title===" + JSON.stringify(mailBefore.thread_id) + "); return !!d && [...d.querySelectorAll('button')].some(b=>b.textContent==='取消归档');})()", 20000);
  ok('mail archived row shows unarchive button', true);
  await evalVal("(()=>{const d=[...document.querySelectorAll('#maillist > div')].find(x=>x.title===" + JSON.stringify(mailBefore.thread_id) + "); const b=[...d.querySelectorAll('button')].find(x=>x.textContent==='取消归档'); b.click(); return true;})()");
  await waitFor("document.querySelector('#mailmeta').textContent.includes('已取消归档')", 20000);
  await waitFor("api('/api/mail_thread_meta?thread_id='+encodeURIComponent(" + JSON.stringify(mailBefore.thread_id) + ")).then(j=>j.status && !j.status.isArchived && j.label_ids.includes('INBOX'))", 20000);
  await waitFor("!document.querySelector('#maillist').textContent.includes('加载中') && ![...document.querySelectorAll('#maillist > div')].some(x=>x.title===" + JSON.stringify(mailBefore.thread_id) + ")", 20000);
  ok('mail unarchive via UI -> INBOX', true);
  await evalVal("(()=>{const sel=document.querySelector('#mailfolder'); sel.value='label:INBOX'; loadMailList(true); return true;})()");
  await waitFor("document.querySelectorAll('#maillist > div[title]').length > 0", 20000);
  await evalVal("window.confirm=()=>true; (()=>{const d=[...document.querySelectorAll('#maillist > div')].find(x=>x.title===" + JSON.stringify(mailBefore.thread_id) + "); if(!d) throw new Error('mail row not found'); const b=[...d.querySelectorAll('button')].find(x=>x.textContent==='删除'); if(!b) throw new Error('delete button not found'); b.click(); return true;})()");
  await waitFor("document.querySelector('#mailmeta').textContent.includes('已移到已删除')", 20000);
  await waitFor("api('/api/mail_list?label=TRASH&limit=20').then(j=>(j.threads||[]).some(t=>t.thread_id===" + JSON.stringify(mailBefore.thread_id) + "))", 20000);
  await waitFor("!document.querySelector('#maillist').textContent.includes('加载中') && ![...document.querySelectorAll('#maillist > div')].some(x=>x.title===" + JSON.stringify(mailBefore.thread_id) + ")", 20000);
  ok('mail delete via UI -> TRASH', true);
  await evalVal("(()=>{const sel=document.querySelector('#mailfolder'); const o=[...sel.options].find(x=>x.value==='label:TRASH'); if(!o) throw new Error('TRASH option missing'); sel.value=o.value; loadMailList(true); return true;})()");
  await waitFor("(()=>{const d=[...document.querySelectorAll('#maillist > div')].find(x=>x.title===" + JSON.stringify(mailBefore.thread_id) + "); return !!d && [...d.querySelectorAll('button')].some(b=>b.textContent==='恢复');})()", 20000);
  ok('mail trash row shows restore button', true);
  await evalVal("(()=>{const d=[...document.querySelectorAll('#maillist > div')].find(x=>x.title===" + JSON.stringify(mailBefore.thread_id) + "); const b=[...d.querySelectorAll('button')].find(x=>x.textContent==='恢复'); b.click(); return true;})()");
  await waitFor("api('/api/mail_list?label=INBOX&limit=20').then(j=>{const t=(j.threads||[]).find(x=>x.thread_id===" + JSON.stringify(mailBefore.thread_id) + "); return !!t && !t.status.isDeleted;})", 20000);
  await waitFor("!document.querySelector('#maillist').textContent.includes('加载中') && ![...document.querySelectorAll('#maillist > div')].some(x=>x.title===" + JSON.stringify(mailBefore.thread_id) + ")", 20000);
  ok('mail restore via UI -> INBOX', true);
  await evalVal("(()=>{const sel=document.querySelector('#mailfolder'); sel.value='label:INBOX'; loadMailList(true); return true;})()");
  await waitFor("document.querySelectorAll('#maillist > div[title]').length > 0", 20000);
  await evalVal("(()=>{const rows=[...document.querySelectorAll('#maillist > div[title]')];if(!rows.length)throw new Error('no mail rows');const b=rows.reduce((x,y)=>((y.textContent||'').length>(x.textContent||'').length?y:x),rows[0]);b.click();return true;})()");
  await waitFor("document.querySelector('#maildetaildlg').open && document.querySelector('#maildbody').textContent.length > 0 && !document.querySelector('#maildbody').textContent.includes('加载正文中')", 30000);
  const mailBodyState = await evalVal("document.querySelector('#maildbody').textContent");
  ok('mail detail body loaded', mailBodyState.length > 0 && !mailBodyState.startsWith('正文加载失败'), mailBodyState.startsWith('正文加载失败') ? String(mailBodyState).slice(0, 80) : '');
  await waitFor("getComputedStyle(document.querySelector('#maildfull')).display !== 'none'", 10000);
  await click('#maildfull');
  await waitFor("document.querySelector('#maildbody').textContent.length > 1000", 10000);
  ok('mail full HTML text loaded', await evalVal("document.querySelector('#maildbody').textContent.length > 1000"));
  await closeDialog('#maildetaildlg');
  const selfMailAddress = await evalVal("api('/api/profile').then(p=>p.email||'')");
  await click('#mailcomposebtn'); await waitFor("document.querySelector('#mailcomposedlg').open", 10000);
  ok('mail compose dialog opens', true);
  await evalVal(`(()=>{document.querySelector('#mailcto').value=${JSON.stringify(selfMailAddress)};document.querySelector('#mailcsubject').value='Feishu Open Client UI mail_send 自测（可删）';document.querySelector('#mailcbody').value='UI mail_send 自测正文。';document.querySelector('#mailcsend').click();return true;})()`);
  await waitFor("document.querySelector('#mailcmeta').textContent.startsWith('已发送：')", 30000);
  await waitFor("api('/api/mail_list?label=INBOX&limit=50').then(j=>(j.threads||[]).some(t=>/UI mail_send 自测/.test(t.subject||'')&&(t.label_ids||[]).includes('SENT')))", 30000);
  const uiMailSent = await evalVal("api('/api/mail_list?label=INBOX&limit=50').then(j=>(j.threads||[]).find(t=>/UI mail_send 自测/.test(t.subject||''))||null)");
  ok('mail send via UI', !!uiMailSent && (uiMailSent.label_ids || []).includes('SENT'));
  if (uiMailSent) {
    await evalVal(`post('/api/mail_status',{thread_id:${JSON.stringify(uiMailSent.thread_id)},old_status:${JSON.stringify(uiMailSent.status)},new_status:Object.assign({},${JSON.stringify(uiMailSent.status)},{isDeleted:true})})`);
    await waitFor(`api('/api/mail_list?label=TRASH&limit=20').then(j=>(j.threads||[]).some(t=>t.thread_id===${JSON.stringify(uiMailSent.thread_id)}))`, 20000);
  }
  ok('mail send UI cleanup -> TRASH', !!uiMailSent);
  ok('mail empty trash button present', await evalVal("!!document.querySelector('#mailemptytrashbtn') && document.querySelector('#mailemptytrashbtn').textContent.includes('清空已删除')"));
  await evalVal("(()=>{const d=document.querySelector('#mailcomposedlg'); d.close(); return true;})()");
  await closeDialog('#maildlg');
  await click('#contactsbtn'); await waitFor("document.querySelector('#contactsdlg').open && document.querySelector('#contactsmeta').textContent.includes('个人联系人 5')", 30000);
  ok('contacts dialog org + personal loaded', (await evalVal("document.querySelector('#orglist').textContent.includes('负责人')")));
  await closeDialog('#contactsdlg');
  await click('#workbenchbtn'); await waitFor("document.querySelector('#workdlg').open && document.querySelector('#workmeta').textContent.includes('工作台入口 17') && document.querySelectorAll('#botlist > div').length > 50", 30000);
  ok('workbench widgets/bots/oncalls loaded', (await evalVal("document.querySelectorAll('#botlist > div').length > 50 && document.querySelector('#oncalllist').textContent.includes('置顶') && document.querySelectorAll('#navorder > span').length >= 5")));
﻿  const oncallClick = await evalVal("(()=>{const d=document.querySelector('#oncalllist > div'); if(!d)return 'no-row'; d.click(); return 'clicked';})()");
  await waitFor("document.querySelector('#oncalldlg').open && document.querySelector('#oncallhours').textContent.includes('服务时间')", 10000);
  ok('oncall detail dialog loads', oncallClick === 'clicked' && await evalVal("document.querySelector('#oncalldlg').open && document.querySelector('#oncallhours').textContent.includes('服务时间') && document.querySelector('#oncalltitle').textContent.length > 0"));
  ok('oncall enter button present', await evalVal("!!document.querySelector('#oncallenterbtn') && String(document.querySelector('#oncallenterbtn').dataset.id || '').length > 0"));
  const oncallChatBefore = await evalVal("String(currentChat || '')");
  await evalVal("document.querySelector('#oncallenterbtn').click(); true");
  await waitFor("String(currentChat || '') !== " + JSON.stringify(oncallChatBefore) + " && document.querySelector('#meta').textContent.includes(String(currentChat || '')) && !document.querySelector('#messages').textContent.includes('加载中') && document.querySelectorAll('#messages .msg').length > 0 && !document.querySelector('#oncalldlg').open && (()=>{const s=document.querySelector('#chatlist .sel'); return !!s && String(s.dataset.id || '') === String(currentChat || '');})()", 30000);
  ok('oncall entry switches main chat', await evalVal("String(currentChat || '') !== " + JSON.stringify(oncallChatBefore) + " && document.querySelector('#meta').textContent.includes(String(currentChat || '')) && !document.querySelector('#messages').textContent.includes('加载中') && document.querySelectorAll('#messages .msg').length > 0 && !document.querySelector('#oncalldlg').open && (()=>{const s=document.querySelector('#chatlist .sel'); return !!s && String(s.dataset.id || '') === String(currentChat || '');})()"));
  await evalVal("document.querySelector('#refresh').click(); true");
  await waitFor("(()=>{const s=document.querySelector('#chatlist .sel'); return !!s && String(s.dataset.id || '') === String(currentChat || '');})() && !document.querySelector('#chatlist').textContent.includes('加载中')", 30000);
  ok('oncall synthetic row survives chat reload', await evalVal("(()=>{const s=document.querySelector('#chatlist .sel'); return !!s && String(s.dataset.id || '') === String(currentChat || '');})()"));
  await waitFor("document.querySelector('#navorder').textContent.includes('豆包工作') && document.querySelector('#navorder').textContent.includes('多维表格')", 10000);
  ok('nav app localized names loaded', await evalVal("document.querySelector('#navorder').textContent.includes('豆包工作') && document.querySelector('#navorder').textContent.includes('多维表格')"));
  await closeDialog('#workdlg');
  await click('#bitablebtn'); await waitFor("document.querySelector('#bitabledlg').open && document.querySelectorAll('#btlist > div').length > 0", 60000);
  await click('#btlist > div');
  await waitFor("document.querySelector('#btdetail').style.display !== 'none' && document.querySelectorAll('#btgrid tbody tr').length > 0 && document.querySelectorAll('#bttables button').length > 0", 60000);
  ok('bitable list + table grid loaded', await evalVal("document.querySelectorAll('#btgrid tbody tr').length > 0 && document.querySelectorAll('#bttables button').length > 0"));
  await closeDialog('#bitabledlg');
  await click('#membersbtn'); await waitFor("document.querySelector('#memdlg').open && document.querySelectorAll('#memlist > div').length > 0", 20000);
  await evalVal("document.querySelector('#memfilter').value='__no_such_member__'; document.querySelector('#memfilter').dispatchEvent(new Event('input')); true");
  ok('member filter empty result', (await evalVal("document.querySelector('#memlist').textContent")).includes('无匹配成员'));
  await closeDialog('#memdlg');
  const serverSearchUi = async (scope, q, label) => {
    await evalVal(`(()=>{document.querySelector('#q').value=${JSON.stringify(q)};document.querySelector('#searchscope').value=${JSON.stringify(scope)};document.querySelector('#searchserver').click();return true;})()`);
    await waitFor(`document.querySelector('#meta').textContent.includes('服务端搜索[${label}]') && !document.querySelector('#messages').textContent.includes('正在服务端搜索')`, 20000);
    return await evalVal("document.querySelector('#messages').textContent");
  };
  const srUser = await serverSearchUi('user', '贾', '联系人');
  ok('server search scope user via UI', srUser.includes('[user]') && srUser.length > 20);
  const srWiki = await serverSearchUi('wiki', '周报', '文档');
  ok('server search scope wiki via UI', srWiki.includes('[wiki]') && srWiki.length > 20);
  const srApp = await serverSearchUi('app', '多维表格', '应用');
  ok('server search scope app via UI', srApp.includes('[app]') && srApp.length > 20);
  const srMsg = await serverSearchUi('message', '的', '消息');
  await waitFor("document.querySelector('#searchmore').style.display !== 'none' && !document.querySelector('#searchmore').disabled && document.querySelectorAll('#messages .msg').length > 0", 20000);
  const msgBeforeMore = await evalVal("document.querySelectorAll('#messages .msg').length");
  await evalVal("document.querySelector('#searchmore').click(); true");
  await waitFor(`document.querySelectorAll('#messages .msg').length > ${msgBeforeMore} && !document.querySelector('#searchmore').disabled`, 30000);
  const msgAfterMore = await evalVal("document.querySelectorAll('#messages .msg').length");
  ok('server search message load-more via UI', srMsg.includes('[message]') && msgAfterMore > msgBeforeMore, `before=${msgBeforeMore} after=${msgAfterMore}`);
  await click('#chatinfobtn'); await waitFor("document.querySelector('#chatdlg').open && document.querySelector('#chatinfo').textContent.length > 20", 20000); await closeDialog('#chatdlg');

  ok('no uncaught exceptions', exceptions.length === 0, exceptions.slice(0, 3).join(' | '));
  ok('no console errors', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) process.exitCode = 1;
})().catch(async e => {
  console.error('ui-smoke error:', e.stack || e.message);
  if (exceptions.length) console.error('page exceptions:', exceptions.slice(0, 5).join(' | '));
  if (consoleErrors.length) console.error('console errors:', consoleErrors.slice(0, 5).join(' | '));
  try { console.error('messages state:', await evalVal("document.querySelector('#messages').textContent.slice(0, 300)")); } catch {}
  try { console.error('meta state:', await evalVal("document.querySelector('#meta').textContent")); } catch {}
  try { console.error('calnewmeta state:', await evalVal("document.querySelector('#calnewmeta').textContent")); } catch {}
  try { console.error('calcalmeta state:', await evalVal("document.querySelector('#calcalmeta').textContent")); } catch {}
  process.exitCode = 1;
}).finally(() => {
  try { if (ws) ws.close(); } catch {}
  try { if (chrome && chrome.pid) spawnSync('taskkill', ['/pid', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  try {
    const ps = "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like ('*' + $env:UI_SMOKE_PROFILE + '*') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";
    spawnSync('powershell.exe', ['-NoProfile', '-Command', ps], { stdio: 'ignore', timeout: 15000, env: { ...process.env, UI_SMOKE_PROFILE: profile } });
  } catch {}
  try { if (server && server.pid) server.kill(); } catch {}
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  for (let i = 0; i < 20 && fs.existsSync(profile); i++) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
});
