import { CREDIT_HISTORY_PAGE_SIZE, CreditEnvelopeSummary, CreditHistoryData, CreditHistoryTab,
  CreditTransaction, isCreditHistoryRequest } from '../../models/CreditHistory';
import { RedEnvelope } from '../../models/RedEnvelope';
import { RawEnvelope, RedEnvelopeParser } from './RedEnvelopeParser';
import { RedEnvelopeLink } from './RedEnvelopeLink';

interface RawHistoryEnvelope extends RawEnvelope {
  created_at?: string;
}

interface RawOrder {
  id?: string;
  order_no?: string;
  order_name?: string;
  type?: string;
  status?: string;
  amount?: string;
  created_at?: string;
  trade_time?: string;
}

interface RawHistoryData {
  total?: number;
  page?: number;
  page_size?: number;
  red_envelopes?: RawHistoryEnvelope[];
  orders?: RawOrder[];
}

interface RawHistoryResponse {
  error_msg?: string;
  data?: RawHistoryData;
}

const ORDER_TYPES: string[] = ['red_envelope_send', 'red_envelope_receive', 'red_envelope_refund'];
const ORDER_STATUSES: string[] = ['success', 'pending', 'failed', 'expired', 'disputing', 'refund', 'refused'];

export class CreditHistoryParser {
  static parse(body: string, tab: CreditHistoryTab): CreditHistoryData | null {
    let raw: RawHistoryResponse;
    try {
      raw = JSON.parse(body) as RawHistoryResponse;
    } catch (_) {
      return null;
    }
    const data: RawHistoryData | undefined = raw?.data;
    if (!raw || raw.error_msg !== '' || !data || !isCreditHistoryRequest(tab, data.page || 0) ||
      data.page_size !== CREDIT_HISTORY_PAGE_SIZE || typeof data.total !== 'number' ||
      !Number.isSafeInteger(data.total) || data.total < 0) {
      return null;
    }
    const envelopes: CreditEnvelopeSummary[] = [];
    const transactions: CreditTransaction[] = [];
    if (tab === CreditHistoryTab.TRANSACTIONS) {
      if (!Array.isArray(data.orders) || data.orders.length > CREDIT_HISTORY_PAGE_SIZE) { return null; }
      for (let index: number = 0; index < data.orders.length; index++) {
        const order: CreditTransaction | null = CreditHistoryParser.transaction(data.orders[index]);
        if (!order) { return null; }
        transactions.push(order);
      }
    } else {
      if (!Array.isArray(data.red_envelopes) || data.red_envelopes.length > CREDIT_HISTORY_PAGE_SIZE) { return null; }
      for (let index: number = 0; index < data.red_envelopes.length; index++) {
        const item: RawHistoryEnvelope = data.red_envelopes[index];
        const envelope: RedEnvelope | null = RedEnvelopeParser.envelope(item);
        if (!envelope || !CreditHistoryParser.isDate(item.created_at)) { return null; }
        envelopes.push({ envelope: envelope, createdAt: item.created_at as string });
      }
    }
    return { total: data.total, page: data.page as number, pageSize: data.page_size,
      envelopes: envelopes, transactions: transactions };
  }

  private static transaction(raw: RawOrder): CreditTransaction | null {
    if (!raw || !RedEnvelopeLink.isValidId(raw.id || '') || ORDER_TYPES.indexOf(raw.type || '') < 0 ||
      ORDER_STATUSES.indexOf(raw.status || '') < 0 || typeof raw.amount !== 'string' ||
      !/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(raw.amount) || !CreditHistoryParser.isDate(raw.created_at) ||
      (raw.trade_time !== undefined && !CreditHistoryParser.isDate(raw.trade_time))) {
      return null;
    }
    return { id: raw.id as string, orderNo: typeof raw.order_no === 'string' ? raw.order_no : '',
      name: typeof raw.order_name === 'string' ? raw.order_name : '', type: raw.type as string,
      status: raw.status as string, amount: raw.amount, createdAt: raw.created_at as string,
      tradeTime: raw.trade_time || '' };
  }

  private static isDate(value: string | undefined): boolean {
    return typeof value === 'string' &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
      Number.isFinite(Date.parse(value));
  }
}
