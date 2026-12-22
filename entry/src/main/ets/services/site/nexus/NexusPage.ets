// 展示数据与 Discourse Topic / 登录态隔离；不包含 HTML、表单值或认证字段。
export interface NexusLink {
  title: string;
  url: string;
}

export interface NexusItem extends NexusLink {
  meta: string;
  imageUrl?: string;
}

export interface NexusFilter extends NexusLink {
  selected: boolean;
}

export interface NexusBlock {
  type: string;
  text: string;
  url: string;
  width?: number;
  height?: number;
}

export interface NexusPage {
  kind: string;
  url: string;
  title: string;
  meta: string;
  items: NexusItem[];
  blocks: NexusBlock[];
  pages: NexusLink[];
  actions?: string[];
  featured?: NexusItem[];
  categories?: NexusFilter[];
  sorts?: NexusFilter[];
}
