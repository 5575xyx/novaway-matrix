/** Derive the WebCodecs AVC codec string from an H.264 SPS NAL unit. */
export function getAvcCodecString(data: Uint8Array): string | undefined {
  if (data.length >= 4 && data[0] === 1) {
    return `avc1.${[data[1], data[2], data[3]].map((value) => value.toString(16).padStart(2, "0")).join("")}`
  }

  for (let offset = 0; offset + 4 < data.length; ) {
    let nalStart = -1
    if (data[offset] === 0 && data[offset + 1] === 0 && data[offset + 2] === 1) nalStart = offset + 3
    else if (data[offset] === 0 && data[offset + 1] === 0 && data[offset + 2] === 0 && data[offset + 3] === 1)
      nalStart = offset + 4

    if (nalStart >= 0) {
      if ((data[nalStart] & 0x1f) === 7 && nalStart + 3 < data.length) {
        return `avc1.${[data[nalStart + 1], data[nalStart + 2], data[nalStart + 3]].map((value) => value.toString(16).padStart(2, "0")).join("")}`
      }
      offset = nalStart + 1
    } else {
      offset++
    }
  }
  return undefined
}
