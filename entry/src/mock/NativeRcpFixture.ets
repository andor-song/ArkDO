// Shared by the Local Test SDK replacement and the suite. No client or route logic here.
export class FixtureRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body?: string;

  constructor(url: string, method: string, headers: Record<string, string>, body?: string) {
    this.url = url;
    this.method = method;
    this.headers = headers;
    this.body = body;
  }
}

export interface FixtureResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: ArrayBuffer;
}

// encodeURIComponent escapes non-ASCII as UTF-8 octets. Leave decoding to the actual clients.
function utf8(text: string): ArrayBuffer {
  const encoded = encodeURIComponent(text);
  const bytes: number[] = [];
  for (let i = 0; i < encoded.length; i++) {
    if (encoded[i] === '%') {
      bytes.push(Number.parseInt(encoded.substring(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(encoded.charCodeAt(i));
    }
  }
  return new Uint8Array(bytes).buffer as ArrayBuffer;
}

export class NativeRcpFixture {
  static readonly requests: FixtureRequest[] = [];
  private static readonly replies: FixtureResponse[] = [];

  static enqueue(status: number, mime: string, text: string): void {
    NativeRcpFixture.replies.push({ statusCode: status, headers: { 'Content-Type': mime }, body: utf8(text) });
  }

  static take(request: FixtureRequest): FixtureResponse {
    const headers: Record<string, string> = {};
    for (const name of Object.keys(request.headers)) headers[name] = request.headers[name];
    NativeRcpFixture.requests.push(new FixtureRequest(request.url, request.method, headers, request.body));
    const response = NativeRcpFixture.replies.shift();
    if (!response) throw new Error('Unexpected Local Test RCP fetch');
    return response;
  }

  static reset(): void {
    NativeRcpFixture.requests.length = 0;
    NativeRcpFixture.replies.length = 0;
  }
}
