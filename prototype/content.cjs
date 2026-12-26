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
  CARD: 'entities.CardContent', HONGBAO: 'entities.HongbaoContent'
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

function decodeMessageContent(m) {
  const type = m && m.type ? String(m.type) : 'UNKNOWN';
  if (!m || !m.content) return { type, decoded: null, text: '' };
  const typeName = CONTENT_TYPES[type];
  if (!typeName) return { type, decoded: null, text: '' };
  let decoded;
  try { decoded = decode(typeName, Buffer.from(m.content, 'base64'), serverRoot); } catch { return { type, decoded: null, text: '' }; }
  let text = '';
  let media = null;
  if (type === 'TEXT') text = decoded.text || textFromRichText(decoded.richText) || '';
  else if (type === 'POST') text = decoded.title || decoded.text || textFromRichText(decoded.richText) || '';
  else if (type === 'IMAGE') {
    const v = decoded.imageV2 || {};
    let a = {};
    for (const it of v.images || []) if (it.type === 'ORIGIN' && it.attribute) a = it.attribute;
    media = { kind: 'image', image_key: v.imageKey || '', fs_unit: v.fsUnit || '', width: a.width || 0, height: a.height || 0, preview_base64: v.inlinePreview || '' };
    text = '[图片' + (a.width && a.height ? ' ' + a.width + '×' + a.height : '') + (v.inlinePreview ? ' · 内嵌预览' : '') + ']';
  } else if (type === 'FILE') {
    media = { kind: 'file', key: decoded.key || '', name: decoded.name || '', size: Number(decoded.size || 0), mime: decoded.mime || '' };
    text = '[文件] ' + (decoded.name || '') + (decoded.size ? ' (' + decoded.size + ' bytes)' : '');
  }
  else if (type === 'VIDEO_CHAT') text = '[视频会议] ' + (decoded.meetingCard && decoded.meetingCard.topic || '');
  else text = '[' + type + ']';
  return { type, decoded, text, media };
}

module.exports = { CONTENT_TYPES, textFromRichText, decodeMessageContent };
