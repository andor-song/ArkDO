// Local Test's preview decoder returns empty text. Only complete, strict UTF-8 buffers
// are supported here; this does not implement the rest of util or streaming/replacement mode.
namespace util {
  export class TextDecoder {
    static create(encoding: string): TextDecoder {
      if (encoding !== 'utf-8') throw new Error('Local Test only supports utf-8');
      return new TextDecoder();
    }

    decodeToString(bytes: Uint8Array): string {
      let encoded = '';
      for (let i = 0; i < bytes.length; i++) {
        encoded += '%' + bytes[i].toString(16).padStart(2, '0');
      }
      // Invalid or truncated sequences throw URIError rather than silently losing bytes.
      return decodeURIComponent(encoded);
    }
  }
}

export default util;
