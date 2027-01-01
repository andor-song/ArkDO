import { NetworkResult } from './NetworkTypes';

export type BinaryMediaKind = 'image' | 'file';

// 字节在成功结果之前均为暂存内容。重定向的每一跳必须清空，不得把错误页或旧跳转体拼入最终文件。
export interface BinaryMediaSink {
  reset(): void;
  write(bytes: ArrayBuffer): void;
}

export interface BinaryMediaResponse {
  contentType: string;
  bytes: number;
}

export interface BinaryMediaClient {
  readMedia(url: string, kind: BinaryMediaKind, sink: BinaryMediaSink): Promise<NetworkResult<BinaryMediaResponse>>;
}
