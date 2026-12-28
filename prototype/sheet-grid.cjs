'use strict';
// Decode Feishu Sheets V3 snapshot blocks (`snapshot.blocks[blockId]` gzip base64)
// using the embedded Commands JSONDescriptor (sheet-commands.desc.json).
// Verified on sheet 6b2a44: 12x8 grid, 40 non-empty cells, numbers 800/750/700/650,
// 8 embedded images, RichString via textId -> valueRefDelta.strings[textId].
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const protobuf = require('protobufjs');

let cachedType = null;

function commandsType() {
  if (cachedType) return cachedType;
  const desc = JSON.parse(fs.readFileSync(path.join(__dirname, 'sheet-commands.desc.json'), 'utf8'));
  cachedType = protobuf.Root.fromJSON(desc).lookupType('Commands');
  return cachedType;
}

function decodeCommandsBlock(gzipBase64) {
  const buf = zlib.gunzipSync(Buffer.from(String(gzipBase64 || ''), 'base64'));
  return commandsType().decode(buf);
}

function cellText(meta, vr, rr) {
  if (!meta) return '';
  const ty = Number(meta.valueType || 0), id = Number(meta.valueId || 0);
  if (ty === 2) return String((vr.numbers || [])[id] ?? '');
  if (ty === 3) return String((vr.strings || [])[id] ?? '');
  if (ty === 6) {
    const rs = (vr.richStrings || [])[id] || {};
    return String((vr.strings || [])[rs.textId] ?? rs.text ?? '');
  }
  if (ty === 7) {
    const img = (rr.embedImages || [])[id];
    return img ? '[图片]' : '';
  }
  if (ty === 4 || ty === 5) return String((vr.formulaStrings || [])[id] ?? (vr.formulas || [])[id] ?? '');
  if (ty === 8) return String((vr.errorValues || [])[id] ?? '');
  return '';
}

function decodeSheetSnapshot(snapshot) {
  const blocks = snapshot && snapshot.blocks || {};
  const rows = []; let rowCount = 0, colCount = 0;
  let nonempty = 0, cellRefs = 0, mutationCount = 0, blockCount = 0;
  const valueTypes = {}, mutationTypes = {}, images = [], errors = [];
  for (const [blockId, gz] of Object.entries(blocks)) {
    blockCount++;
    let msg;
    try { msg = decodeCommandsBlock(gz); } catch (e) { errors.push({ blockId, error: e.message }); continue; }
    for (const cmd of msg.commands || []) {
      for (const m of cmd.mutations || []) {
        mutationCount++;
        const mt = String(m.type ?? '');
        mutationTypes[mt] = (mutationTypes[mt] || 0) + 1;
        const sr = m.setRangeValues;
        if (!sr) continue;
        const rg = sr.range || {};
        const startRow = Number(rg.startRow || 0), startCol = Number(rg.startCol || 0);
        const endRow = Number(rg.endRow || 0), endCol = Number(rg.endCol || 0);
        const nr = endRow - startRow, nc = endCol - startCol;
        if (nr <= 0 || nc <= 0) continue;
        const cc = sr.cells || {};
        const cellIds = cc.cellIds || [], metas = cc.cells || [];
        const vr = sr.valueRefDelta || {}, rr = sr.resourceRefDelta || {};
        if (endRow > rowCount) rowCount = endRow;
        if (endCol > colCount) colCount = endCol;
        for (let i = 0; i < nr * nc; i++) {
          const r = startRow + Math.floor(i / nc), c = startCol + (i % nc);
          const cid = Number(cellIds[i] || 0), meta = metas[cid] || {};
          const ty = Number(meta.valueType || 0), id = Number(meta.valueId || 0);
          valueTypes[ty] = (valueTypes[ty] || 0) + 1;
          cellRefs++;
          while (rows.length <= r) rows.push([]);
          while (rows[r].length <= c) rows[r].push('');
          if (ty === 7) {
            const img = (rr.embedImages || [])[id] || {};
            images.push({ row: r, col: c, token: String(img.token || ''), url: String(img.link || '') });
          }
          const val = cellText(meta, vr, rr);
          if (val) { rows[r][c] = val; nonempty++; }
        }
      }
    }
  }
  for (let r = 0; r < rows.length; r++) while (rows[r].length < colCount) rows[r].push('');
  return { row_count: rowCount, col_count: colCount, rows, nonempty_cells: nonempty, cell_refs: cellRefs,
    block_count: blockCount, mutation_count: mutationCount, value_types: valueTypes, mutation_types: mutationTypes,
    images, errors };
}

module.exports = { commandsType, decodeCommandsBlock, decodeSheetSnapshot };
