import { Topic } from '../../models/Topic';

// 首页主题列表懒加载数据源。刷新/分页后通知 LazyForEach 重新读取数据；
// LazyForEach 仍只创建视口附近列表项，避免多页主题行全部常驻成组件树。
export class TopicDataSource implements IDataSource {
  private topics: Topic[] = [];
  // 折叠只改变 LazyForEach 的视图。分页去重、已读回写始终使用完整列表和同一批 Topic 实例。
  private visibleTopics: Topic[] = [];
  private pinnedIds: Set<number> = new Set<number>();
  private pinnedCollapsed: boolean = false;
  private listeners: DataChangeListener[] = [];

  totalCount(): number {
    return this.visibleTopics.length;
  }

  getData(index: number): Topic {
    return this.visibleTopics[index];
  }

  registerDataChangeListener(listener: DataChangeListener): void {
    if (this.listeners.indexOf(listener) < 0) {
      this.listeners.push(listener);
    }
  }

  unregisterDataChangeListener(listener: DataChangeListener): void {
    const index: number = this.listeners.indexOf(listener);
    if (index >= 0) {
      this.listeners.splice(index, 1);
    }
  }

  getAll(): Topic[] {
    return this.topics;
  }

  reset(topics: Topic[], collapsed: boolean = false): number {
    this.topics = topics.slice();
    this.pinnedIds.clear();
    // 只有完整刷新后经稳定分区的首段属于折叠组，翻页追加的置顶标记不算在内。
    for (let i: number = 0; i < topics.length && topics[i].pinned === true; i++) {
      this.pinnedIds.add(topics[i].id);
    }
    this.setPinnedCollapsed(collapsed);
    return this.pinnedCount();
  }

  pinnedCount(): number {
    return this.pinnedIds.size;
  }

  setPinnedCollapsed(collapsed: boolean): void {
    this.pinnedCollapsed = collapsed;
    this.visibleTopics = collapsed && this.pinnedIds.size > 0
      ? this.topics.filter((topic: Topic) => !this.pinnedIds.has(topic.id)) : this.topics;
    this.notifyReload();
  }

  appendUnique(nextTopics: Topic[]): number {
    const fresh: Topic[] = this.collectFresh(nextTopics);
    if (fresh.length === 0) {
      return 0;
    }
    const startIndex: number = this.visibleTopics.length;
    const showingAll: boolean = this.visibleTopics === this.topics;
    this.topics = this.topics.concat(fresh);
    this.visibleTopics = showingAll ? this.topics : this.visibleTopics.concat(fresh);
    for (let i: number = 0; i < fresh.length; i++) {
      for (let j: number = 0; j < this.listeners.length; j++) {
        this.listeners[j].onDataAdd(startIndex + i);
      }
    }
    return fresh.length;
  }

  prependOrReplace(nextTopics: Topic[]): number {
    const incoming: Topic[] = [];
    const incomingIds: Set<number> = new Set<number>();
    for (let index: number = 0; index < nextTopics.length; index++) {
      const topic: Topic = nextTopics[index];
      if (incomingIds.has(topic.id)) {
        continue;
      }
      incomingIds.add(topic.id);
      this.pinnedIds.delete(topic.id);
      incoming.push(topic);
    }
    if (incoming.length === 0) {
      return 0;
    }

    const remaining: Topic[] = [];
    for (let index: number = 0; index < this.topics.length; index++) {
      if (!incomingIds.has(this.topics[index].id)) {
        remaining.push(this.topics[index]);
      }
    }
    this.topics = incoming.concat(remaining);
    this.setPinnedCollapsed(this.pinnedCollapsed);
    return incoming.length;
  }

  private collectFresh(nextTopics: Topic[]): Topic[] {
    const seenIds: Set<number> = new Set();
    for (let index: number = 0; index < this.topics.length; index++) {
      seenIds.add(this.topics[index].id);
    }
    const fresh: Topic[] = [];
    for (let index: number = 0; index < nextTopics.length; index++) {
      const topic: Topic = nextTopics[index];
      if (!seenIds.has(topic.id)) {
        seenIds.add(topic.id);
        fresh.push(topic);
      }
    }
    return fresh;
  }

  private notifyReload(): void {
    for (let i: number = 0; i < this.listeners.length; i++) {
      this.listeners[i].onDataReloaded();
    }
  }
}
