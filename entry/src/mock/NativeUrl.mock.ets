// Preview's parseURL depends on missing URLSearchParams. Only the three fields
// consumed by WebAddress are supported, for simple ASCII HTTP(S) fixtures.
namespace url {
  export class URL {
    readonly hostname: string;
    readonly username: string;
    readonly password: string;

    private constructor(hostname: string, username: string, password: string) {
      this.hostname = hostname;
      this.username = username;
      this.password = password;
    }

    static parseURL(address: string): URL {
      if (address.length > 2048) throw new Error('Local Test URL too long');
      const parts = address.match(
        /^https?:\/\/(?:([\w.~-]+)(?::([\w.~-]+))?@)?([a-z0-9.-]+)(?::(\d{1,5}))?(?:[/?#][\w./?=&#@+~-]*)?$/i);
      if (!parts || Number(parts[4]) > 65535) throw new Error('Unsupported Local Test URL');
      const host = parts[3].toLowerCase();
      // Dotted DNS names only. Do not guess at IP literals, IDNs or escaped hosts.
      if (host.length > 253 || !/\.[a-z]{2,63}$/.test(host) || host.split('.').some((label: string) =>
        label.startsWith('xn--') || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
        throw new Error('Unsupported Local Test hostname');
      }
      return new URL(host, parts[1] ?? '', parts[2] ?? '');
    }
  }
}

export default url;
