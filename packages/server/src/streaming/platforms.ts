import { ChatRing, type ChatMessage } from './platforms/chat';
import {
  type ActiveStreamDetails,
  type CategoryOption,
  type Cover,
  type Ingest,
  isOAuth,
  type Metadata,
  OAuth,
  type Options,
  type PlatformConnection,
  PlatformError,
  type PlatformStatus,
  type StreamPresence,
} from './platforms/core';
import { Twitch } from './platforms/twitch';
import { VK } from './platforms/vk';
import { YouTube } from './platforms/youtube';

export type {
  ActiveStreamDetails,
  CategoryOption,
  ChatMessage,
  PlatformConnection,
  StreamPresence,
};

export class Platforms {
  private readonly oauth: OAuth;
  private readonly chat = new ChatRing();
  private readonly youtube: YouTube;
  private readonly twitch: Twitch;
  private readonly vk: VK;

  constructor(options: Options) {
    this.oauth = new OAuth(options);
    this.youtube = new YouTube(
      this.oauth,
      this.chat,
      (preparedVideoId) => options.save('youtube', { preparedVideoId }),
      (patch) => options.save('youtube', patch),
    );
    this.twitch = new Twitch(this.oauth, this.chat);
    this.vk = new VK(this.oauth, this.chat);
  }

  oauthAvailable(platform: string): boolean {
    return this.oauth.available(platform);
  }

  authorize(platform: string): string {
    return this.oauth.authorize(platform);
  }

  async callback(platform: string, code: string, state: string): Promise<void> {
    await this.oauth.callback(platform, code, state);
    if (isOAuth(platform)) this.chat.stop(platform);
  }

  endYoutubeBroadcasts() {
    return this.youtube.endOldBroadcasts();
  }

  async ingest(platform: string): Promise<Ingest> {
    if (platform === 'youtube') {
      const ingest = await this.youtube.ingest();
      await this.youtube.refreshVerticalStream();
      return ingest;
    }
    if (platform === 'twitch') return this.twitch.ingest();
    if (platform === 'vk') return this.vk.ingest();
    throw new PlatformError('Для площадки нужен ручной ввод ключа и адреса');
  }

  youtubeVideoId() {
    const saved = this.oauth.credentials('youtube');
    return saved.preparedVideoId || saved.videoId;
  }

  youtubeChannel() {
    return this.youtube.channel();
  }

  existing(platform: string) {
    if (platform === 'youtube') return this.youtube.existing();
    if (platform === 'twitch') return this.twitch.existing();
    if (platform === 'vk') return this.vk.existing();
    throw new PlatformError('Неизвестная площадка');
  }

  activeDetails(platform: string): Promise<ActiveStreamDetails> {
    if (platform === 'youtube') return this.youtube.activeDetails();
    if (platform === 'twitch') return this.twitch.activeDetails();
    if (platform === 'vk') return this.vk.activeDetails();
    throw new PlatformError('Неизвестная площадка');
  }

  listCategories(platform: string, query = ''): Promise<CategoryOption[]> {
    if (platform === 'youtube') return this.youtube.listCategories(query);
    if (platform === 'twitch') return this.twitch.listCategories(query);
    if (platform === 'vk') return this.vk.listCategories(query);
    throw new PlatformError('Неизвестная площадка');
  }

  async updateMetadata(
    platform: string,
    metadata: Metadata,
    cover?: Cover,
  ): Promise<void> {
    if (platform === 'youtube')
      return this.youtube.updateMetadata(metadata, cover);
    if (platform === 'twitch') return this.twitch.updateMetadata(metadata);
    if (platform === 'vk') return this.vk.updateMetadata(metadata);
    throw new PlatformError('Неизвестная площадка');
  }

  async prepare(
    platform: string,
    metadata: Metadata,
    cover?: Cover,
    automaticYouTube = false,
    createYouTube = false,
  ): Promise<Ingest | undefined> {
    if (platform === 'youtube')
      return this.youtube.prepare(
        metadata,
        cover,
        automaticYouTube,
        createYouTube,
      );
    if (platform === 'twitch') await this.twitch.prepare(metadata);
    else if (platform === 'vk') await this.vk.prepare(metadata);
    else throw new PlatformError('Неизвестная площадка');
    return undefined;
  }

  async verify(platform: string): Promise<PlatformStatus> {
    if (platform === 'youtube') return this.youtube.verify();
    if (platform === 'twitch') return this.twitch.verify();
    if (platform === 'vk') return this.vk.verify();
    throw new PlatformError('Неизвестная площадка');
  }

  async stop(platform: string): Promise<void> {
    if (platform === 'youtube') return this.youtube.stop();
    if (platform === 'twitch') return this.twitch.stop();
    if (platform === 'vk') return this.vk.stop();
    throw new PlatformError('Неизвестная площадка');
  }

  messages(): ChatMessage[] {
    return this.chat.messages();
  }

  close(): void {
    this.chat.close();
  }
}
