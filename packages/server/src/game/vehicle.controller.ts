import {
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Post,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { LocalGameGuard } from './local-game.guard';
import { MAX_BACKGROUND_BYTES } from './vehicle-backgrounds';
import { VehicleService } from './vehicle.service';

@Controller('api/game')
@UseGuards(LocalGameGuard)
export class VehicleController {
  constructor(private readonly vehicles: VehicleService) {}

  @Get('vehicle')
  current() {
    return this.vehicles.current();
  }

  @Post('vehicle')
  accept(@Body() body: unknown) {
    return this.vehicles.accept(body);
  }

  @Get('vehicle/image')
  image() {
    const image = this.vehicles.image();
    if (!image) throw new NotFoundException('Картинка танка ещё не готова');
    return new StreamableFile(image.body, { type: image.type });
  }

  @Get('vehicles')
  list() {
    return this.vehicles.list();
  }

  @Get('vehicles/:nation/:tag/background')
  background(@Param('nation') nation: string, @Param('tag') tag: string) {
    const image = this.vehicles.backgroundImage(nation, tag);
    if (!image) throw new NotFoundException('Фон танка ещё не загружен');
    return new StreamableFile(image.body, { type: image.type });
  }

  @Post('vehicles/:nation/:tag/background')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_BACKGROUND_BYTES, files: 1 },
    }),
  )
  upload(
    @Param('nation') nation: string,
    @Param('tag') tag: string,
    @UploadedFile() file?: { buffer: Buffer },
  ) {
    return this.vehicles.saveBackground(nation, tag, file?.buffer);
  }

  @Post('vehicles/:nation/:tag/background-url')
  uploadUrl(
    @Param('nation') nation: string,
    @Param('tag') tag: string,
    @Body() body: unknown,
  ) {
    return this.vehicles.saveBackgroundFromUrl(nation, tag, body);
  }

  @Delete('vehicles/:nation/:tag/background')
  clear(@Param('nation') nation: string, @Param('tag') tag: string) {
    return this.vehicles.clearBackground(nation, tag);
  }
}
