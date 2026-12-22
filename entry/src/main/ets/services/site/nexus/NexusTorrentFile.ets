// Downloaded bytes never enter the reader DTO or logs. This checks the bencode container,
// so an HTML login/error response cannot be reported as a completed torrent.
export class NexusTorrentFile {
  static readonly MAX_BYTES: number = 16 * 1024 * 1024;

  static fileName(suggested: string): string {
    const parts: string[] = suggested.split(/[\\/]/);
    const source: string = (parts[parts.length - 1] || '').replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_')
      .replace(/\.torrent$/i, '').replace(/^[. ]+|[. ]+$/g, '') || 'TangPT';
    let base: string = '';
    let bytes: number = 0;
    for (let index: number = 0; index < source.length; index++) {
      const code: number = source.charCodeAt(index);
      let value: string = source.charAt(index);
      let size: number = code < 0x80 ? 1 : (code < 0x800 ? 2 : 3);
      if (code >= 0xD800 && code <= 0xDBFF && source.charCodeAt(index + 1) >= 0xDC00 && source.charCodeAt(index + 1) <= 0xDFFF) {
        value = source.substring(index, index + 2);
        index++;
        size = 4;
      } else if (code >= 0xD800 && code <= 0xDFFF) { value = '_'; size = 1; }
      if (bytes + size > 180) break;
      base += value;
      bytes += size;
    }
    return `${base}.torrent`;
  }

  static isTorrent(data: Uint8Array): boolean {
    if (data.length < 10 || data.length > NexusTorrentFile.MAX_BYTES || data[0] !== 100) return false;
    let offset: number = 1;
    let hasInfo: boolean = false;
    while (offset < data.length && data[offset] !== 101) {
      const end: number = NexusTorrentFile.stringEnd(data, offset);
      if (end < 0) return false;
      const colon: number = data.indexOf(58, offset);
      const info: boolean = end - colon === 5 && data[colon + 1] === 105 && data[colon + 2] === 110 &&
        data[colon + 3] === 102 && data[colon + 4] === 111;
      if (info) {
        if (hasInfo || data[end] !== 100) return false;
        hasInfo = true;
      }
      offset = NexusTorrentFile.valueEnd(data, end, 0);
      if (offset < 0) return false;
    }
    return hasInfo && offset === data.length - 1 && data[offset] === 101;
  }

  private static stringEnd(data: Uint8Array, offset: number): number {
    const start: number = offset;
    let size: number = 0;
    while (offset < data.length && data[offset] >= 48 && data[offset] <= 57) {
      if (offset - start >= 8 || (offset > start && data[start] === 48)) return -1;
      size = size * 10 + data[offset++] - 48;
    }
    if (offset === start || data[offset] !== 58 || size > data.length - offset - 1) return -1;
    return offset + 1 + size;
  }

  private static valueEnd(data: Uint8Array, offset: number, depth: number): number {
    if (offset >= data.length || depth > 64) return -1;
    const tag: number = data[offset];
    if (tag >= 48 && tag <= 57) return NexusTorrentFile.stringEnd(data, offset);
    if (tag === 105) {
      let value: string = '';
      for (offset++; offset < data.length && data[offset] !== 101 && value.length < 80; offset++) {
        value += String.fromCharCode(data[offset]);
      }
      return data[offset] === 101 && /^(?:0|-?[1-9]\d*)$/.test(value) ? offset + 1 : -1;
    }
    if (tag !== 100 && tag !== 108) return -1;
    for (offset++; offset < data.length && data[offset] !== 101;) {
      if (tag === 100) offset = NexusTorrentFile.stringEnd(data, offset);
      if (offset < 0) return -1;
      offset = NexusTorrentFile.valueEnd(data, offset, depth + 1);
      if (offset < 0) return -1;
    }
    return data[offset] === 101 ? offset + 1 : -1;
  }
}
