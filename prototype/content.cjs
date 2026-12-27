// Decode entities.Message.content bytes according to entities.Message.Type.
// Verified by live read-all snapshots on 2026-12-26: IMAGE/POST/VIDEO_CHAT/TEXT decode.
'use strict';
const { decode, serverRoot } = require('./codec.cjs');

const CONTENT_TYPES = {
  TEXT: 'entities.TextContent', POST: 'entities.PostContent', FILE: 'entities.FileContent',
  IMAGE: 'entities.ImageContent', AUDIO: 'entities.AudioContent', MEDIA: 'entities.MediaContent',
  VIDEO_CHAT: 'entities.VideoChatContent', STICKER: 'entities.StickerContent',
  MERGE_FORWARD: 'entities.MergeForwardContent', CALENDAR: 'entities.CalendarContent',
  SHARE_CALENDAR_EVENT: 'entities.ShareCalendarEventContent', LOCATION: 'entities.LocationContent',
  CARD: 'entities.CardContent', HONGBAO: 'entities.HongbaoContent',
  SYSTEM: 'entities.SystemContent', FOLDER: 'entities.FileContent'
};

function textFromRichText(rt) {
  if (!rt) return '';
  if (rt.innerText) return rt.innerText;
  const dict = (rt.elements && rt.elements.dictionary) || {};
  const walk = (id, seen) => {
    if (seen.has(id)) return '';
    seen.add(id);
    const e = dict[id]; if (!e) return '';
    if (e.tag === 'TEXT' && e.property) {
      try { return decode('entities.RichTextElement.TextProperty', Buffer.from(e.property, 'base64'), serverRoot).content || ''; } catch { return ''; }
    }
    if (e.tag === 'AT' && e.property) {
      try { const a = decode('entities.RichTextElement.AtProperty', Buffer.from(e.property, 'base64'), serverRoot); return '@' + (a.userId || a.name || ''); } catch { return '@'; }
    }
    if (e.childIds && e.childIds.length) return e.childIds.map(c => walk(c, seen)).join('');
    return '';
  };
  return (rt.elementIds || []).map(id => walk(id, new Set())).join('');
}

