import { AnimatedDrawableDescriptor } from '@kit.ArkUI';
import { image } from '@kit.ImageKit';
import { AppConstants } from '../../common/constants/AppConstants';
import { User } from '../../models/User';
import { AvatarImageCache } from '../../services/network/AvatarImageCache';
import { localFrame } from './LocalPicture';
import { FaIconDefinition, FaIconView, getFaIcon } from './FaIcon';
import { ANIMATED_AVATAR_ENABLED_STORAGE_KEY } from '../../services/avatar/AnimatedAvatarPrefs';

@Component
export struct UserAvatar {
  @Prop @Watch('refreshPictures') user: User | undefined = undefined;
  // @Prop 而非普通成员:普通成员只在子组件创建时被父组件初始化一次,父组件之后再传新值也不会同步过来。
  // 二十个调用点里十九个传的是常量,唯独帖子列表的头像尺寸可由用户在设置里实时拖动,不加 @Prop
  // 就会出现「间距变了、头像纹丝不动」——间距是 TopicListItem 自己 build 里的,头像却卡在首次挂载的值。
  @Prop @Watch('onAvatarSizeChanged') avatarSize: number = 38;
  private readonly avatarImageSize: string = '96';
  private readonly avatarBorderColor: ResourceColor = $r('app.color.border');
  private readonly flairMinAvatarSize: number = 32;
  @StorageProp(ANIMATED_AVATAR_ENABLED_STORAGE_KEY) @Watch('onAnimatedAvatarToggled')
  private animatedAvatarEnabled: boolean = true;
  @State private avatarPicture: image.PixelMap | AnimatedDrawableDescriptor | undefined = undefined;
  @State private flairPicture: image.PixelMap | AnimatedDrawableDescriptor | undefined = undefined;
  private avatarEpoch: number = 0;
  private flairEpoch: number = 0;
  private active: boolean = false;

  private onAnimatedAvatarToggled(): void {
    this.refreshPictures();
  }

  private onAvatarSizeChanged(): void {
    if (this.active) this.prepareFlairIfNeeded();
  }

  aboutToAppear(): void {
    this.active = true;
    this.refreshPictures();
  }

  aboutToDisappear(): void {
    this.active = false;
    this.avatarEpoch++;
    this.flairEpoch++;
    this.avatarPicture = undefined;
    this.flairPicture = undefined;
  }

  private refreshPictures(): void {
    if (!this.active) return;
    AvatarImageCache.getInstance().setAnimationEnabled(this.animatedAvatarEnabled);
    this.avatarPicture = undefined;
    this.loadAvatar();
    this.prepareFlairIfNeeded();
  }

  build() {
    // 外层 Stack:头像本体铺满,flair 角标对齐右下角。
    Stack() {
      Stack() {
        if (this.avatarPicture) {
          Image(this.avatarPicture)
            .width(this.avatarSize)
            .height(this.avatarSize)
            .borderRadius(this.avatarBorderRadius())
            .objectFit(ImageFit.Cover)
            .backgroundColor($r('app.color.surface_muted'))
            .draggable(false)
            .transition(TransitionEffect.OPACITY.animation({ duration: 120, curve: Curve.EaseOut }))
        } else {
          Text(this.getInitial())
            .fontSize(Math.max(12, Math.floor(this.avatarSize * 0.4)))
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.avatar_fg'))
        }
      }
      .width(this.avatarSize)
      .height(this.avatarSize)
      .borderRadius(this.avatarBorderRadius())
      .border({
        width: 1,
        color: this.avatarBorderColor
      })
      .backgroundColor($r('app.color.surface_muted'))
      .alignContent(Alignment.Center)

      if (this.hasFlair()) {
        this.FlairBadge()
      }
    }
    .width(this.avatarSize)
    .height(this.avatarSize)
    .alignContent(Alignment.BottomEnd)
  }

  // flair 角标:形状由 flair_bg_color 决定 —— 有底色=圆(底色铺满,图标/透明PNG居中露出底环);无底色=方(整幅图铺满)。
  @Builder
  FlairBadge() {
    Stack() {
      if (this.isImageFlair()) {
        if (this.flairPicture) {
          Image(this.flairPicture)
            .width('100%')
            .height('100%')
            .objectFit(this.hasFlairBg() ? ImageFit.Contain : ImageFit.Cover)
            .padding(this.hasFlairBg() ? Math.round(this.flairBadgeSize() * 0.16) : 0)
            .borderRadius(this.flairBadgeRadius())
            .draggable(false)
        }
      } else {
        FaIconView({
          icon: this.flairFaIcon(),
          color: this.flairIconColor(),
          iconSize: this.flairIconSize()
        })
      }
    }
    .width(this.flairBadgeSize())
    .height(this.flairBadgeSize())
    .borderRadius(this.flairBadgeRadius())
    .backgroundColor(this.flairBadgeBg())
    .alignContent(Alignment.Center)
    // 轻微探出头像右下角(约角标 1/4),贴近原站观感;外层不裁切故不会被切。
    .offset({ x: this.flairOverhang(), y: this.flairOverhang() })
  }

