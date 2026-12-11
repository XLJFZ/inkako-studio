export const SERVICE_UUID = '79223401-1a11-21e1-8300-0940a1146603';
export const WRITE_UUID = '79223402-1a11-21e1-8300-0940a1146603';
export const NOTIFY_UUID = '79223403-1a11-21e1-8300-0940a1146603';
export const DATA_BYTES = 230;

  function checksum(bytes) {
    return bytes.reduce((sum, value) => sum + value, 0) & 0xff;
  }

  function appendChecksum(bytes) {
    const result = Uint8Array.from(bytes);
    return Uint8Array.from([...result, checksum(result)]);
  }

  function chunkImage(imageBytes, imageIndex = 1) {
    const totalPackets = Math.ceil(imageBytes.length / DATA_BYTES);
    const header = appendChecksum([
      0xfa, imageIndex, 0, 0, 0,
      (imageBytes.length >>> 24) & 0xff,
      (imageBytes.length >>> 16) & 0xff,
      (imageBytes.length >>> 8) & 0xff,
      imageBytes.length & 0xff,
      (totalPackets >>> 16) & 0xff,
      (totalPackets >>> 8) & 0xff,
      totalPackets & 0xff,
      (DATA_BYTES >>> 8) & 0xff,
      DATA_BYTES & 0xff
    ]);
    const packets = [];
    for (let sequence = 1; sequence <= totalPackets; sequence += 1) {
      const offset = (sequence - 1) * DATA_BYTES;
      const payload = imageBytes.subarray(offset, Math.min(offset + DATA_BYTES, imageBytes.length));
      const packet = new Uint8Array(payload.length + 8);
      packet.set([0xfa, imageIndex, (sequence >>> 16) & 0xff, (sequence >>> 8) & 0xff, sequence & 0xff, (payload.length >>> 8) & 0xff, payload.length & 0xff]);
      packet.set(payload, 7);
      packet[packet.length - 1] = checksum(packet.subarray(0, packet.length - 1));
      packets.push(packet);
    }
    return { header, packets, totalPackets };
  }

  function endCommand(colorCount, screenInfo, imageIndex = 1) {
    return appendChecksum([0x6a, 0x01, 0x06, 0x00, colorCount, imageIndex, screenInfo, 0x00, 0x00]);
  }

  function deviceInfoCommand() {
    return appendChecksum([0x6a, 0x15, 0x02, 0x00, 0x00]);
  }

  function carouselCommand(first, second) {
    return appendChecksum([0x6a, 0x17, 0x02, first, second]);
  }

export { checksum, appendChecksum, chunkImage, endCommand, deviceInfoCommand, carouselCommand };
