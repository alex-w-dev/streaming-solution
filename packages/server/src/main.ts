import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { setDefaultResultOrder } from 'node:dns';
import { setDefaultAutoSelectFamily } from 'node:net';
import { join } from 'node:path';
import { AppModule } from './app.module';

setDefaultResultOrder('ipv4first');
setDefaultAutoSelectFamily(false);

async function bootstrap() {
  try {
    process.loadEnvFile(
      join(process.env.STREAMING_DATA_DIR ?? '.streaming-data', 'oauth.env'),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.useBodyParser('json', { limit: '2mb' });
  app.enableShutdownHooks();
  app.enableCors();
  await app.listen(process.env.PORT ?? 3000);
}
bootstrap();
