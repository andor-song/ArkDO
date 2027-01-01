import { FixtureRequest, FixtureResponse, NativeRcpFixture } from './NativeRcpFixture';

namespace rcp {
  export class Request extends FixtureRequest {}

  export class Session {
    private closed: boolean = false;

    async fetch(request: Request): Promise<FixtureResponse> {
      if (this.closed) throw new Error('Local Test RCP session is closed');
      return NativeRcpFixture.take(request);
    }

    close(): void {
      this.closed = true;
    }
  }

  export function createSession(): Session {
    return new Session();
  }
}

export default rcp;
