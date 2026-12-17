import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';

const origin = () => process.env.STREAMING_ORIGIN ?? 'http://localhost:5173';

@Injectable()
export class LocalGameGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<Request>();
    const address = request.socket.remoteAddress;
    const allowedAddress =
      Boolean(address) &&
      ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address ?? '');
    const allowedHost = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(
      request.headers.host ?? '',
    );
    const requestOrigin = request.headers.origin;
    const allowedOrigin =
      !requestOrigin ||
      requestOrigin === origin() ||
      /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(requestOrigin);
    const allowedMethod =
      request.method === 'GET' ||
      request.headers['sec-fetch-site'] !== 'cross-site';
    return Boolean(
      allowedAddress && allowedHost && allowedOrigin && allowedMethod,
    );
  }
}