function htmlToText(html) {
  if (!html) return '';
  return String(html)
    .replace(/<figure[\s\S]*?<\/figure>/gi, m => (/<img\b/i.test(m) ? '[图片]\n' : ''))
    .replace(/<img\b[^>]*>/gi, '[图片]\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
    .replace(/<(p|div|li|h[1-6])\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&#39;|&apos;/gi, "'").replace(/&quot;/gi, '"')
    .replace(/\n{3,}/g, '\n\n').replace(/^[ \t]+/gm, '').trim();
}

function collectCardStrings(v, out, depth = 0) {
  if (!v || typeof v !== 'object' || depth > 14) return;
  if (Array.isArray(v)) { for (const x of v) collectCardStrings(x, out, depth + 1); return; }
  for (const k of ['content', 'title', 'text']) {
    if (typeof v[k] === 'string' && v[k].trim() && !out.includes(v[k].trim())) out.push(v[k].trim());
  }
  for (const x of Object.values(v)) if (x && typeof x === 'object') collectCardStrings(x, out, depth + 1);
}

function cardText(decoded) {
  const out = [];
  try { if (decoded.jsonCard) collectCardStrings(JSON.parse(decoded.jsonCard), out); } catch {}
  const headerTitle = decoded.cardHeader && decoded.cardHeader.title;
  if (headerTitle && !out.includes(headerTitle)) out.unshift(headerTitle);
  if (!out.length && decoded.richtext) { const rt = textFromRichText(decoded.richtext); if (rt) out.push(rt); }
  if (!out.length && decoded.cardDesc) out.push(decoded.cardDesc);
  const s = out.join('\n').trim();
  return '[卡片] ' + (s ? (s.length > 1200 ? s.slice(0, 1200) + '…' : s) : '');
}

function systemText(decoded) {
  const vals = decoded.contents || {};
  const tpl = decoded.messageTemplate || '';
  let s = tpl.replace(/\{([^{}]+)\}/g, (m, k) => {
    const v = vals[k];
    if (v == null) return m;
    return typeof v === 'string' ? v : JSON.stringify(v);
  });
  if (!s) s = decoded.type || '系统消息';
  return '[系统] ' + s;
}

function mergeForwardText(decoded) {
  const msgs = decoded.messages || [];
  const preview = [];
  for (const mm of msgs.slice(0, 3)) {
    try {
      let c = mm.content;
      if (Buffer.isBuffer(c)) c = c.toString('base64');
      else if (c && typeof c !== 'string') c = Buffer.from(c).toString('base64');
      const t = String(decodeMessageContent({ type: mm.type, content: c || '' }).text || '').replace(/\s+/g, ' ').trim();
      if (t) preview.push(t.slice(0, 80));
    } catch {}
  }
  return '[合并转发] ' + msgs.length + ' 条消息' + (preview.length ? '\n' + preview.join('\n') : '');
}

function decodeMessageContent(m) {
  const type = m && m.type ? String(m.type) : 'UNKNOWN';
  if (type === 'DIAGNOSE') return { type, decoded: null, text: '[诊断信息]' };
  if (!m || !m.content) return { type, decoded: null, text: '' };
  const typeName = CONTENT_TYPES[type];
  if (!typeName) return { type, decoded: null, text: '[' + type + ']' };
  let decoded;
  try { decoded = decode(typeName, Buffer.from(m.content, 'base64'), serverRoot); } catch { return { type, decoded: null, text: '' }; }
  let text = '';
  let media = null;
  if (type === 'TEXT') text = decoded.text || textFromRichText(decoded.richText) || '';
  else if (type === 'POST') {
    const body = decoded.text ? htmlToText(decoded.text) : (textFromRichText(decoded.richText) || '');
    text = [decoded.title || '', body].filter(Boolean).join('\n');
  }
  else if (type === 'IMAGE') {
    const v = decoded.imageV2 || {};
    let a = {};
    for (const it of v.images || []) if (it.type === 'ORIGIN' && it.attribute) a = it.attribute;
    media = { kind: 'image', image_key: v.imageKey || '', fs_unit: v.fsUnit || '', width: a.width || 0, height: a.height || 0, preview_base64: v.inlinePreview || '' };
    text = '[图片' + (a.width && a.height ? ' ' + a.width + '×' + a.height : '') + (v.inlinePreview ? ' · 内嵌预览' : '') + ']';
  } else if (type === 'STICKER') {
    const w = Number(decoded.width || 0), h = Number(decoded.height || 0);
    media = { kind: 'sticker', key: decoded.key || '', width: w, height: h,
      fs_unit: decoded.fsUnit || '', sticker_id: String(decoded.stickerId || ''),
      sticker_set_id: String(decoded.stickerSetId || '') };
    text = '[表情' + (w && h ? ' ' + w + '×' + h : '') + ']';
  } else if (type === 'FILE') {
    media = { kind: 'file', key: decoded.key || '', name: decoded.name || '', size: Number(decoded.size || 0), mime: decoded.mime || '' };
    text = '[文件] ' + (decoded.name || '') + (decoded.size ? ' (' + decoded.size + ' bytes)' : '');
  }
  else if (type === 'MEDIA') {
    const sec = Math.round(Number(decoded.duration || 0) / 1000);
    media = { kind: 'media', key: decoded.key || '', name: decoded.name || '', size: Number(decoded.size || 0),
      mime: decoded.mime || '', duration_ms: Number(decoded.duration || 0) };
    text = '[视频] ' + (decoded.name || '') + (sec ? ' (' + sec + 's)' : '') + (decoded.size ? ' · ' + decoded.size + ' bytes' : '');
  }
  else if (type === 'DIAGNOSE') text = '[诊断信息]';
  else if (type === 'VIDEO_CHAT') text = '[视频会议] ' + (decoded.meetingCard && decoded.meetingCard.topic || '');
  else if (type === 'SYSTEM') text = systemText(decoded);
  else if (type === 'CARD') text = cardText(decoded);
  else if (type === 'MERGE_FORWARD') text = mergeForwardText(decoded);
  else if (type === 'SHARE_CALENDAR_EVENT') {
    const ev = decoded.calendarEvent || {};
    text = '[共享日程] ' + (ev.summary || '');
  }
  else if (type === 'FOLDER') {
    const name = decoded.name || '';
    const size = Number(decoded.size || 0);
    media = { kind: 'folder', key: decoded.key || '', name, size, mime: decoded.mime || '' };
    text = '[文件夹] ' + name + (size ? ' (' + size + ' bytes)' : '');
  }
  else text = '[' + type + ']';
  return { type, decoded, text, media };
}

module.exports = { CONTENT_TYPES, textFromRichText, htmlToText, decodeMessageContent };
