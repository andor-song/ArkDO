const HEADER: number = 12;
const A: number = 1;
const AAAA: number = 28;
const CNAME: number = 5;

interface WireName {
  name: string;
  end: number;
}

interface WireRecord {
  owner: string;
  type: number;
  ttl: number;
  value: string;
}

export interface DnsAnswer {
  addresses: string[];
  ttl: number;
}

export function dnsQuery(host: string, type: number): Uint8Array {
  const labels: string[] = host.split('.');
  if (host.length > 253 || !labels.every((label: string): boolean => /^[a-z0-9-]{1,63}$/i.test(label)) ||
    (type !== A && type !== AAAA)) throw new Error('Invalid DNS question');
  const bytes = new Uint8Array(HEADER + host.length + 6);
  // RFC 8484 recommends ID zero so equivalent queries share a cache key.
  bytes[2] = 1;
  bytes[5] = 1;
  let cursor = HEADER;
  for (const label of labels) {
    bytes[cursor++] = label.length;
    for (let i = 0; i < label.length; i++) bytes[cursor++] = label.charCodeAt(i);
  }
  bytes[cursor + 2] = type;
  bytes[cursor + 4] = 1;
  return bytes;
}

function readName(bytes: Uint8Array, start: number): WireName {
  const labels: string[] = [];
  let end = 0;
  let cursor = start;
  let length = 0;
  let jumps = 0;
  while (cursor < bytes.length) {
    const at = cursor;
    const size = bytes[cursor++];
    if (size === 0) return { name: labels.join('.').toLowerCase(), end: end || cursor };
    if ((size & 0xc0) === 0xc0 && cursor < bytes.length) {
      const target = ((size & 63) << 8) | bytes[cursor++];
      if (target < HEADER || target >= at || ++jumps > 32) break;
      if (end === 0) end = cursor;
      cursor = target;
      continue;
    }
    length += size + 1;
    if (size > 63 || length > 254 || cursor + size > bytes.length) break;
    let label = '';
    for (let i = 0; i < size; i++) label += String.fromCharCode(bytes[cursor++]);
    if (!/^[a-z0-9_-]+$/i.test(label)) break;
    labels.push(label);
  }
  throw new Error('Invalid DNS name');
}

function readAddress(bytes: Uint8Array, view: DataView, offset: number, length: number, type: number): string {
  if (type === A && length === 4) return Array.from(bytes.slice(offset, offset + length)).join('.');
  if (type === AAAA && length === 16) {
    const groups: string[] = [];
    for (let i = 0; i < length; i += 2) groups.push(view.getUint16(offset + i).toString(16));
    return groups.join(':');
  }
  throw new Error('Invalid DNS address');
}

export function dnsAnswer(body: ArrayBuffer, query: Uint8Array, host: string, type: number): DnsAnswer {
  if (body.byteLength < query.length || body.byteLength > 65535) throw new Error('Invalid DNS length');
  const bytes = new Uint8Array(body);
  const view = new DataView(body);
  if (bytes[0] !== query[0] || bytes[1] !== query[1] || (bytes[2] & 0xfa) !== 0x80 ||
    (bytes[3] & 0x4f) !== 0 || view.getUint16(4) !== 1) throw new Error('Invalid DNS response');
  const question = readName(bytes, HEADER);
  if (question.name !== host || question.end + 4 > bytes.length || view.getUint16(question.end) !== type ||
    view.getUint16(question.end + 2) !== 1) throw new Error('Unexpected DNS question');

  const count = view.getUint16(6);
  const total = count + view.getUint16(8) + view.getUint16(10);
  const records: WireRecord[] = [];
  let cursor = question.end + 4;
  for (let i = 0; i < total; i++) {
    const owner = readName(bytes, cursor);
    if (owner.end + 10 > bytes.length) throw new Error('Incomplete DNS record');
    const rrType = view.getUint16(owner.end);
    const rrClass = view.getUint16(owner.end + 2);
    const offset = owner.end + 10;
    const length = view.getUint16(owner.end + 8);
    cursor = offset + length;
    if (cursor > bytes.length) throw new Error('Incomplete DNS data');
    // OPT carries the extended response code in the top byte of its TTL field.
    if (rrType === 41 && bytes[owner.end + 4] !== 0) throw new Error('DNS extended error');
    if (i >= count || rrClass !== 1 || (rrType !== CNAME && rrType !== type)) continue;
    let value: string;
    if (rrType === CNAME) {
      const alias = readName(bytes, offset);
      if (alias.end !== cursor || !alias.name) throw new Error('Invalid DNS alias');
      value = alias.name;
    } else {
      value = readAddress(bytes, view, offset, length, rrType);
    }
    records.push({ owner: owner.name, type: rrType, ttl: view.getUint32(owner.end + 4), value });
  }
  if (cursor !== bytes.length) throw new Error('Trailing DNS data');

  let name = host;
  let ttl = Number.MAX_SAFE_INTEGER;
  for (let depth = 0; depth < 16; depth++) {
    const addresses = new Set<string>();
    let target = '';
    for (const record of records) {
      if (record.owner !== name) continue;
      ttl = Math.min(record.ttl, ttl);
      if (record.type === type) {
        addresses.add(record.value);
      } else {
        if (target && target !== record.value) throw new Error('Conflicting DNS aliases');
        target = record.value;
      }
    }
    if (target && addresses.size > 0) throw new Error('Conflicting DNS records');
    if (!target) return { addresses: Array.from(addresses), ttl: addresses.size ? ttl : 0 };
    name = target;
  }
  throw new Error('DNS alias loop or too deep');
}
