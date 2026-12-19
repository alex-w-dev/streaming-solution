import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Injectable,
  NotFoundException,
  Param,
  Post,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { oauthFailure, oauthLog } from './platforms/core';
import { isDestination, StreamingService } from './streaming.service';

const origin = () => process.env.STREAMING_ORIGIN ?? 'http://localhost:5173';

@Injectable()
export class LocalStreamingGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<Request>();
    const address = request.socket.remoteAddress;
    const allowedAddress =
      Boolean(address) &&
      ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address ?? '');
    const allowedHost = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(
      request.headers.host ?? '',
    );
    const allowedOrigin =
      !request.headers.origin || request.headers.origin === origin();
    const allowedMethod =
      request.method === 'GET' ||
      request.headers['sec-fetch-site'] !== 'cross-site';
    if (allowedAddress && allowedHost && allowedOrigin && allowedMethod)
      return true;
    if (request.path.startsWith('/api/streaming/oauth'))
      oauthLog(
        `guard rejected method=${request.method} path=${request.path} host=${request.headers.host ?? ''} origin=${request.headers.origin ?? ''} fetch=${request.headers['sec-fetch-site'] ?? ''} address=${address ?? ''}`,
      );
    return false;
  }
}

@Controller('api/streaming')
@UseGuards(LocalStreamingGuard)
export class StreamingController {
  constructor(private readonly streaming: StreamingService) {}

  @Get('status')
  status() {
    return this.streaming.status();
  }

  @Get('categories/:platform')
  listCategories(
    @Param('platform') platform: string,
    @Query('q') query: unknown,
  ) {
    return this.streaming.listCategories(
      platform,
      typeof query === 'string' ? query : '',
    );
  }

  @Get('active')
  activeStreams() {
    return this.streaming.activeStreams();
  }

  @Post('active')
  updateActiveStreams(@Body() body: Record<string, unknown> | null) {
    return this.streaming.updateActiveStreams(body);
  }

  @Post('active/:platform')
  updateActiveStream(
    @Param('platform') platform: string,
    @Body() body: Record<string, unknown> | null,
  ) {
    return this.streaming.updateActiveStream(platform, body);
  }

  @Post('prepare')
  prepare(@Body() body: Record<string, unknown> | null) {
    return this.streaming.prepare(body);
  }

  @Post('prepare/youtube-vertical')
  confirmYoutubeVertical() {
    return this.streaming.confirmYoutubeVertical();
  }

  @Post('prepare/youtube-vertical/manual')
  markYoutubeVerticalReady() {
    return this.streaming.markYoutubeVerticalReady();
  }

  @Post('start')
  start(@Body() body: Record<string, unknown> | null) {
    return this.streaming.start(body);
  }

  @Post('stop')
  stop() {
    return this.streaming.stop();
  }

  @Get('connections')
  connections() {
    return this.streaming.connections();
  }

  @Get('connections/:platform')
  connectionValues(@Param('platform') platform: string) {
    return this.streaming.connectionValues(platform);
  }

  @Post('connections')
  configure(@Body() body: Record<string, unknown> | null) {
    return this.streaming.configure(body);
  }

  @Post('connections/:platform/sync')
  syncConnection(@Param('platform') platform: string) {
    return this.streaming.syncConnection(platform);
  }

  @Post('connections/youtube/broadcasts/end')
  endYoutubeBroadcasts() {
    return this.streaming.endYoutubeBroadcasts();
  }

  @Post('connections/youtube/studio')
  loginYoutubeStudio() {
    return this.streaming.loginYoutubeStudio();
  }

  @Get('chat')
  chat() {
    return { messages: this.streaming.platforms.messages() };
  }

  @Post('cover')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 2 * 1024 * 1024, files: 1 },
    }),
  )
  uploadCover(@UploadedFile() file?: { buffer: Buffer }) {
    const id = file && this.streaming.storage.cover(file.buffer);
    if (!id)
      throw new BadRequestException('Выберите PNG или JPEG размером до 2 МБ');
    return { id };
  }

  @Get('cover/:id')
  cover(@Param('id') id: string) {
    const image = this.streaming.storage.loadCover(id);
    if (!image) throw new NotFoundException('Обложка не найдена');
    return new StreamableFile(image.body, { type: image.type });
  }

  @Get('oauth/:platform')
  authorize(
    @Param('platform') platform: string,
    @Headers('sec-fetch-site') fetchSite: string | undefined,
    @Res() response: Response,
  ) {
    if (
      fetchSite === 'cross-site' ||
      !isDestination(platform) ||
      !this.streaming.platforms.oauthAvailable(platform)
    )
      throw new BadRequestException('OAuth для площадки не настроен');
    response.redirect(this.streaming.platforms.authorize(platform));
  }

  @Get('oauth/:platform/callback')
  async callback(
    @Param('platform') platform: string,
    @Query('code') code: unknown,
    @Query('state') state: unknown,
    @Query('error') providerError: unknown,
    @Res() response: Response,
  ) {
    const target = new URL('/stream', origin());
    const safeError =
      typeof providerError === 'string' &&
      /^[A-Za-z0-9._-]{1,80}$/.test(providerError)
        ? providerError
        : undefined;
    oauthLog(
      `callback received platform=${platform} code=${typeof code === 'string'} state=${typeof state === 'string'} providerError=${safeError ?? ''}`,
    );
    try {
      if (!isDestination(platform)) throw new Error('неизвестная площадка');
      if (safeError) throw new Error(`площадка вернула ${safeError}`);
      if (typeof code !== 'string' || !code)
        throw new Error('в ответе нет кода авторизации');
      if (typeof state !== 'string' || !state)
        throw new Error('в ответе нет state');
      const imported = await this.streaming.oauthCallback(
        platform,
        code,
        state,
      );
      target.searchParams.set('oauth', platform);
      target.searchParams.set('ingest', imported ? 'saved' : 'error');
      oauthLog(
        `callback ok platform=${platform} ingest=${imported ? 'saved' : 'failed'}`,
      );
    } catch (error) {
      oauthLog(`callback failed platform=${platform} ${oauthFailure(error)}`);
      target.searchParams.set('oauth', 'error');
    }
    response.redirect(target.href);
  }
}
