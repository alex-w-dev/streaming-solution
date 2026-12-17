import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { DamageService } from './damage.service';
import { LocalGameGuard } from './local-game.guard';

@Controller('api/game')
@UseGuards(LocalGameGuard)
export class DamageController {
  constructor(private readonly damage: DamageService) {}

  @Get('damage')
  current() {
    return this.damage.current();
  }

  @Post('damage')
  accept(@Body() body: unknown) {
    return this.damage.accept(body);
  }

  @Post('damage/preview')
  preview(@Body() body: unknown) {
    return this.damage.setPreview(body);
  }

  @Get('damage/icon/:name')
  async icon(@Param('name') name: string) {
    const image = await this.damage.icon(name);
    if (!image) throw new NotFoundException('Иконка панели повреждений не найдена');
    return new StreamableFile(image.body, { type: image.type });
  }
}
