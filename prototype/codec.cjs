// Offline protobuf codec prototype for Feishu desktop 8.12
// Uses the app's own FileDescriptorSet (pb.desc / pb_server.desc, copied locally).
// No network access in this module.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const protobuf = require('protobufjs');
require('protobufjs/ext/descriptor');

const D = path.join(__dirname, '..', 'descriptors');
const clientSet = protobuf.descriptor.FileDescriptorSet.decode(fs.readFileSync(path.join(D, 'pb.desc')));
const serverSet = protobuf.descriptor.FileDescriptorSet.decode(fs.readFileSync(path.join(D, 'pb_server.desc')));
const clientRoot = protobuf.Root.fromDescriptor(clientSet);
const serverRoot = protobuf.Root.fromDescriptor(serverSet);

function type(root, name) { return root.lookupType(name); }
function encode(typeName, value, root = clientRoot) {
  const T = type(root, typeName);
  const message = T.fromObject(value);
  const err = T.verify(message);
  if (err) throw new Error(typeName + ': ' + err);
  return Buffer.from(T.encode(message).finish());
}
function decode(typeName, bytes, root = clientRoot) {
  return type(root, typeName).toObject(type(root, typeName).decode(bytes), { longs: String, enums: String, bytes: String });
}
function encodePacket(packet, root = serverRoot) { return encode('improto.Packet', packet, root); }
function decodePacket(bytes, root = serverRoot) { return decode('improto.Packet', bytes, root); }

module.exports = { clientRoot, serverRoot, encode, decode, encodePacket, decodePacket };
