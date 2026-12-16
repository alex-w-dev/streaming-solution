import { Module } from '@nestjs/common';
import {
  LocalStreamingGuard,
  StreamingController,
} from './streaming.controller';
import { StreamingService } from './streaming.service';

@Module({
  controllers: [StreamingController],
  providers: [LocalStreamingGuard, StreamingService],
})
export class StreamingModule {}
