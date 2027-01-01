import { CreditEnvelopeSummary, CreditHistoryData, CreditHistoryTab, CreditTransaction,
  isCreditHistoryRequest } from '../../models/CreditHistory';
import { NetworkResult } from '../network/NetworkTypes';
import { friendlyFailure } from '../network/UserFacingError';
import { CreditHistoryService } from './CreditHistoryService';
import { LdcCreditSession } from './LdcCreditSession';
import { LdcCreditEventBus } from './LdcCreditEventBus';

/** 每个列表页独享。账号、tab、刷新和销毁都撤销旧响应，不轮询也不发起领取。 */
export class CreditHistoryController {
  tab: CreditHistoryTab = CreditHistoryTab.SENT;
  envelopes: CreditEnvelopeSummary[] = [];
  transactions: CreditTransaction[] = [];
  loading: boolean = false;
  hasMore: boolean = true;
  error: string = '';
  needsLogin: boolean = false;
  needsVerification: boolean = false;
  dnsError: boolean = false;
  serviceDisabled: boolean = false;
  onChange: () => void = () => {};
  private owner: string = '';
  private ownerVersion: number = -1;
  // 切换标签只废弃列表，不替换底层 Credit 会话。即使用户名相同，重新验证仍是新授权。
  private ownerGeneration: number = 0;
  private generation: number = 0;
  private nextPage: number = 1;
  private disposed: boolean = false;
  private service: CreditHistoryService;

  constructor(service: CreditHistoryService) {
    this.service = service;
  }

  setOwner(owner: string, version: number): void {
    if (this.disposed) { return; }
    owner = owner.toLowerCase();
    if (this.owner === owner && this.ownerVersion === version) { return; }
    this.owner = owner;
    this.ownerVersion = version;
    this.ownerGeneration++;
    this.reset();
  }

  hasVerifiedOwner(): boolean {
    return !this.disposed && this.owner.length > 0 && this.isVerifiedOwner();
  }

  selectTab(tab: CreditHistoryTab): void {
    if (tab === this.tab || !isCreditHistoryRequest(tab, 1)) { return; }
    this.tab = tab;
    this.reset();
  }

  async refresh(): Promise<void> {
    const generation: number = this.reset();
    if (generation !== this.generation) { return; }
    await this.load();
  }

  async load(): Promise<void> {
    if (this.disposed || this.owner.length === 0 || this.loading || !this.hasMore) { return; }
    if (!this.isVerifiedOwner()) { this.setOwner('', -1); return; }
    const generation: number = this.generation;
    const ownerGeneration: number = this.ownerGeneration;
    this.loading = true;
    this.error = '';
    this.dnsError = false;
    this.serviceDisabled = false;
    this.onChange();
    if (this.disposed || generation !== this.generation) { return; }
    if (!this.isVerifiedOwner()) { this.setOwner('', -1); return; }
    const result: NetworkResult<CreditHistoryData> = await this.service.load(this.tab, this.nextPage);
    if (this.disposed || ownerGeneration !== this.ownerGeneration) { return; }
    // 同会话已被服务端撤销时，新标签也不能保留私有行或继续翻页。
    if (generation !== this.generation && !result.notLoggedIn) { return; }
    if (!this.isVerifiedOwner()) { this.setOwner('', -1); return; }
    this.loading = false;
    this.needsVerification = result.error?.requiresChallenge === true;
    this.needsLogin = result.notLoggedIn === true;
    this.dnsError = result.error?.suggestNetworkSettings === true;
    if (result.success && result.data) {
      const data: CreditHistoryData = result.data;
      const envelopeIds: Set<string> = new Set(this.envelopes.map((item: CreditEnvelopeSummary) => item.envelope.id));
      const orderIds: Set<string> = new Set(this.transactions.map((item: CreditTransaction) => item.id));
      for (let index: number = 0; index < data.envelopes.length; index++) {
        const item: CreditEnvelopeSummary = data.envelopes[index];
        if (!envelopeIds.has(item.envelope.id)) { this.envelopes.push(item); envelopeIds.add(item.envelope.id); }
      }
      for (let index: number = 0; index < data.transactions.length; index++) {
        const item: CreditTransaction = data.transactions[index];
        if (!orderIds.has(item.id)) { this.transactions.push(item); orderIds.add(item.id); }
      }
      this.hasMore = data.envelopes.length + data.transactions.length > 0 && data.page * data.pageSize < data.total;
      this.nextPage = data.page + 1;
    } else {
      // 只有经过白名单解析的业务原因表示关闭，不能由 403、展示文案或网络错误推断。
      this.serviceDisabled = !this.needsLogin && !this.needsVerification &&
        result.error?.userReason === '红包功能未启用';
      if (this.needsLogin) {
        LdcCreditSession.clearCache();
        this.ownerGeneration++;
        this.generation++;
        this.owner = '';
        this.envelopes = [];
        this.transactions = [];
        this.nextPage = 1;
        this.hasMore = true;
      }
      this.error = friendlyFailure(result, { subject: '红包记录', action: '加载' });
      if (this.needsLogin) {
        LdcCreditEventBus.notifyCreditChanged();
        if (this.disposed || this.owner.length > 0) { return; }
      }
    }
    this.onChange();
  }

  dispose(): void {
    this.disposed = true;
    this.generation++;
    this.onChange = () => {};
  }

  private isVerifiedOwner(): boolean {
    return this.ownerVersion === LdcCreditSession.getVersion() &&
      this.owner === LdcCreditSession.getVerifiedUsername().toLowerCase();
  }

  private reset(): number {
    const generation: number = ++this.generation;
    this.loading = false;
    this.envelopes = [];
    this.transactions = [];
    this.hasMore = true;
    this.nextPage = 1;
    this.error = '';
    this.serviceDisabled = false;
    this.needsLogin = false;
    this.needsVerification = false;
    this.dnsError = false;
    this.onChange();
    return generation;
  }
}
