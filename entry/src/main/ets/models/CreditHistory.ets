import { RedEnvelope } from './RedEnvelope';

export enum CreditHistoryTab {
  SENT = 'sent',
  RECEIVED = 'received',
  TRANSACTIONS = 'transactions'
}

export const CREDIT_HISTORY_PAGE_SIZE: number = 20;

export function isCreditHistoryRequest(tab: string, page: number): boolean {
  return (tab === CreditHistoryTab.SENT || tab === CreditHistoryTab.RECEIVED ||
    tab === CreditHistoryTab.TRANSACTIONS) && Number.isSafeInteger(page) && page >= 1;
}

export interface CreditEnvelopeSummary {
  envelope: RedEnvelope;
  // 列表接口没有本人到账金额或领取时间；不能把 totalAmount / createdAt 当作它们。
  createdAt: string;
}

export interface CreditTransaction {
  // 订单 ID 不是红包 ID，不提供由订单跳红包的路由参数。
  id: string;
  orderNo: string;
  name: string;
  type: string;
  status: string;
  amount: string;
  createdAt: string;
  tradeTime: string;
}

export interface CreditHistoryData {
  total: number;
  page: number;
  pageSize: number;
  envelopes: CreditEnvelopeSummary[];
  transactions: CreditTransaction[];
}
