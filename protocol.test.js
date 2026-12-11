import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendChecksum,
  carouselCommand,
  chunkImage,
  deviceInfoCommand,
  endCommand
} from './protocol.js';

function hasValidChecksum(packet) {
  const checksum = packet.slice(0, -1).reduce((sum, value) => sum + value, 0) & 0xff;
  return packet.at(-1) === checksum;
}

test('appends the low byte of the byte sum', () => {
  assert.deepEqual([...appendChecksum([0xfa, 0x02, 0x01])], [0xfa, 0x02, 0x01, 0xfd]);
});

test('chunks image data into 230-byte payloads with one-based sequence numbers', () => {
  const image = Uint8Array.from({ length: 461 }, (_, index) => index & 0xff);
  const chunks = chunkImage(image, 3);

  assert.equal(chunks.totalPackets, 3);
  assert.equal(chunks.header.length, 15);
  assert.equal(chunks.header[1], 3);
  assert.deepEqual(chunks.packets.map((packet) => packet.length), [238, 238, 9]);
  assert.deepEqual(chunks.packets.map((packet) => packet[4]), [1, 2, 3]);
  assert.ok(hasValidChecksum(chunks.header));
  assert.ok(chunks.packets.every(hasValidChecksum));
  assert.deepEqual([...chunks.packets[2].slice(7, -1)], [204]);
});

test('builds APK-compatible end and device-info commands', () => {
  const end = endCommand(6, 10, 2);
  const info = deviceInfoCommand();

  assert.deepEqual([...end.slice(0, 9)], [0x6a, 0x01, 0x06, 0, 6, 2, 10, 0, 0]);
  assert.deepEqual([...info], [0x6a, 0x15, 0x02, 0, 0, 0x81]);
  assert.ok(hasValidChecksum(end));
});

test('encodes all six APK carousel interval presets', () => {
  const intervals = [[2, 88], [7, 8], [14, 16], [28, 32], [84, 96], [168, 192]];

  intervals.forEach(([first, second]) => {
    const command = carouselCommand(first, second);
    assert.equal(command[0], 0x6a);
    assert.equal(command[1], 0x17);
    assert.equal(command[2], 0x02);
    assert.equal(command[3], first);
    assert.equal(command[4], second);
    assert.ok(hasValidChecksum(command));
  });
  assert.deepEqual([...carouselCommand(0xff, 0xff)], [0x6a, 0x17, 0x02, 0xff, 0xff, 0x81]);
});