  // 访客由 PublicImageLoader 决定可见来源，账号由原生媒体客户端校验。候选失败只尝试不同的静态模板。
  private async loadAvatar(): Promise<void> {
    const epoch = ++this.avatarEpoch;
    const cache = AvatarImageCache.getInstance();
    const owns = cache.captureOwner();
    for (const url of this.avatarCandidates()) {
      if (this.avatarEpoch !== epoch || !owns()) return;
      try {
        const pixels = await cache.load(url);
        if (this.avatarEpoch !== epoch || !owns()) return;
        if (pixels) {
          this.avatarPicture = localFrame(pixels, this.animatedAvatarEnabled ? cache.getAnimation(url) : undefined);
          return;
        }
      } catch (_) {
        // 已无其他候选时保留首字母。
      }
    }
  }

  private async prepareFlairIfNeeded(): Promise<void> {
    const epoch = ++this.flairEpoch;
    this.flairPicture = undefined;
    if (!this.hasFlair() || !this.isImageFlair()) return;
    const url = this.flairImageUrl();
    const cache = AvatarImageCache.getInstance();
    const owns = cache.captureOwner();
    if (!owns()) return;
    try {
      const pixels = await cache.load(url);
      if (epoch !== this.flairEpoch || !owns() || !pixels) return;
      this.flairPicture = localFrame(pixels, this.animatedAvatarEnabled ? cache.getAnimation(url) : undefined);
    } catch (_) {
      // 角标不是头像本身，失败不影响主图。
    }
  }

  // 是否展示 flair 角标:头像够大 + 有 flairUrl;图片型经媒体客户端加载,图标型需字库里有该图标。
  private hasFlair(): boolean {
    const url: string | undefined = this.user?.flairUrl;
    if (!url || url.length === 0 || this.avatarSize < this.flairMinAvatarSize) {
      return false;
    }
    if (this.isImageFlair()) {
      return true;
    }
    return getFaIcon(url) !== undefined;
  }

  // flairUrl 是 URL(图片型)还是 FA 图标名(图标型)。
  private isImageFlair(): boolean {
    const url: string = this.user?.flairUrl ?? '';
    return url.startsWith('https://') || url.startsWith('/') || url.startsWith('http://');
  }

  private flairImageUrl(): string {
    return this.resolveFlairUrl(this.user?.flairUrl ?? '');
  }

  private flairFaIcon(): FaIconDefinition {
    const url: string = this.user?.flairUrl ?? '';
    const def: FaIconDefinition | undefined = getFaIcon(url);
    return def ? def : { id: url, rawfilePath: '' };
  }

  private flairBadgeSize(): number {
    return Math.max(14, Math.round(this.avatarSize * 0.42));
  }

  private flairIconSize(): number {
    return Math.round(this.flairBadgeSize() * 0.58);
  }

  private flairOverhang(): number {
    return Math.round(this.flairBadgeSize() * 0.24);
  }

  // flair 是否有底色:有=圆形彩底徽章,无=方形整图。
  private hasFlairBg(): boolean {
    const bg: string | undefined = this.user?.flairBgColor;
    return bg !== undefined && bg.length > 0;
  }

  private flairBadgeBg(): ResourceColor {
    return this.hasFlairBg() ? this.normalizeHexColor(this.user?.flairBgColor, '#BE123C') : Color.Transparent;
  }

  private flairBadgeRadius(): number {
    return this.hasFlairBg() ? this.flairBadgeSize() / 2 : Math.round(this.flairBadgeSize() * 0.18);
  }

  private flairIconColor(): string {
    return this.normalizeHexColor(this.user?.flairColor, '#FFFFFF');
  }

  private normalizeHexColor(value: string | undefined, fallback: string): string {
    if (!value || value.length === 0) {
      return fallback;
    }
    return value.startsWith('#') ? value : `#${value}`;
  }

  private resolveFlairUrl(rawUrl: string): string {
    if (rawUrl.startsWith('//')) {
      return `https:${rawUrl}`;
    }
    return rawUrl;
  }

  // ID=1 的用户使用方形圆角(10%),其余用户使用圆形头像(50%)。
  private avatarBorderRadius(): number {
    if (this.user?.id === 1) {
      return this.avatarSize * 0.1;
    }
    return this.avatarSize / 2;
  }

  // 优先动图(animated_avatar),失败回退静态(avatar_template)。
  private avatarCandidates(): string[] {
    const candidates: string[] = [];
    const animatedAvatar: string | undefined = this.user?.animatedAvatar;
    // 关掉动图时跳过 animated_avatar 候选,直接用静态 avatar_template。
    if (this.animatedAvatarEnabled && animatedAvatar && animatedAvatar.length > 0) {
      candidates.push(this.resolveAvatarUrl(animatedAvatar));
    }
    const avatarTemplate: string | undefined = this.user?.avatarTemplate;
    if (avatarTemplate && avatarTemplate.length > 0) {
      const url = this.resolveAvatarUrl(avatarTemplate);
      if (!candidates.includes(url)) candidates.push(url);
    }
    return candidates;
  }

  private resolveAvatarUrl(rawAvatar: string): string {
    const sizedAvatar: string = rawAvatar.replace('{size}', this.avatarImageSize);
    if (sizedAvatar.startsWith('http://') || sizedAvatar.startsWith('https://')) {
      return sizedAvatar;
    }
    if (sizedAvatar.startsWith('//')) {
      return `https:${sizedAvatar}`;
    }
    if (sizedAvatar.startsWith('/')) {
      return `${AppConstants.BASE_URL}${sizedAvatar}`;
    }
    return `${AppConstants.BASE_URL}/${sizedAvatar}`;
  }

  private getInitial(): string {
    const username: string | undefined = this.user?.username;
    if (!username || username.length === 0) {
      return '?';
    }
    return username.substring(0, 1).toUpperCase();
  }
}
